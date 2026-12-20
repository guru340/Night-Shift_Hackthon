import { test, expect } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from '../flakeguard/fixture.mjs';
import { main, reportDays } from '../../packages/agents/cli.js';
import { modelFromEnv, localModel } from '../../packages/agents/team.js';
import { runReport, isDay, childPath } from '../../packages/agents/report.js';

const day = '2026-04-12';
const now = new Date(day + 'T18:00:00Z');
test.each(['2025-02-29','2026-15-12','12-04-2026',null])('reject invalid day %j', value => {
  expect(isDay(value)).toBe(false);
});
test('schedule honors UTC cutoff, explicit date and invalid combinations', async t => {
  const {root} = fixture(t);
  const days = (args, env = {}) => reportDays(root,args,env,now);
  expect(days(['--nightly'])).toEqual([]);
  expect(days(['--nightly'],{STATUS_HOUR_UTC:'18'})).toEqual([day]);
  expect(days(['--date', day])).toEqual([day]);
  expect(() => days(['--nightly','--date',day])).toThrow(/both/);
  expect(() => days(['--nightly'],{STATUS_HOUR_UTC:'24'})).toThrow(/hour/);
  await main(root,['--nightly'],{},now);
});
test('reports resume the oldest incomplete days first and skip published days', t => {
  const {root} = fixture(t);
  for(const date of [day,'2026-04-10','2026-04-11']) {
    const dir=join(root,'runs',date);
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,'checkpoint.json'),'{}');
    if(date===day) writeFileSync(join(dir,'status.md'),'published');
  }
  expect(reportDays(root,['--nightly'],{},now)).toEqual(['2026-04-10','2026-04-11']);
});
test('local team publishes once, deduplicates facts and restores a completed checkpoint', async t => {
  const {root}=fixture(t);
  mkdirSync(join(root,'notes'));
  writeFileSync(join(root,'notes',day+'.md'),'Update here\n# Wins\n- Built\nDone: Built\nBlocked: DB\nTodo: Demo');
  await main(root,[],{},now);
  const {report,skipped}=await runReport({root,day});
  expect(skipped).toBe(true);
  const text=readFileSync(report,'utf8');
  expect(text.match(/Built/g)).toHaveLength(1);
  expect(text).toMatch(/Blockers[\s\S]+DB[\s\S]+Next steps[\s\S]+Demo[\s\S]+Updates/);
  unlinkSync(report);
  await expect(runReport({root,day,model:{id:'other'}})).rejects.toThrow(/Checkpoint/);
  await runReport({root,day});
  expect(readFileSync(report,'utf8')).toBe(text);
});
test('blank notes and invalid dates cannot publish', async t => {
  const {root}=fixture(t);
  expect(() => childPath(root,'../other')).toThrow(/outside/);
  mkdirSync(join(root,'notes'));
  writeFileSync(join(root,'notes',day+'.md'),' ');
  await expect(runReport({root,day})).rejects.toThrow(/No progress/);
  await expect(runReport({root,day:'invalid'})).rejects.toThrow(/calendar/);
});
test('model configuration requires a complete HTTPS provider', async () => {
  expect(modelFromEnv({})).toBe(localModel);
  expect(()=>modelFromEnv({STATUS_MODEL:'demo'})).toThrow(/both/);
  expect(()=>modelFromEnv({STATUS_MODEL:'demo',STATUS_BASE_URL:'http://example.org'})).toThrow(/HTTPS/);
  expect(modelFromEnv({STATUS_MODEL:'demo',STATUS_BASE_URL:'https://example.org'}).id).toBe('live:demo');
  const result=await localModel.generate({agent:{id:'writer'}, messages:[{role:'user',content:JSON.stringify({Wins:[],Updates:[]})}]});
  expect(result.content).toBe('## Wins\n\nNone reported.');
});

test('dashboard dev server routes API requests to the local Express port',async()=>{
  const {default:config}=await import('../../apps/dashboard/vite.config.ts');
  expect(config.server.proxy['/api'].target).toBe('http://127.0.0.1:4317');
  expect(config.server.strictPort).toBe(true);
});
