import express from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settingsSchema, settings as loadSettings } from '../../packages/shared/config.ts';
import { currentShift, resumeShift, startShift } from '../../packages/workflows/shift.ts';
import { writeReports, snapshot } from '../../packages/agents/report.ts';
import { Store, message } from '../../packages/persistence/store.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const store = new Store(root);
const app = express();
app.disable('x-powered-by');
const listeners = new Set<(value: unknown) => void>();
app.use(express.json({ limit: '32kb' }));

function view() {
  const settings = loadSettings(store);
  return snapshot(store, settings, currentShift(store));
}
function broadcast() {
  const body = JSON.stringify(view());
  for (const listener of listeners) listener(body);
}
function result<T>(work: () => T, response: express.Response) {
  try { response.json(work()); } catch (error) { response.status(400).json({ error: message(error) }); }
}

app.get('/api/state', (_request, response) => result(view, response));
app.get('/api/events', request => {
  request.setTimeout(0);
  const response = request.res;
  if (!response) return;
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const send = (value: unknown) => response.write(`data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`);
  const listener = (value: unknown) => send(value);
  listeners.add(listener); send(view());
  request.on('close', () => listeners.delete(listener));
});
app.put('/api/settings', (request, response) => result(() => {
  const value = settingsSchema.parse(request.body);
  store.put('control', 'settings', value);
  broadcast();
  return value;
}, response));
app.post('/api/shift/start', (_request, response) => result(() => { const run = startShift(store); broadcast(); return run; }, response));
app.post('/api/shift/resume', (_request, response) => result(() => { const run = resumeShift(store); broadcast(); return run; }, response));
app.post('/api/shift/stop', (_request, response) => result(() => {
  const run = currentShift(store);
  if (!run) throw new Error('No active shift.');
  const stopped = { ...run, status: 'stopping', stop: true, ended: new Date().toISOString() };
  store.put('shifts', run.id, stopped); broadcast(); return stopped;
}, response));
app.get('/api/report/:format', async (request, response) => {
  try {
    const run = currentShift(store);
    if (!run) throw new Error('No report is available.');
    const report = join(root, 'reports', run.id, `morning.${request.params.format === 'markdown' ? 'md' : request.params.format}`);
    if (!existsSync(report)) await writeReports(store, view());
    response.download(report);
  } catch (error) { response.status(404).json({ error: message(error) }); }
});
app.get('/health', (_request, response) => response.json({ ok: true, service: 'flakeguard-server', time: new Date().toISOString() }));

const port = Number(process.env.PORT || 4317);
if (import.meta.main) app.listen(port, () => console.log(JSON.stringify({ service: 'flakeguard-server', port })));
export { app };
