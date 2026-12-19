import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { Store } from '../packages/persistence/store.ts';
import { settings } from '../packages/shared/config.ts';

const root = process.cwd();
const checks: { name: string; ok: boolean; detail: string }[] = [];
function command(name: string, args: string[]) {
  const result = spawnSync(name, args, { cwd: root, encoding: 'utf8', timeout: 10_000, windowsHide: true });
  return { ok: result.status === 0, detail: (result.stdout || result.stderr || '').trim().split('\n')[0] || `exit ${result.status}` };
}
function add(name: string, ok: boolean, detail: string) { checks.push({ name, ok, detail }); }
add('Node.js 22.18+', Number(process.versions.node.split('.')[0]) >= 22 && Number(process.versions.node.split('.')[1]) >= 18, process.version);
add('Git', command('git', ['--version']).ok, 'git executable');
add('Java 21+', command('java', ['-version']).ok, 'java executable');
add('Maven Wrapper', existsSync(join(root, 'sample-java-app', process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw')), 'sample-java-app wrapper');
add('Omega SDK', Boolean(await import('@future-agi/omega-sdk')), 'installed @future-agi/omega-sdk');
add('Omega memory', Boolean(await import('@future-agi/omega-memory')), 'installed @future-agi/omega-memory');
add('Tirion CLI', command(process.env.TIRION_COMMAND || 'tirion', ['--help']).ok, 'configure TIRION_COMMAND if missing');
add('GitHub configuration', Boolean(process.env.GITHUB_TOKEN && process.env.GITHUB_OWNER && process.env.GITHUB_REPO), 'read-only inspection needs GITHUB_TOKEN and owner/repo');
add('SonarQube configuration', Boolean(process.env.SONAR_TOKEN && process.env.SONAR_PROJECT_KEY && process.env.SONAR_ORGANIZATION), 'CI scan needs SONAR_TOKEN, project and organization');
try { const db = new Store(root); settings(db); db.db.close(); add('SQLite persistence', true, '.flakeguard/operations.sqlite'); }
catch (error) { add('SQLite persistence', false, error instanceof Error ? error.message : String(error)); }
for (const check of checks) console.log(`${check.ok ? 'OK ' : 'ERR'} ${check.name}: ${check.detail}`);
if (checks.some(check => !check.ok)) process.exitCode = 1;
