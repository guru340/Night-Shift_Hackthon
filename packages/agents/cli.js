import { existsSync, readdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { childPath, isDay, runReport } from './report.js';
import { modelFromEnv } from './team.js';

function pendingDays(root) {
  const runs = childPath(root, 'runs');
  if (!existsSync(runs)) return [];
  return readdirSync(runs, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && isDay(entry.name))
    .map(entry => entry.name)
    .filter(day => {
      const dir = childPath(runs, day);
      return existsSync(childPath(dir, 'checkpoint.json')) && !existsSync(childPath(dir, 'status.md'));
    }).sort((a, b) => a.localeCompare(b));
}

export function reportDays(root, args, env, now) {
  const { values } = parseArgs({ args, options: { date: { type: 'string' }, nightly: { type: 'boolean' } } });
  if (values.date !== undefined) {
    if (values.nightly) throw new Error('Use --date or --nightly, not both.');
    return [values.date];
  }
  const days = new Set(pendingDays(root));
  const hour = env.STATUS_HOUR_UTC ?? '20';
  if (values.nightly && !/^(?:[01]?\d|2[0-3])$/u.test(hour)) {
    throw new Error('STATUS_HOUR_UTC must be an hour from 0 to 23.');
  }
  if (!values.nightly || now.getUTCHours() >= Number(hour)) days.add(now.toISOString().slice(0, 10));
  return [...days];
}

export async function main(root, args, env, now = new Date()) {
  const days = reportDays(root, args, env, now);
  if (!days.length) console.log('No report due.');
  for (const day of days) {
    const { report, skipped } = await runReport({ root, day, model: modelFromEnv(env) });
    console.log(`${skipped ? 'Already published' : 'Published'}: ${report}`);
  }
}

if (import.meta.main) {
  try {
    await main(process.cwd(), process.argv.slice(2), process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
