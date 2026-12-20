// @vitest-environment happy-dom
import { test, expect, vi, afterEach } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { Findings } from '../../apps/dashboard/Findings.tsx';
import { Overview } from '../../apps/dashboard/Overview.tsx';
import { Recovery, Agents } from '../../apps/dashboard/Operations.tsx';
import { Report } from '../../apps/dashboard/Report.tsx';
import { clock, tone, passRate, agentState, duration } from '../../apps/dashboard/data.ts';

const settings={repository:'demo/sample',branch:'main',start:'22:00',end:'07:00',timezone:'UTC',dryRun:true,repetitions:20,attempts:2,maxRepairs:3};
const started='2026-01-01T10:00:00Z';
const run={id:'sample',settings,started,deadline:'2026-01-01T18:00:00Z',ended:'2026-01-01T11:00:00Z',status:'completed'};
const batch=passed=>({results:[{test:'A#test',passed,trace:passed?'':'timeout',duration:20}],coverage:90,ok:true});
const finding={id:'a',test:'A#test',file:'A.java',sha:'a'.repeat(40),status:'draft',classification:'flaky',
  diagnosis:{confidence:'high',risk:'low',strategy:'async',hypothesis:'Missing barrier',solution:'Join',evidence:['timeout']},
  before:[batch(false),batch(true)],baseline:batch(false),review:'Check change',
  attempts:[{number:1,localVerified:true,after:[batch(true)],suite:batch(true),diff:'-sleep\n+join',original:'sleep',repaired:'join',
    gate:{status:'PASSED',issues:[]},pr:{number:5,url:'https://github.com/demo/sample/pull/5'}}]};
const events=['failed','recovered','running','checkpoint'].map(status=>({
  status,agent:'Scout',duration:200,stage:'discover',action:'discover',timestamp:started,jobId:'job',checkpoint:'saved',attempt:1
}));
// Use API responses here so the browser test never imports the SQLite-backed server.
const data = {
  settings, run, events,
  findings: [{ ...finding, trust: 'Verified' }],
  metrics: { executions: 5, flaky: 1, verified: 1, prs: 1, reviews: 1, gate: 'PASSED' },
  nextAction: 'Review flagged tests and their evidence.'
};
const idle = {
  settings, events: [], findings: [],
  metrics: { executions: 0, flaky: 0, verified: 0, prs: 0, reviews: 0, gate: 'UNAVAILABLE' },
  nextAction: 'Start a shift to collect test evidence.'
};
afterEach(()=>vi.unstubAllGlobals());
test.each([['running','blue'],['pending','yellow'],['ERROR','red'],['passed','green'],['idle','neutral']])('color for %s',(status,color)=>{
  expect(tone(status)).toBe(color);
});
test('dashboard durations clamp expired clocks and preserve units',()=>{
  expect(clock(-1000)).toBe('00:00:00');
  expect([undefined,50,1250,61000].map(duration)).toEqual(['—','50 ms','1.3 s','00:01:01']);
});
test('unknown runs do not contribute to pass rates',()=>{
  expect(passRate([{...finding,before:[...finding.before,{results:[]}]}],false)).toBe('1/2 passed (50%)');
  expect(passRate([finding],true)).toBe('1/1 passed (100%)');
  expect(agentState(data,'Scout').status).toBe('interrupted');
});
for(const [Component,label] of [[Overview,'Quality gate'],[Recovery,'Workflow stages'],[Agents,'Event log'],[Report,'Shift summary']]){
  test(label+' renders before and after a shift',()=>{
    for(const state of [idle,data]) expect(render(h(Component,{data:state}))).toContain(label);
  });
}
test.each([true,false])('findings render empty and populated views, repair=%s',repair=>{
  expect(render(h(Findings,{data:idle,repair}))).toContain(repair?'No repairs':'No tests');
  const text=render(h(Findings,{data,repair,selected:'a'}));
  expect(text).toContain('A#test');
  expect(text).toContain(repair?'Why should I trust':'Missing barrier');
});
test('live dashboard renders settings, handles validation and saves, then reconnects',async()=>{
  document.body.innerHTML='<div id="root"></div>';
  let stream;
  vi.stubGlobal('EventSource',class {constructor(){stream=this} close(){}});
  const fetchMock=vi.fn().mockResolvedValueOnce(Response.json(idle));
  vi.stubGlobal('fetch',fetchMock);
  await import('../../apps/dashboard/main.tsx');
  const shown=text=>vi.waitFor(()=>expect(document.body.textContent).toContain(text),{timeout:5000});
  await shown('Waiting for the next shift');
  stream.onmessage({data:JSON.stringify(data)});
  await shown('Live updates');
  for(const [path,label] of [['agents','Event log'],['recovery','Workflow stages'],['report','Shift summary'],['settings','Shift schedule']]){
    location.hash='#'+path;
    window.dispatchEvent(new Event('hashchange'));
    await shown(label);
  }
  const form=document.querySelector('form');
  const submit=()=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  const zone=form.querySelector('[name=timezone]');
  zone.value='Invalid/Zone';
  submit();
  await shown('Enter a valid IANA');
  zone.value='UTC';
  fetchMock.mockResolvedValueOnce(Response.json({error:'Invalid settings'},{status:400}));
  submit();
  await shown('Invalid settings');
  fetchMock.mockResolvedValueOnce(Response.json(settings));
  submit();
  await shown('Settings saved');
  expect(fetchMock).toHaveBeenLastCalledWith('/api/settings',expect.objectContaining({method:'PUT'}));
  stream.onerror();
  await shown('Live updates interrupted');
});

test('landscape switches palettes for night and sunrise',async()=>{
  const {Landscape}=await import('../../apps/dashboard/Landscape.tsx');
  expect(render(h(Landscape))).toContain('#10172d');
  expect(render(h(Landscape,{sunrise:true}))).toContain('#24233b');
});
