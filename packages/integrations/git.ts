import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { directory, key, type Store } from '../persistence/store.ts';

export function git(cwd: string, ...args: string[]) {
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' };
  const binary = process.env.GIT_EXECUTABLE || (process.platform === 'win32' ? 'C:\\Program Files\\Git\\cmd\\git.exe' : '/usr/bin/git');
  return execFileSync(binary, ['-c',`core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,'-c','core.autocrlf=false',
    '-c','user.name=FlakeGuard AI','-c','user.email=flakeguard@localhost', ...args],
  { cwd, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 4_000_000, windowsHide: true }).trimEnd();
}

// Never run target Git hooks, inherit credential helpers or check out a target's .git directory.
export function checkout(store: Store, repository: string, revision?: string) {
  const repo = directory(store.home, `repo-${key(repository)}`);
  if (!existsSync(join(repo,'.git'))) git(repo, 'init', '-b', 'snapshot');
  if (repository === 'local/sample') {
    const root = join(store.root,'sample-java-app');
    for (const file of ['pom.xml','src']) cpSync(join(root,file), join(repo,file), {
      recursive:true, filter: path => !lstatSync(path).isSymbolicLink(),
    });
    git(repo, 'add', '--', 'pom.xml', 'src');
    if (git(repo,'diff','--cached','--name-only')) git(repo,'commit','-m','Snapshot order service');
    return { repo, sha: git(repo,'rev-parse','HEAD') };
  }
  if (!revision || !/^[a-f0-9]{40}$/.test(revision) || !/^[\w-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid remote target');
  git(repo,'fetch','--no-tags','--depth=1',`https://github.com/${repository}.git`,revision);
  if (git(repo,'rev-parse','FETCH_HEAD') !== revision) throw new Error('Unexpected Git revision');
  return { repo, sha:revision };
}
export function tree(repo: string, sha: string, branch?: string) {
  if (!/^[a-f0-9]{40}$/.test(sha) || (branch && !/^flakeguard\/[a-z0-9-]+$/.test(branch))) throw new Error('Unsafe worktree identity');
  const root = join(repo, '..', `tree-${key(branch ?? sha)}`);
  if (!existsSync(root)) {
    git(repo, 'worktree','add', ...(branch ? ['-b',branch] : ['--detach']), root, sha);
  }
  const resolveCanonical = process.platform === 'win32' ? realpathSync.native : realpathSync;
  const common = resolveCanonical(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  const expected = resolveCanonical(join(repo, '.git'));
  const canonical = (value: string) => value.toLowerCase();
  if (lstatSync(root).isSymbolicLink() || canonical(common) !== canonical(expected)) throw new Error('Untrusted worktree');
  if (branch && git(root, 'branch','--show-current') !== branch) throw new Error('Unexpected branch');
  if (!branch && (git(root,'rev-parse','HEAD') !== sha || git(root,'status','--porcelain'))) throw new Error('Baseline changed');
  return root;
}
export function testPath(root: string, file: string) {
  if (!/^src\/test\/java\/(?:[\w$]+\/)*[\w$]+\.java$/.test(file)) throw new Error('Only Java test files permitted');
  const path = join(root,file);
  const stat = lstatSync(path);
  const resolveCanonical = process.platform === 'win32' ? realpathSync.native : realpathSync;
  if (!stat.isFile() || stat.nlink !== 1 || resolveCanonical(path) !== resolveCanonical(root) + sep + file.split('/').join(sep)) throw new Error('Unsafe test file');
  return path;
}
export function applyCandidate(root: string, sha: string, file: string, source: string) {
  const path = testPath(root, file);
  if (git(root, 'rev-parse', 'HEAD') === sha) {
    writeFileSync(path, source);
    git(root, 'add','--',file);
    if (git(root,'diff','--cached','--name-only') !== file) throw new Error('Patch scope violation');
    git(root,'commit','-m',`Synchronize ${file.split('/').at(-1)} with task completion`);
  }
  if (git(root,'rev-parse','HEAD^') !== sha || git(root,'diff','--name-only',sha,'HEAD') !== file ||
      git(root,'status','--porcelain') || readFileSync(path,'utf8') !== source) throw new Error('Unexpected repair content');
  return { commit: git(root,'rev-parse','HEAD'), diff: git(root,'diff','--no-ext-diff',sha,'HEAD','--',file) };
}
