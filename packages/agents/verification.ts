import { readFileSync } from 'node:fs';
import type { Attempt, Batch, Finding, Shift } from '../shared/types.ts';
import { limits } from '../shared/config.ts';
import { applyCandidate, tree, testPath } from '../integrations/git.ts';
import { propose, validatePatch } from '../integrations/tirion.ts';
import type { Cloud } from '../integrations/cloud.ts';
import { key, message, redact, type Store } from '../persistence/store.ts';
import { runMaven } from './java.ts';
import { pullBody } from './report.ts';

export type Context = { store: Store; run: Shift; repo: string; job: string; cloud?: Cloud };
export function save(c: Context, f: Finding) { c.store.put(`findings:${c.run.id}`, f.id, f); }
export function checkTime(c: Context) {
  if (c.store.get('stop', c.run.id) || Date.now() >= Date.parse(c.run.deadline)) throw new Error('Shift stopping');
}
export function batch(c:Context, root:string, test:string | undefined, receipt:string, attempt=0) {
  return c.store.once<Batch>(`ops:${c.job}`, receipt, async () => {
    checkTime(c);
    const result = await runMaven(root, test, Math.min(limits.timeout, Date.parse(c.run.deadline)-Date.now()));
    for (const r of result.results) r.trace = redact(r.trace).slice(0, 4000);
    if (result.error) result.error = redact(result.error);
    const status = result.ok && result.results.every(r => r.passed) ? 'passed' : 'failed';
    c.store.event(c.run.id,c.job,attempt ? 'Verification':'Scout',attempt ? 'verify':'reproduce',status,
      { attempt, action:receipt, duration:result.duration, error:result.error });
    return result;
  });
}
export function compare(before:Batch, after:Batch) {
  if (!before.ok || !after.ok || before.conditions !== after.conditions) return 'Full suite environment or execution invalid';
  if (before.coverage === null || after.coverage === null || after.coverage < before.coverage) return 'Missing or reduced JaCoCo line coverage';
  const passed = new Set(after.results.filter(r => r.passed).map(r => r.test));
  if (!before.results.length || before.results.some(r => !passed.has(r.test)) || after.results.some(r => !r.passed)) return 'Missing or failing regression tests';
  return '';
}

function reserve(c:Context,f:Finding,n:number) {
  const { store,run } = c;
  const id = key(`${run.settings.repository}:${f.sha}:${f.test}`);
  const scope = `calls:${run.id}`;
  if (store.get(scope,`${id}:${n}`)) throw new Error('Interrupted Tirion call: outcome unknown; review before retrying');
  const calls = store.list<string>(scope);
  if (calls.length >= limits.calls || (!calls.includes(id) && new Set(calls).size >= run.settings.maxRepairs)) throw new Error('Shift repair budget exhausted');
  store.put(scope,`${id}:${n}`,id);
}
export async function repair(c:Context, f:Finding, n:number) {
  if (f.classification !== 'flaky' || f.diagnosis?.risk !== 'low' || f.review || f.attempts.some(a=>a.localVerified)) return;
  const findingKey = key(`${f.sha}:${f.test}`);
  const branch = `flakeguard/${findingKey}-${n}`;
  const attempt:Attempt = f.attempts[n-1] ?? {number:n,branch,after:[]};
  if (attempt.commit || attempt.error) return;
  f.attempts[n-1] = attempt;
  save(c,f);
  try {
    const root = tree(c.repo,f.sha,branch);
    const source = readFileSync(testPath(tree(c.repo,f.sha),f.file),'utf8');
    const repaired = await c.store.once(`ops:${c.job}`,`tirion:${n}`,async () => {
      checkTime(c);
      reserve(c,f,n);
      return propose(f,source,f.attempts[n-2]?.error ?? '',limits.timeout);
    });
    Object.assign(attempt, {original:source,repaired}, applyCandidate(root,f.sha,f.file,repaired));
    f.status = 'proposed';
  } catch(error) { attempt.error = message(error); }
  save(c,f);
}
function auditPatch(a:Attempt) {
  if (!a.original || !a.repaired || !a.diff || a.diff.length > 5000) throw new Error('Missing or oversized patch');
  const rows = a.repaired.split('\n');
  const i = a.original.split('\n').findIndex((v,index) => v !== rows[index]);
  if (validatePatch(a.original,{line:i+1, replacement:rows[i]?.trim()}) !== a.repaired) throw new Error('Unexpected secondary edits');
}
async function validateCandidate(c:Context,f:Finding,a:Attempt) {
  auditPatch(a);
  const root = tree(c.repo,f.sha,a.branch);
  if (applyCandidate(root,f.sha,f.file,a.repaired!).commit !== a.commit) throw new Error('Candidate changed');
  for (let i = a.after.length; i < Math.max(20,c.run.settings.repetitions); i++) {
    const result = await batch(c,root,f.test,`after:${a.number}:${i}`,a.number);
    a.after.push(result);
    save(c,f);
    if (!result.ok || result.conditions !== f.before[0].conditions || !result.results.some(r=>r.test === f.test && r.passed)) {
      const trace = result.results.find(r => !r.passed)?.trace ?? '';
      throw new Error(result.error || `Rerun ${i + 1} failed or conditions differed: ${trace}`);
    }
  }
  a.suite = await batch(c,root,undefined,`suite:${a.number}`,a.number);
  const error = f.baseline ? compare(f.baseline,a.suite) : 'Missing baseline';
  if (error) throw new Error(error);
  a.localVerified = true;
  f.status = 'local checks complete';
}
export async function verify(c:Context,f:Finding,n:number) {
  const a = f.attempts[n-1];
  if (!a || a.localVerified) return;
  if (!a.error) {
    try { await validateCandidate(c,f,a); }
    catch(error) { a.error = message(error); }
  }
  if (a.error && n >= c.run.settings.attempts) f.review = `Repair limit reached: ${a.error}`;
  save(c,f);
}

export async function publish(c:Context, f:Finding) {
  const a = f.attempts.at(-1);
  if (!a?.localVerified || !a.repaired || a.ready) return;
  const {cloud,run} = c;
  if (!cloud || run.settings.dryRun || process.env.ALLOW_GITHUB_WRITES !== 'true' || process.env.DRY_RUN !== 'false') {
    a.gate = {status:'UNAVAILABLE', issues:[], reason:'Local verification only; no PR analysis'};
    f.review = 'Review the candidate locally. No remote writes authorized.';
    return save(c,f);
  }
  try {
    checkTime(c);
    auditPatch(a);
    a.pr ??= await cloud.draft({branch:a.branch,baseSha:f.sha,title:`Stabilize ${f.test}`.slice(0,180),
      body:pullBody(f,run), file:f.file, source:a.repaired});
    save(c,f);
    a.gate = await cloud.gate(a.pr.number,a.pr.sha);
    f.status = `Draft: ${a.gate.status}`;
    save(c,f);
    if (a.gate.status === 'FAILED' || a.gate.issues.length) f.review = 'Review SonarQube findings before proceeding';
    if (a.gate.status === 'PASSED' && !a.gate.issues.length) {
      a.ready = await cloud.ready(a.pr.number,a.pr.sha,pullBody(f,run));
      f.status = a.ready ? 'ready for review' : 'awaiting required checks';
    }
  } catch(error) {
    f.review = message(error);
    c.store.event(run.id,c.job,'Pull Request','publish','failed',{error:f.review});
  }
  save(c,f);
}
