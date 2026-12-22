import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../packages/persistence/store.ts';
import { currentShift, resumeShift, runShift, startShift } from '../packages/workflows/shift.ts';
import { writeReports, snapshot } from '../packages/agents/report.ts';
import { settings } from '../packages/shared/config.ts';

const store = new Store(process.cwd());
const command = process.argv[2] || 'status';
if (command === 'start') {
  const run = startShift(store, process.env.DEMO_RUN === 'true' ? 'demo' : 'overnight', false);
  await runShift(store, run);
  console.log(JSON.stringify(store.get('shifts', run.id), null, 2));
} else if (command === 'resume') {
  const run = resumeShift(store, false);
  await runShift(store, run);
  console.log(JSON.stringify(store.get('shifts', run.id), null, 2));
} else if (command === 'status') {
  console.log(JSON.stringify(currentShift(store) ?? { status: 'idle', settings: settings(store) }, null, 2));
} else if (command === 'stop') {
  const run = currentShift(store);
  if (run?.status === 'running') {
    store.put('shifts', run.id, { ...run, status: 'stopped', stop: true, ended: new Date().toISOString(), current: undefined });
    store.put('stop', run.id, true);
    console.log(`Stopped ${run.id}`);
  } else console.log('No active shift.');
} else if (command === 'report') {
  const run = currentShift(store);
  if (!run) throw new Error('No shift exists.');
  const path = join(process.cwd(), 'reports', run.id, 'morning.html');
  if (!existsSync(path)) await writeReports(store, snapshot(store, run.settings, run));
  console.log(path);
} else throw new Error(`Unknown shift command: ${command}`);
store.db.close();
