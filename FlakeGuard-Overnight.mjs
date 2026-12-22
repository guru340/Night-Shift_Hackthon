// Place beside package.json. Node 24. Uses the installed FlakeGuard Vitest suite.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';

import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, redact } from './packages/persistence/store.ts';
import { openHarness, workflow } from './packages/workflows/omega.ts';

const root = fileURLToPath(new URL('.',import.meta.url));
process.chdir(root);
const command=process.argv[2];
if (!['check','start','resume','status','resume-check','status-check'].includes(command)) throw Error('Choose check, start, resume, status, resume-check or status-check.');
const vitest='node_modules/vitest/vitest.mjs', config='vitest.flakeguard.mjs';
for(const file of [vitest, config, 'tests/extended/workflow.test.mjs','tests/flakeguard/server.test.mjs']){
  if(!existsSync(file)) throw Error('Missing '+file+'. Install the verified suite and run npm ci first.');
}

const store=new Store(root);
const target=6*3600000;
let stop=false,harness;
// Keep the old key for six-hour runs. Recover trials created by older versions too.
const readOnly = command === 'status' || command === 'status-check';
const release = readOnly ? null : store.lock();
const campaign = store.get('overnight','active-campaign');
const trial = store.get('overnight','active-trial');
const oldTrial = campaign?.trial && !campaign.done;
const wantsTrial = ['check','resume-check','status-check'].includes(command);
const fallback = ['resume','status'].includes(command) && (!campaign || campaign.done) && trial && !trial.done;
const pointer = (wantsTrial || fallback) && !oldTrial ? 'active-trial' : 'active-campaign';
let state = pointer === 'active-trial' ? trial : campaign;
if(readOnly){
  console.log(state ? {run:state.run, cycles:state.cycles, activeSeconds:Math.floor(state.active/1000),done:state.done} : 'No run');
  store.db.close();
  process.exit(0);
}
if(command==='resume'||command==='resume-check'||(command==='check'&&state&&!state.done)){
  if(!state||state.done) throw Error('No unfinished run for this command.');
  if(state.trial) console.log('Resuming unfinished trial:', state.run);
}else{
  if(state&&!state.done) throw Error(state.trial?'Finish the previous trial using check.':'Existing campaign unfinished. Use resume.');
  const run=(command==='check'?'trial-':'night-')+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,6);
  state={run,trial:command==='check',cycles:0,active:0,tests:0,failures:0,history:{},done:false};
  store.put('overnight',pointer,state);
}
const {run}=state;
const dir=join('runs',run);
mkdirSync(dir,{recursive:true});
const logPath=join(dir,'agent-run.log');
const report=join(store.home,run+'-'+randomUUID()+'.json');
function log(text){
  const line=new Date().toISOString()+' | '+text;
  appendFileSync(logPath,line+'\n',{flush:true});
  console.log(line);
}
process.once('SIGINT',()=>{stop=true;console.log('Stopping after the current operation.');});
async function execute(seed,workers,file){
  rmSync(report,{force:true});
  const env={...process.env,CI:'true',DRY_RUN:'true',ALLOW_GITHUB_WRITES:'false'};
  for(const k of Object.keys(env)) if(/TOKEN|SECRET|PASSWORD|WEBHOOK|API_KEY/i.test(k)) delete env[k];
  const args=[vitest,'run','--config',config,'--sequence.shuffle.files','--sequence.seed='+seed,
    '--reporter=json','--outputFile='+report];
  args.push('--maxWorkers='+workers);
  if(file) args.push(file);
  const child=spawn(process.execPath,args,{stdio:['ignore','inherit','inherit'],env,timeout:600000});
  const code=await new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('exit',resolve);
  });
  if(![0,1].includes(code)||!existsSync(report)) throw Error('Vitest exited without results. Code '+code);
  const result=JSON.parse(readFileSync(report,'utf8'));
  const rows=result.testResults.flatMap(s=>s.assertionResults.map(a=>({
    duration:a.duration??0,file:relative(root,s.name).replaceAll('\\','/'),name:relative(root,s.name).replaceAll('\\','/')+' / '+a.fullName,status:a.status
  }))).filter(a=>a.status==='passed'||a.status==='failed');
  const errors=result.testResults.filter(s=>s.status==='failed'&&!s.assertionResults.some(a=>a.status==='failed'));
  if(!rows.length || errors.length || (code!==0 && !rows.some(a=>a.status==='failed'))){
    console.error(errors.map(s=>s.message));
    throw Error('Incomplete suite. Run npm test to diagnose.');
  }
  return rows;
}
function safe(value){return redact(value).replace(/[\r\n]/g,' ').slice(0,200);}
async function cycle(){
  const n=state.cycles+1;
  const job=run+'-'+n;
  const get=k=>store.get(job,k);
  const plan=get('plan')??{seed:randomInt(1,2147483647),workers:n%2?2:1};
  store.put(job,'plan',plan);
  const {seed,workers}=plan;
  async function measure(k,file){
    if(get(k))return get(k);
    log('Cycle '+n+' | '+k+' | '+(file?safe(file):'whole suite')+' seed='+seed+' workers='+workers);
    const start=performance.now();
    const rows=await execute(seed,workers,file);
    const ms=Math.floor(performance.now()-start);
    if(ms>600000||rows.every(r=>r.status==='failed'))throw Error('Stalled or fully failing suite. Check the environment.');
    const result={rows,ms};
    store.put(job,k,result);
    log('Cycle '+n+' | '+k+' saved | tests='+rows.length+' failed='+rows.filter(r=>r.status==='failed').length+' durationMs='+ms);
    return result;
  }
  const stage=(stage,work)=>({stage,execute:async()=>{
    try{return JSON.stringify(await work());}
    catch(e){console.error(e);throw e;}
  }});
  const cp=store.get('checkpoints',job);
  if(cp)log('Resuming cycle '+n+' | checkpoint='+cp.id+' next='+cp.nextNodeIds.join(','));
  await workflow(store,harness,run,job,[
    stage('reproduce',async()=>{
      const {rows}=await measure('Scout');
      return {seed,workers,observations:rows.length};
    }),
    stage('investigate',()=>{
      const {rows}=get('Scout');
      const failed=rows.filter(r=>r.status==='failed');
      const inconsistent=rows.filter(r=>state.history[r.name]?.[r.status==='passed'?'failed':'passed']);
      const candidate=failed[0]??inconsistent[0]??rows.reduce((a,b)=>a.duration>b.duration?a:b);
      const reason=failed.length?'failed':inconsistent.length?'inconsistent':'slowest';
      const selection={file:candidate.file,name:candidate.name,reason};
      store.put(job,'selection',selection);
      log('Cycle '+n+' | Investigation | '+reason+' | '+safe(candidate.name)+' | '+candidate.duration+'ms');
      return selection;
    }),
    stage('verify',async()=>{
      const selected=get('selection');
      const {rows}=await measure('Verification',selected.file);
      const result=rows.find(r=>r.name===selected.name);
      if(!result)throw Error('Selected test missing in verification.');
      log('Cycle '+n+' | Verification | isolated file | '+result.status+' | '+result.duration+'ms');
      return {status:result.status,duration:result.duration};
    }),
    stage('report',()=>{
      const first=get('Scout'),second=get('Verification');
      const next=structuredClone(state);
      next.cycles=n;
      next.active+=first.ms+second.ms;
      for(const r of [...first.rows,...second.rows]){
        const x=next.history[r.name]??={passed:0,failed:0};
        x[r.status]++;
        next.tests++;
        if(r.status==='failed')next.failures++;
      }
      const findings=Object.entries(next.history).filter(([,v])=>v.failed);
      const mixed=findings.filter(([,v])=>v.passed);
      const summary='Cycles='+n+' | activeTestSeconds='+Math.floor(next.active/1000)+' | tests='+next.tests+' | failures='+next.failures+' | mixedOutcomes='+mixed.length;
      const lines=['# FlakeGuard overnight investigation',run,summary,'Local regression testing. External dependencies mocked.','Mixed results are candidates for review. No source changes or PRs.','',...findings.map(([name,v])=>'- '+safe(name)+' passed='+v.passed+' failed='+v.failed)];
      writeFileSync(join(dir,'morning.md'),lines.join('\n')+'\n');
      store.put(job,'next',next);
      log('Morning Report | '+summary);
      return summary;
    })
  ]);
  if(!store.get('checkpoints',job)?.completedNodeIds.includes('finish'))throw Error('Missing finish checkpoint');
  state=get('next');
  state.done=state.trial||state.active>=target;
  store.put('overnight',pointer,state);
}
try {
  log('FlakeGuard | '+run+' | '+command+' | PID '+process.pid+' | '+(state.trial?'single trial':'overnight')+' | Node '+process.version);
  log('Omega regression testing with local Vitest. External integrations mocked. No PRs or repairs.');
  console.log('Log path:',logPath);
  harness=await openHarness(store);
  while(!stop&&!state.done)await cycle();
  log((!state.done?'PAUSED':state.trial?'TRIAL COMPLETE':'SIX HOURS COMPLETE')+' | activeTestSeconds='+Math.floor(state.active/1000)+' | cycles='+state.cycles);
  if(state.failures||!state.done)process.exitCode=1;
}catch(e){
  log('STOPPED EARLY | inspect terminal, then use '+(state.trial?'resume-check':'resume'));
  console.error(e);
  process.exitCode=1;
}finally{
  await harness?.stop();
  release();
  store.db.close();
  rmSync(report,{force:true});
  console.log('Log path:',logPath);
}
