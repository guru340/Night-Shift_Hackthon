import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, reportDays } from '../src/cli.js';
import { runReport } from '../src/report.js';
import { localModel, modelFromEnv } from '../src/team.js';

const day = '2026-09-23';
const nightly = ['--nightly'];
const notes = '# Status\n- Win: Fixed search\nDone: Fixed search\nBlocked: DNS\nNext: Test mobile\nFYI: Planning Friday';

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'nightshift-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'notes'));
  const source = join(root, 'notes', `${day}.md`);
  writeFileSync(source, notes);
  const dir = join(root, 'runs', day);
  const read = file => readFileSync(join(dir, file), 'utf8');
  const events = () => read('events.jsonl').trim().split('\n').map(line => JSON.parse(line));
  return { root, dir, source, read, events };
}

test('two agents hand off facts, log every step and publish only once per UTC date', async t => {
  const { root, read, events } = project(t);
  const now = new Date(`${day}T20:00:00Z`);
  await Promise.all([main(root, nightly, {}, now), main(root, nightly, {}, now)]);
  const report = read('status.md');
  assert.match(report, /## Wins\n\n- Fixed search\n\n## Blockers\n\n- DNS/u);
  assert.match(report, /## Next steps\n\n- Test mobile\n\n## Updates\n\n- FYI: Planning Friday/u);
  const log = events();
  for (const item of log) assert.equal(new Date(item.timestamp).toISOString(), item.timestamp);
  for (const kind of ['workflow.step.started', 'workflow.step.finished']) {
    assert.deepEqual(log.filter(item => item.event === kind).map(item => item.nodeId), ['input', 'analyze', 'draft', 'report']);
  }
  assert.equal(log.filter(item => item.event === 'run.skipped').length, 1);
  assert.doesNotMatch(read('events.jsonl'), /Fixed search/u);
  assert.equal((await runReport({ root, day })).skipped, true);
});

test('a new process continues from the saved analyst output after abrupt exit', { timeout: 90_000 }, async t => {
  const { root, source, read, events } = project(t);
  const script = fileURLToPath(new URL('./fixtures/interrupt.js', import.meta.url));
  const child = spawnSync(process.execPath, [script, day], { cwd: root, encoding: 'utf8', timeout: 45_000 });
  assert.equal(child.status, 73, child.stderr);
  assert.deepEqual(JSON.parse(read('checkpoint.json')).nextNodeIds, ['draft']);
  rmSync(source);
  const tomorrow = new Date('2026-09-24T01:00:00Z');
  assert.deepEqual(reportDays(root, nightly, {}, tomorrow), [day]);
  await main(root, nightly, {}, tomorrow);
  assert.match(read('status.md'), /Fixed search/u);
  assert.equal(events().filter(item => item.nodeId === 'analyze' && item.event === 'workflow.step.started').length, 1);
  assert.deepEqual(reportDays(root, nightly, {}, tomorrow), []);
});

test('a failed writer retries without replaying the analyst; terminal checkpoints can republish', async t => {
  const { root, dir, events, read } = project(t);
  const model = {
    ...localModel,
    async generate(request) {
      if (request.agent.id === 'writer') throw new Error('unavailable');
      return localModel.generate(request);
    },
  };
  await assert.rejects(runReport({ root, day, model }), /failed at draft/u);
  assert.equal(existsSync(join(dir, 'status.md')), false);
  assert.equal(events().at(-1).event, 'run.failed');
  await assert.rejects(runReport({ root, day, model: { ...model, id: 'different' } }), /does not match/u);
  const { report } = await runReport({ root, day });
  const first = read('status.md');
  rmSync(report);
  await runReport({ root, day });
  assert.equal(read('status.md'), first);
  assert.deepEqual(events().filter(item => item.event === 'workflow.step.finished').map(item => item.nodeId),
    ['input', 'analyze', 'draft', 'report']);
});

test('schedule boundaries, manual dates and invalid or missing notes', async t => {
  const { root, source, read } = project(t);
  const now = new Date(`${day}T19:59:59Z`);
  await main(root, nightly, {}, now);
  assert.deepEqual(reportDays(root, nightly, { STATUS_HOUR_UTC: '19' }, now), [day]);
  assert.throws(() => reportDays(root, nightly, { STATUS_HOUR_UTC: '24' }, now), /hour/u);
  assert.throws(() => reportDays(root, [...nightly, '--date', day], {}, now), /not both/u);
  for (const invalid of ['2026-02-29', '2026-13-01', '../escape', '..\\escape', '2026-09-23/../other']) {
    await assert.rejects(main(root, ['--date', invalid], {}), /calendar date/u);
  }
  await assert.rejects(main(root, ['--date', '2026-09-22'], {}), { code: 'ENOENT' });
  writeFileSync(source, '  ');
  await assert.rejects(main(root, [], {}, now), /No progress notes/u);
  writeFileSync(source, '## Wins\n\n- Published\n## Next steps\n* Collect feedback');
  await main(root, ['--date', day], {});
  assert.match(read('status.md'), /## Wins\n\n- Published/u);
  assert.match(read('status.md'), /## Next steps\n\n- Collect feedback/u);
  assert.match(read('status.md'), /## Blockers\n\nNone reported\./u);
  assert.doesNotMatch(read('status.md'), /## Updates/u);
});

test('a linked run directory cannot redirect report or log writes', async t => {
  const { root, dir } = project(t);
  const target = join(root, 'runs-other');
  mkdirSync(target);
  mkdirSync(join(root, 'runs'));
  symlinkSync(target, dir, 'junction');
  await assert.rejects(main(root, ['--date', day], {}), /Linked files/u);
  assert.equal(existsSync(join(target, 'events.jsonl')), false);
  assert.equal(existsSync(join(target, 'status.md')), false);
});

test('a linked runs root is rejected before creating any directories under it', async t => {
  const { root } = project(t);
  const target = join(root, 'notes');
  symlinkSync(target, join(root, 'runs'), 'junction');
  await assert.rejects(runReport({ root, day }), /Linked files/u);
  assert.equal(existsSync(join(target, day)), false);
});

test('a hard-linked journal cannot append to an unrelated file', async t => {
  const { root, dir, source } = project(t);
  mkdirSync(dir, { recursive: true });
  linkSync(source, join(dir, 'events.jsonl'));
  await assert.rejects(runReport({ root, day }), /Linked files/u);
  assert.equal(readFileSync(source, 'utf8'), notes);
});

test('local inference is the default and live inference requires explicit HTTPS configuration', () => {
  assert.equal(modelFromEnv({}), localModel);
  const config = { STATUS_MODEL: 'test' };
  assert.throws(() => modelFromEnv(config), /Set both/u);
  assert.throws(() => modelFromEnv({ ...config, STATUS_BASE_URL: 'file:///invalid' }), /HTTPS/u);
  const provider = modelFromEnv({ ...config, STATUS_BASE_URL: 'https://github.com/future-agi/omega' });
  assert.equal(provider.id, 'live:test');
});
