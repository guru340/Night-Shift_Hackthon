import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openHarness, workflow, type Stage } from './omega.ts';
import { checkout } from '../integrations/git.ts';
import { diagnose, discover, runMaven } from '../agents/java.ts';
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

async function reproduceStage(store: Store, run: Shift, target: Target) {
  const tests = store.get<Test[]>(`shift:${run.id}`, 'tests') ?? [];
  if (!tests.length) return 'No tests discovered';
  const batches: Batch[] = [];
  for (const item of tests.slice(0, limits.batch)) {
    for (let attempt = 0; attempt < run.settings.repetitions; attempt++) batches.push(await runMaven(target.repo, item.test, limits.timeout));
  }
  store.put(`shift:${run.id}`, 'batches', batches);
  return JSON.stringify({ tests: tests.length, batches: batches.length });
}

async function investigateStage(store: Store, run: Shift, target: Target) {
  const tests = store.get<Test[]>(`shift:${run.id}`, 'tests') ?? [];
  const batches = store.get<Batch[]>(`shift:${run.id}`, 'batches') ?? [];
  for (const item of tests.slice(0, limits.batch)) {
    const before = batches.filter(batch => batch.results.some(result => result.test === item.test));
    const passed = before.some(batch => batch.results.some(result => result.test === item.test && result.passed));
    const failed = before.some(batch => batch.results.some(result => result.test === item.test && !result.passed));
    const classification = passed && failed ? 'flaky' : 'inconclusive';
    const source = readFileSync(join(target.repo, item.file), 'utf8');
    const trace = before.flatMap(batch => batch.results).find(result => !result.passed)?.trace ?? '';
    saveFinding(store, run.id, { id: key(`${target.sha}:${item.test}`), sha: target.sha, test: item.test, file: item.file,
      before, classification, attempts: [], status: classification === 'flaky' ? 'investigation complete' : 'manual review', diagnosis: diagnose(source, trace) });
  }
  return JSON.stringify({ findings: store.list<Finding>(`findings:${run.id}`).length });
}

async function executeStage(store: Store, run: Shift, target: Target, job: string, stage: Stage) {
  if (stage === 'discover') return discoverStage(store, run, target);
  if (stage === 'reproduce') return reproduceStage(store, run, target);
  if (stage === 'investigate') return investigateStage(store, run, target);
  const findings = store.list<Finding>(`findings:${run.id}`);
  if (stage === 'repair') {
    const safe = findings.filter(finding => finding.classification === 'flaky' && finding.diagnosis?.risk === 'low');
    store.event(run.id, job, 'Repair', stage, safe.length ? 'queued' : 'review', { action: 'tirion-repair-queue' });
    return JSON.stringify({ safeCandidates: safe.length, dryRun: run.settings.dryRun });
  }
  if (stage === 'verify') return JSON.stringify({ verified: findings.filter(finding => finding.attempts.some(attempt => attempt.localVerified)).length });
  if (stage === 'publish') return JSON.stringify({ published: 0, reason: run.settings.dryRun ? 'dry-run' : 'repair-agent-controls-publishing' });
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
