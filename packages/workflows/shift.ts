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
    for (let attempt = 0; attempt < run.settings.repetitions; attempt++) {
      const receipt = `test:${key(`${target.sha}:${item.test}`)}:${attempt + 1}`;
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
    saveFinding(store, run.id, {
      id: key(`${target.sha}:${item.test}`), sha: target.sha, test: item.test, file: item.file,
      before, baseline, classification, seeds, failureTrace: trace,
      evidence: { conditions, seeds, traces }, attempts: [],
      status: classification === 'flaky' ? 'investigation complete' : review ? 'manual review' : 'observed',
      review, diagnosis: diagnose(source, trace),
    });
  }
  return JSON.stringify({ findings: store.list<Finding>(`findings:${run.id}`).length });
}

async function executeStage(store: Store, run: Shift, target: Target, job: string, stage: Stage) {
  if (stage === 'discover') return discoverStage(store, run, target);
  if (stage === 'reproduce') return reproduceStage(store, run, target, job);
  if (stage === 'investigate') return investigateStage(store, run, target);
  const findings = store.list<Finding>(`findings:${run.id}`);
  const context: Context = { store, run, repo: target.repo, job };
  if (stage === 'repair') {
    const safe = findings.filter(finding => finding.classification === 'flaky' && finding.diagnosis?.risk === 'low');
    if (run.settings.dryRun) {
      for (const finding of safe) {
        finding.status = 'repair queued (dry-run review-only)';
        finding.review = 'Dry-run: repair is queued for review; no Tirion or GitHub writes were performed.';
        saveFinding(store, run.id, finding);
      }
      store.event(run.id, job, 'Repair', stage, safe.length ? 'queued' : 'review', {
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
    store.event(run.id, job, 'Repair', stage, safe.length ? 'queued' : 'review', {
      action: 'tirion-repair-queue', attempt: run.settings.attempts,
    });
    return JSON.stringify({ safeCandidates: safe.length, proposed, dryRun: false });
  }
  if (stage === 'verify') {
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
  if (stage === 'publish') {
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
  const view = snapshot(store, run.settings, run);
  const report = await writeReports(store, view);
  store.put('reports', run.id, report);
  return report;
}

export async function runShift(store: Store, run: Shift) {
  const release = store.lock();
  const harness = await openHarness(store);
  const job = key(`${run.id}:${run.settings.repository}:${run.settings.branch}`);
  try {
    const target = localTarget(store, run.settings.repository);
    await workflow(store, harness, run.id, job, stages.map(stage => ({
      stage,
      async execute() { return executeStage(store, run, target, job, stage); },
    })));
    store.put('shifts', run.id, { ...run, status: 'completed', ended: now(), current: undefined });
  } catch (error) {
    store.put('shifts', run.id, { ...run, status: 'failed', ended: now(), current: undefined });
    store.event(run.id, job, 'Worker', 'shift', 'failed', { error: message(error) });
    throw error;
  } finally {
    await harness.stop();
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
  store.put('shifts', run.id, { ...run, status: 'running' });
  if (background) void runShift(store, { ...run, status: 'running' }).catch(() => undefined);
  return { ...run, status: 'running' };
}
