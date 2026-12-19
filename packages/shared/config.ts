import { z } from 'zod';
import type { Store } from '../persistence/store.ts';

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const settingsSchema = z.strictObject({
  repository: z.string().regex(/^[\w-]+\/[\w.-]+$/).max(150),
  branch: z.string().regex(/^[\w-][\w./-]*$/).max(120).refine(s => !s.includes('..')),
  start: time, end: time, timezone: z.string().refine(zone => {
    try { new Intl.DateTimeFormat('en', {timeZone:zone}); return true; } catch { return false; }
  }),
  repetitions: z.number().int().min(2).max(100), attempts: z.number().int().min(1).max(3),
  maxRepairs: z.number().int().min(0).max(100), dryRun: z.boolean(), notify: z.boolean(),
}).refine(s => s.start !== s.end, 'Start and end must differ');
const env = process.env;
const integer = (name:string, fallback:number, max:number) => z.coerce.number().int().min(1).max(max).parse(env[name] || fallback);
export const limits = {
  calls: integer('MAX_MODEL_CALLS', 15, 1000), timeout: integer('COMMAND_TIMEOUT_MS', 180000, 1800000),
  concurrency: integer('MAX_CONCURRENT_AGENTS', 1, 4), api: integer('API_RATE_LIMIT', 60, 1000),
  poll: integer('POLL_SECONDS', 300, 3600) * 1000, batch: integer('BATCH_SIZE', 3, 50),
};
export function authorized(repo:string) {
  return repo === 'local/sample' || (env.GITHUB_ALLOWLIST ?? '').split(',').map(x => x.trim()).includes(repo);
}
export function settings(db:Store) {
  return settingsSchema.parse(db.get('control','settings') ?? {
    repository: env.GITHUB_OWNER || env.GITHUB_REPO ? `${env.GITHUB_OWNER}/${env.GITHUB_REPO}` : 'local/sample',
    branch:env.GITHUB_BASE_BRANCH || 'main', start:env.SHIFT_START || '23:00', end:env.SHIFT_END || '07:00',
    timezone:env.TIMEZONE || 'Asia/Kolkata', repetitions:Number(env.TEST_REPETITIONS || 20),
    attempts:Number(env.MAX_REPAIR_ATTEMPTS || 3), maxRepairs:Number(env.MAX_REPAIRS_PER_SHIFT || 5),
    dryRun:env.DRY_RUN !== 'false', notify:Boolean(env.DISCORD_WEBHOOK_URL),
  });
}
