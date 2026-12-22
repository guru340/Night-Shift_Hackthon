import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openHarness, workflow, type Stage } from './omega.ts';
import { checkout } from '../integrations/git.ts';
import { Cloud } from '../integrations/cloud.ts';
import { classify, diagnose, discover, runMaven } from '../agents/java.ts';
import { publish as publishFinding, repair as repairFinding, verify as verifyFinding, type Context } from '../agents/verification.ts';
import { writeReports, snapshot } from '../agents/report.ts';
import { limits, settings as loadSettings } from '../shared/config.ts';
import type { Finding, Shift } from '../shared/types.ts';
import { key, message, now, type Store } from '../persistence/store.ts';

export const stages: Stage[] = ['discover', 'reproduce', 'investigate', 'repair', 'verify', 'publish', 'report'];

function localTarget(store: Store, repository: string) {
  if (repository !== 'local/sample') throw new Error('Remote checkout requires a pinned commit from GitHub inspection.');
  return checkout(store, repository);
}

function saveFinding(store: Store, runId: string, finding: Finding) {
  store.put(`findings:${runId}`, finding.id, finding);
}

type Target = ReturnType<typeof localTarget>;
type Test = { test: string; file: string };
type Batch = Awaited<ReturnType<typeof runMaven>>;

async function discoverStage(store: Store, run: Shift, target: Target) {
  const tests = await discover(target.repo);
  store.put(`shift:${run.id}`, 'target', target);
  store.put(`shift:${run.id}`, 'tests', tests);
  return JSON.stringify({ sha: target.sha, tests: tests.length });
}

async function reproduceStage(store: Store, run: Shift, target: Target, job: string) {
  const tests = store.get<Test[]>(`shift:${run.id}`, 'tests') ?? [];
  if (!tests.length) return 'No tests discovered';

  // Keep the suite baseline separate from isolated observations. Each external
  // execution has its own receipt so a resumed worker never reruns completed work.
  const baseline = await store.once<Batch>(`ops:${job}`, `baseline:${target.sha}`, () =>
    runMaven(target.repo, undefined, limits.timeout));
  store.put(`shift:${run.id}`, 'baseline', baseline);

  const batches: Batch[] = [];
  for (const item of tests.slice(0, limits.batch)) {
    const testKey = key(`${target.sha}:${item.test}`);
    for (let attempt = 0; attempt < run.settings.repetitions; attempt++) {
      const receipt = `test:${testKey}:${attempt + 1}`;
      const batch = await store.once<Batch>(`ops:${job}`, receipt, () =>
        runMaven(target.repo, item.test, limits.timeout));
      batches.push(batch);
      // A completed operation is durable even if the worker stops before the
      // final stage receipt is written.
      store.put(`shift:${run.id}`, 'batches', batches);
    }
  }
  store.put(`shift:${run.id}`, 'batches', batches);
  return JSON.stringify({ tests: tests.length, batches: batches.length });
}

async function investigateStage(store: Store, run: Shift, target: Target) {
  const tests = store.get<Test[]>(`shift:${run.id}`, 'tests') ?? [];
  const batches = store.get<Batch[]>(`shift:${run.id}`, 'batches') ?? [];
  const baseline = store.get<Batch>(`shift:${run.id}`, 'baseline');
  for (const item of tests.slice(0, limits.batch)) {
    const before = batches.filter(batch => batch.results.some(result => result.test === item.test));
    const classification = classify(before, item.test);
    const source = readFileSync(join(target.repo, item.file), 'utf8');
    const failures = before.flatMap(batch => batch.results).filter(result => result.test === item.test && !result.passed);
    const traces = failures.map(result => result.trace).filter(Boolean);
    const seeds = [...new Set(failures.map(result => result.seed).filter((seed): seed is string => seed !== undefined))];
    const conditions = [...new Set(before.map(batch => batch.conditions).filter(Boolean))];
    const trace = traces[0] ?? '';
    const review = classification === 'inconclusive' || classification === 'failing'
      ? `Manual review required: ${classification} evidence under identical conditions was not established.` : undefined;
    let status: Finding['status'] = 'observed';
    if (classification === 'flaky') status = 'investigation complete';
    else if (review) status = 'manual review';
    saveFinding(store, run.id, {
      id: key(`${target.sha}:${item.test}`), sha: target.sha, test: item.test, file: item.file,
      before, baseline, classification, seeds, failureTrace: trace,
      evidence: { conditions, seeds, traces }, attempts: [],
      status,
      review, diagnosis: diagnose(source, trace),
    });
  }
  return JSON.stringify({ findings: store.list<Finding>(`findings:${run.id}`).length });
}

async function repairStage(store: Store, run: Shift, context: Context, findings: Finding[]) {
  const safe = findings.filter(finding => finding.classification === 'flaky' && finding.diagnosis?.risk === 'low');
  if (run.settings.dryRun) {
    for (const finding of safe) {
      finding.status = 'repair queued (dry-run review-only)';
      finding.review = 'Dry-run: repair is queued for review; no Tirion or GitHub writes were performed.';
      saveFinding(store, run.id, finding);
    }
    store.event(run.id, context.job, 'Repair', 'repair', safe.length ? 'queued' : 'review', {
      action: 'repair-queued-review-only',
    });
    return JSON.stringify({ safeCandidates: safe.length, dryRun: true, queued: safe.length });
  }
  let proposed = 0;
  for (const finding of safe) {
    for (let number = 1; number <= run.settings.attempts; number++) {
      await repairFinding(context, finding, number);
      saveFinding(store, run.id, finding);
      proposed += finding.attempts[number - 1]?.repaired ? 1 : 0;
    }
  }
  store.event(run.id, context.job, 'Repair', 'repair', safe.length ? 'queued' : 'review', {
    action: 'tirion-repair-queue', attempt: run.settings.attempts,
  });
  return JSON.stringify({ safeCandidates: safe.length, proposed, dryRun: false });
}

async function verifyStage(store: Store, run: Shift, context: Context, findings: Finding[]) {
  let checked = 0;
  for (const finding of findings) {
    for (const attempt of finding.attempts.filter(item => item.repaired || item.commit)) {
      if (!attempt.localVerified) {
        await verifyFinding(context, finding, attempt.number);
        checked++;
      }
      saveFinding(store, run.id, finding);
    }
  }
  const verified = findings.filter(finding => finding.attempts.some(attempt => attempt.localVerified === true)).length;
  return JSON.stringify({ checked, verified });
}

async function publishStage(store: Store, run: Shift, context: Context, findings: Finding[]) {
  if (run.settings.dryRun) return JSON.stringify({ published: 0, reason: 'dry-run review-only' });
  const cloud = new Cloud({ repository: run.settings.repository, branch: run.settings.branch, writes: true, apiLimit: limits.api });
  const publishing: Context = { ...context, cloud };
  let published = 0;
  for (const finding of findings) {
    if (!finding.attempts.some(attempt => attempt.localVerified === true)) continue;
    await publishFinding(publishing, finding);
    saveFinding(store, run.id, finding);
    published += finding.attempts.some(attempt => attempt.pr !== undefined) ? 1 : 0;
  }
  return JSON.stringify({ published });
}

async function reportStage(store: Store, run: Shift) {
  const view = snapshot(store, run.settings, run);
  const report = await writeReports(store, view);
  store.put('reports', run.id, report);
  return report;
}

async function executeStage(store: Store, run: Shift, target: Target, job: string, stage: Stage) {
  switch (stage) {
    case 'discover': return discoverStage(store, run, target);
    case 'reproduce': return reproduceStage(store, run, target, job);
    case 'investigate': return investigateStage(store, run, target);
    case 'repair': {
      const findings = store.list<Finding>(`findings:${run.id}`);
      return repairStage(store, run, { store, run, repo: target.repo, job }, findings);
    }
    case 'verify': {
      const findings = store.list<Finding>(`findings:${run.id}`);
      return verifyStage(store, run, { store, run, repo: target.repo, job }, findings);
    }
    case 'publish': {
      const findings = store.list<Finding>(`findings:${run.id}`);
      return publishStage(store, run, { store, run, repo: target.repo, job }, findings);
    }
    case 'report': return reportStage(store, run);
  }
}

type WorkflowCheckpoint = { completedNodeIds?: string[] };

function cycleJob(run: Shift, cycle: number) {
  return key(`${run.id}:${run.settings.repository}:${run.settings.branch}:cycle:${cycle}`);
}

function savedShift(store: Store, run: Shift) {
  return store.get<Shift>('shifts', run.id) ?? run;
}

function isStopped(store: Store, run: Shift) {
  const saved = savedShift(store, run);
  return saved.stop === true || store.get<boolean>('stop', run.id) === true || saved.status === 'stopped';
}

function isPastDeadline(run: Shift) {
  return Date.now() >= Date.parse(run.deadline);
}

function checkpointFinished(store: Store, job: string) {
  return store.get<WorkflowCheckpoint>('checkpoints', job)?.completedNodeIds?.includes('finish') === true;
}

function finishShift(store: Store, run: Shift, status: 'completed' | 'stopped') {
  const saved = savedShift(store, run);
  store.put('shifts', run.id, {
    ...saved, status,
    ended: saved.status === 'stopped' && saved.ended ? saved.ended : now(),
    current: undefined,
  });
}

function wait(milliseconds: number) {
  return new Promise<void>(resolve => setTimeout(resolve, milliseconds));
}

function recoverFinishedCycle(store: Store, state: Shift, cycle: number, overnight: boolean) {
  if (!cycle || state.completedCycle === cycle || !checkpointFinished(store, cycleJob(state, cycle))) return state;
  if (!overnight) {
    finishShift(store, state, 'completed');
    return undefined;
  }
  const recovered = {
    ...state, status: 'running', ended: undefined, lastPoll: now(), completedCycle: cycle, current: undefined,
  };
  store.put('shifts', recovered.id, recovered);
  return recovered;
}

async function awaitPoll(store: Store, state: Shift, cycle: number, overnight: boolean) {
  if (!overnight || !state.lastPoll || state.completedCycle !== cycle) return state;
  const remaining = Date.parse(state.lastPoll) + limits.poll - Date.now();
  if (remaining > 0) await wait(remaining);
  const current = savedShift(store, state);
  if (isStopped(store, current)) {
    finishShift(store, current, 'stopped');
    return undefined;
  }
  if (isPastDeadline(current)) {
    finishShift(store, current, 'completed');
    return undefined;
  }
  return current;
}

async function runCycles(store: Store, harness: Awaited<ReturnType<typeof openHarness>>, initial: Shift, target: Target) {
  const overnight = initial.mode === 'overnight';
  let state = initial;
  let cycle = state.cycle ?? state.currentCycle ?? 0;
  while (true) {
    state = savedShift(store, state);
    if (isStopped(store, state)) {
      finishShift(store, state, 'stopped');
      return;
    }
    if (isPastDeadline(state)) {
      finishShift(store, state, 'completed');
      return;
    }

    // A finished checkpoint without a poll receipt means the worker stopped
    // between Omega completion and the scheduler receipt. Do not rerun it.
    const recovered = recoverFinishedCycle(store, state, cycle, overnight);
    if (!recovered) return;
    state = recovered;

    // Overnight cycles are separated by a real wall-clock poll interval. If
    // the process was down longer, the next cycle starts immediately.
    const polled = await awaitPoll(store, state, cycle, overnight);
    if (!polled) return;
    state = polled;

    // Persist the recovery boundary before invoking Omega. An interrupted
    // cycle resumes its own checkpoint; the next poll gets a distinct job.
    cycle = state.cycle ?? state.currentCycle ?? 0;
    if (!cycle || state.completedCycle === cycle) cycle++;
    state = { ...state, status: 'running', ended: undefined, cycle, currentCycle: cycle, current: undefined };
    store.put('shifts', state.id, state);
    const job = cycleJob(state, cycle);

    await workflow(store, harness, state.id, job, stages.map(stage => ({
      stage,
      async execute() { return executeStage(store, state, target, job, stage); },
    })));

    // Stop/deadline wins over scheduling another overnight cycle. A normal
    // overnight completion remains running and records the real poll time.
    state = savedShift(store, state);
    if (isStopped(store, state)) {
      finishShift(store, state, 'stopped');
      return;
    }
    if (!overnight || isPastDeadline(state)) {
      finishShift(store, state, 'completed');
      return;
    }
    state = { ...state, status: 'running', lastPoll: now(), completedCycle: cycle, current: undefined };
    store.put('shifts', state.id, state);
  }
}

export async function runShift(store: Store, run: Shift) {
  const release = store.lock();
  let harness: Awaited<ReturnType<typeof openHarness>> | undefined;
  let state = savedShift(store, run);
  let job = cycleJob(run, run.cycle ?? run.currentCycle ?? 1);
  try {
    if (state.status === 'completed' || state.status === 'stopped') return;
    harness = await openHarness(store);
    const target = localTarget(store, state.settings.repository);
    await runCycles(store, harness, state, target);
  } catch (error) {
    state = savedShift(store, run);
    job = cycleJob(state, state.cycle ?? state.currentCycle ?? 1);
    const stopping = isStopped(store, state);
    const expired = isPastDeadline(state);
    if (stopping || expired) {
      finishShift(store, state, stopping ? 'stopped' : 'completed');
      return;
    }
    store.put('shifts', state.id, { ...state, status: 'failed', ended: now(), current: undefined });
    store.event(state.id, job, 'Worker', 'shift', 'failed', { error: message(error) });
    throw error;
  } finally {
    await harness?.stop();
    release();
  }
}

export function currentShift(store: Store) {
  return store.list<Shift>('shifts').at(-1);
}

export function startShift(store: Store, mode: Shift['mode'] = 'manual', background = true) {
  const settings = loadSettings(store);
  const started = new Date();
  const deadline = new Date(started.getTime() + 8 * 60 * 60 * 1000);
  const run: Shift = {
    id: `${started.toISOString().replaceAll(/\D/g, '').slice(0, 14)}-${key(settings.repository)}`,
    mode, started: started.toISOString(), deadline: deadline.toISOString(), settings, status: 'running',
  };
  if (currentShift(store)?.status === 'running') throw new Error('A shift is already running.');
  store.put('shifts', run.id, run);
  if (background) void runShift(store, run).catch(() => undefined);
  return run;
}

export function resumeShift(store: Store, background = true) {
  const run = currentShift(store);
  if (!run || run.status === 'completed') throw new Error('No unfinished shift is available.');
  const resumed = { ...run, status: 'running', stop: undefined, ended: undefined };
  store.put('shifts', run.id, resumed);
  // A stop marker is a durable control record, so clear it when the user
  // explicitly asks to resume this run.
  store.put('stop', run.id, false);
  if (background) void runShift(store, resumed).catch(() => undefined);
  return resumed;
}
