import { expect, test, vi, beforeEach, afterEach } from 'vitest';
import { join, dirname } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { fixture } from '../flakeguard/fixture.mjs';
import { settings, authorized } from '../../packages/shared/config.ts';
import { startShift, currentShift, resumeShift, runShift, stages } from '../../packages/workflows/shift.ts';
import { checkout, tree, testPath } from '../../packages/integrations/git.ts';
import { classify, extractSeed, runMaven } from '../../packages/agents/java.ts';
import { repair, verify, publish, compare, checkTime } from '../../packages/agents/verification.ts';
import { propose } from '../../packages/integrations/tirion.ts';
import { CommandSubagentRunner } from '@future-agi/omega-core';

vi.mock('../../packages/agents/java.ts', async original=>({...await original(),runMaven:vi.fn()}));
const verificationCalls=vi.hoisted(()=>({repair:vi.fn(),verify:vi.fn(),publish:vi.fn()}));
vi.mock('../../packages/agents/verification.ts', async original=>{
  const actual=await original();
  return {...actual,
    repair:vi.fn(async(...args)=>{verificationCalls.repair(...args);return actual.repair(...args)}),
    verify:vi.fn(async(...args)=>{verificationCalls.verify(...args);return actual.verify(...args)}),
    publish:vi.fn(async(...args)=>{verificationCalls.publish(...args);return actual.publish(...args)})};
});
const file='src/test/java/demo/JobTest.java';
const source=`package demo;
class JobTest {
@Test void works() {
  var job = CompletableFuture.runAsync(this::work);
  Thread.sleep(80);
  assertTrue(done);
}
}`;
const selector='demo.JobTest#works';
const batch=(passed=true)=>({ok:true,conditions:'local',coverage:87,duration:13,
  results:[{test:selector,passed,duration:10,trace:passed?'':'AssertionError Seed: 99',...(passed?{}:{seed:'99'})}]});
beforeEach(()=>{
  runMaven.mockReset().mockImplementation(async()=>batch());
  verificationCalls.repair.mockReset();
  verificationCalls.verify.mockReset();
  verificationCalls.publish.mockReset();
});
afterEach(()=>{vi.restoreAllMocks()});
function project(t) {
  const {root,store}=fixture(t);
  const sample=join(root,'sample-java-app');
  mkdirSync(dirname(join(sample,file)),{recursive:true});
  writeFileSync(join(sample,'pom.xml'),'<project/>');
  writeFileSync(join(sample,file),source);
  store.put('control','settings',{...settings(store),repository:'local/sample',dryRun:true,repetitions:2,attempts:1,maxRepairs:2});
  const run=startShift(store,'manual',false);
  return {store,root,run};
}
test('worker locks are exclusive and can be acquired again',t=>{
  const {store}=fixture(t);
  const release=store.lock();
  try { expect(()=>store.lock()).toThrow(/owns the lock/); }
  finally { release(); }
  store.lock()();
});
test('authorization matches only exact names and local sample',t=>{
  fixture(t);
  expect(authorized('demo/sample')).toBe(true);
  expect(authorized('demo/sam')).toBe(false);
  expect(authorized('local/sample')).toBe(true);
});
test('shift transitions guard duplicate starts and invalid resumes',t=>{
  const {store}=fixture(t);
  expect(()=>resumeShift(store,false)).toThrow(/unfinished/);
  const run=startShift(store,'manual',false);
  expect(Date.parse(run.deadline)-Date.parse(run.started)).toBe(28800000);
  expect(()=>startShift(store,'manual',false)).toThrow(/already/);
  store.put('shifts',run.id,{...run,status:'failed'});
  expect(resumeShift(store,false).status).toBe('running');
  store.put('shifts',run.id,{...run,status:'completed'});
  expect(()=>resumeShift(store,false)).toThrow(/unfinished/);
});
test('unpinned remote work fails closed and releases the lock',async t=>{
  const {store}=fixture(t);
  const run=startShift(store,'manual',false);
  await expect(runShift(store,run)).rejects.toThrow(/pinned/);
  expect(currentShift(store).status).toBe('failed');
  expect(store.events(run.id).at(-1).status).toBe('failed');
  store.lock()();
});
test('local Omega shift discovers, reproduces, diagnoses and publishes durable evidence',async t=>{
  const {store,root,run}=project(t);
  runMaven.mockResolvedValueOnce(batch(true)); // full-suite baseline
  runMaven.mockResolvedValueOnce(batch(false));
  runMaven.mockResolvedValueOnce(batch(true));
  await runShift(store,run);
  expect(currentShift(store).status).toBe('completed');
  const findings=store.list('findings:'+run.id);
  expect(findings[0]).toMatchObject({classification:'flaky',test:selector,seeds:['99'],evidence:{seeds:['99'],traces:['AssertionError Seed: 99']}});
  const timeline=store.events(run.id);
  expect(timeline.filter(e=>e.status==='checkpoint').map(e=>e.stage)).toEqual(stages);
  const report=join(root,store.get('reports',run.id));
  expect(readFileSync(report,'utf8')).toContain(selector);
  await runShift(store,run);
  expect(runMaven).toHaveBeenCalledTimes(3);
  expect(verificationCalls.repair).not.toHaveBeenCalled();
  expect(verificationCalls.publish).not.toHaveBeenCalled();
});
test('seeds are extracted only from explicit failure evidence and strict classification matches conditions',()=>{
  expect(extractSeed('AssertionError seed: 12345')).toBe('12345');
  expect(extractSeed('failing seed=abc-9')).toBe('abc-9');
  expect(extractSeed('Seed: "42"')).toBe('42');
  expect(extractSeed('AssertionError without replay data')).toBeUndefined();
  const observed=(passed,conditions)=>({ok:true,conditions,coverage:null,duration:1,results:[{test:selector,passed,duration:1,trace:passed?'':'seed: 42',seed:passed?undefined:'42'}]});
  expect(classify([observed(true,'same'),observed(false,'same')],selector)).toBe('flaky');
  expect(classify([observed(true,'same'),observed(false,'different')],selector)).toBe('inconclusive');
});
test('real local worktree keeps its baseline and rejects invalid branches and files',t=>{
  const {store}=project(t);
  const {repo,sha}=checkout(store,'local/sample');
  expect(checkout(store,'local/sample').sha).toBe(sha);
  expect(()=>checkout(store,'other/app')).toThrow(/target/);
  expect(()=>tree(repo,sha,'main')).toThrow(/identity/);
  const base=tree(repo,sha);
  expect(()=>testPath(base,'pom.xml')).toThrow(/Java/);
  expect(readFileSync(testPath(base,file),'utf8')).toBe(source);
});
test.each(['conditions','coverage','results','ok'])('full suite rejects regression in %s',key=>{
  const values={conditions:'other',coverage:86,results:[],ok:false};
  expect(compare(batch(),{...batch(),[key]:values[key]})).toBeTruthy();
  expect(compare(batch(),batch())).toBe('');
});
test('deadline and stop receipts prevent new work',t=>{
  const {store,run}=project(t);
  expect(()=>checkTime({store,run:{...run,deadline:'2020-01-01'}})).toThrow(/stopping/);
  store.put('stop',run.id,true);
  expect(()=>checkTime({store,run})).toThrow(/stopping/);
});
test('Tirion refuses manual review cases and failed provider responses',async()=>{
  await expect(propose({},source,'',1000)).rejects.toThrow(/Manual/);
  vi.spyOn(CommandSubagentRunner.prototype,'run').mockResolvedValue({status:'failed',exitCode:1});
  await expect(propose({before:[],diagnosis:{risk:'low'}},source,'',1000)).rejects.toThrow(/Tirion failed/);
});
test('candidate is committed in isolation, verified twenty times and gated before PR readiness',async t=>{
  const {store,run}=project(t);
  const {repo,sha}=checkout(store,'local/sample');
  const c={store,run,repo,job:'job1'};
  const f={id:'test1',sha,file,test:selector,classification:'flaky',before:[batch(false),batch()],
    baseline:batch(),attempts:[],diagnosis:{risk:'low',confidence:'high',strategy:'async',evidence:[]}};
  const runner=vi.spyOn(CommandSubagentRunner.prototype,'run').mockResolvedValue({
    status:'succeeded',stdout:JSON.stringify({line:5,replacement:'job.join();'})
  });
  await repair(c,f,1);
  const a=f.attempts[0];
  expect(a.error).toBeUndefined();
  expect(a.repaired).toContain('job.join();');
  await repair(c,f,1);
  expect(runner).toHaveBeenCalledOnce();
  await verify(c,f,1);
  expect(a.localVerified).toBe(true);
  expect(a.after).toHaveLength(20);
  expect(runMaven).toHaveBeenCalledTimes(21);
  await publish(c,f);
  expect(a.gate.status).toBe('UNAVAILABLE');
  vi.stubEnv('ALLOW_GITHUB_WRITES','true');
  vi.stubEnv('DRY_RUN','false');
  run.settings.dryRun=false;
  c.cloud={draft:vi.fn().mockResolvedValue({number:8,sha:a.commit,url:'https://github.com/demo/sample/pull/8'}),
    gate:vi.fn().mockResolvedValueOnce({status:'FAILED',issues:['review']}).mockResolvedValue({status:'PASSED',issues:[]}),
    ready:vi.fn().mockResolvedValue(true)};
  await publish(c,f);
  expect(c.cloud.ready).not.toHaveBeenCalled();
  expect(f.review).toMatch(/Sonar/);
  await publish(c,f);
  expect(c.cloud.draft).toHaveBeenCalledOnce();
  expect(a.ready).toBe(true);
},30_000);
test('missing patch at repair limit escalates to manual review',async t=>{
  const {store,run}=project(t);
  const f={id:'x',attempts:[{}]};
  await verify({store,run},f,1);
  expect(f.review).toMatch(/limit reached.*patch/);
});
