import { mkdtempSync, rmSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkout, tree, testPath } from '../../packages/integrations/git.ts';
import { Store } from '../../packages/persistence/store.ts';
import { discover } from '../../packages/agents/java.ts';

test('sample checkout pins Java discovery to the same Git object in isolated worktrees', async t => {
  const dir = mkdtempSync(join(tmpdir(),'fg-git-'));
  const db = new Store(dir);
  t.after(()=>{ db.db.close(); rmSync(dir,{recursive:true,force:true}); });
  for (const path of ['src','pom.xml']) cpSync(join('sample-java-app',path),join(dir,'sample-java-app',path),{recursive:true});
  const {repo,sha} = checkout(db,'local/sample');
  const root = tree(repo,sha);
  assert.equal(tree(repo,sha),root);
  const work = tree(repo,sha,'flakeguard/integration');
  assert.notEqual(root,work);
  assert.deepEqual(await discover(root),await discover(work));
  assert.ok((await discover(root)).some(r=>r.test.includes('AsyncTimingFixture#')));
  assert.throws(()=>testPath(work,'../../.env'));
  assert.throws(()=>tree(repo,sha,'main'));
});
