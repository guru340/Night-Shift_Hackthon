import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../../packages/persistence/store.ts';

test('SIGKILL during fourth Omega stage resumes only unfinished work', { timeout: 150_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'fg-recovery-'));
  const db = new Store(cwd);
  t.after(() => {
    db.db.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  const worker = new URL('./worker.ts', import.meta.url);
  const child = fork(worker, ['--interrupt'], { cwd, timeout: 65_000 });
  let killed = false;
  child.on('message', signal => { if (signal === 'kill-now') killed = child.kill('SIGKILL'); });
  await once(child, 'exit');
  assert.ok(killed, 'worker never reached the repair boundary');
  assert.deepEqual(db.get<{nextNodeIds:string[]}>('checkpoints','single')?.nextNodeIds, ['repair']);
  const resumed = fork(worker, [], { cwd, timeout: 65_000 });
  const [code] = await once(resumed, 'exit');
  assert.equal(code, 0);
  const events = db.events('recovery');
  const effects = events.filter(e => e.status === 'effect').map(e => e.stage);
  assert.deepEqual(effects, ['discover','reproduce','investigate','repair','verify','publish','report']);
  assert.equal(events.filter(e => e.status === 'entered').length, 8);
  assert.equal(events.filter(e => e.status === 'recovered').length, 1);
});
