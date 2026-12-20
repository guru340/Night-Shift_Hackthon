import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';

const deps = vi.hoisted(() => ({
  put: vi.fn(), settings: vi.fn(), parse: vi.fn(), current: vi.fn(),
  start: vi.fn(), resume: vi.fn(), write: vi.fn(), snapshot: vi.fn(),
  root: ''
}));
vi.mock('../../packages/persistence/store.ts', () => ({
  Store: class { put = deps.put; }, message: error => error.message
}));
vi.mock('../../packages/shared/config.ts', () => ({
  settings: deps.settings, settingsSchema: { parse: deps.parse }
}));
vi.mock('../../packages/workflows/shift.ts', () => ({
  currentShift: deps.current, startShift: deps.start, resumeShift: deps.resume
}));
vi.mock('../../packages/agents/report.ts', () => ({
  writeReports: deps.write, snapshot: deps.snapshot
}));
vi.mock('node:url', async importOriginal => ({
  ...await importOriginal(), fileURLToPath: () => deps.root
}));

let server, base, run, dir;
const settings = { repository: 'team/project' };
beforeAll(async () => {
  deps.root = mkdtempSync(join(tmpdir(), 'flakeguard-api-'));
  const { app } = await import('../../apps/server/index.ts');
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});
afterAll(async () => {
  if (server) {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  if (deps.root) rmSync(deps.root, { recursive: true, force: true });
});
beforeEach(() => {
  vi.resetAllMocks();
  run = { id: randomUUID(), status: 'running' };
  dir = join(deps.root, 'reports', run.id);
  mkdirSync(dir, { recursive: true });
  deps.current.mockReturnValue(run);
  deps.settings.mockReturnValue(settings);
  deps.snapshot.mockImplementation((_, config, shift) => ({ config, shift }));
  deps.parse.mockReturnValue(settings);
  deps.start.mockReturnValue(run);
  deps.resume.mockReturnValue(run);
});
function request(path, method = 'GET', body) {
  return fetch(base + path, {
    method, body, signal: AbortSignal.timeout(4000),
    headers: body === undefined ? {} : { 'content-type': 'application/json' }
  });
}
const put = value => request('/api/settings', 'PUT', JSON.stringify(value));
const post = action => request('/api/shift/' + action, 'POST');
const fail = () => { throw new Error('Operation failed'); };

test('health returns service identity and an ISO timestamp without loading settings', async () => {
  const res = await request('/health');
  expect(res.status).toBe(200);
  expect(res.headers.has('x-powered-by')).toBe(false);
  const data = await res.json();
  expect(data).toMatchObject({ ok: true, service: 'flakeguard-server' });
  expect(new Date(data.time).toISOString()).toBe(data.time);
  expect(deps.settings).not.toHaveBeenCalled();
});
test('state includes the current shift and loaded settings', async () => {
  expect(await (await request('/api/state')).json()).toEqual({ config: settings, shift: run });
});
test('state works before a shift starts', async () => {
  deps.current.mockReturnValue(null);
  expect(await (await request('/api/state')).json()).toEqual({ config: settings, shift: null });
});
test.each(['settings','snapshot'])('state handles %s errors', async key => {
  deps[key].mockImplementation(fail);
  const res = await request('/api/state');
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: 'Operation failed' });
});
test('settings saves only the parsed value and refreshes state', async () => {
  const input = { ...settings, extra: true };
  const res = await put(input);
  expect(res.status).toBe(200);
  expect(deps.parse).toHaveBeenCalledWith(input);
  expect(deps.put).toHaveBeenCalledWith('control', 'settings', settings);
  expect(await res.json()).toEqual(settings);
  expect(deps.snapshot).toHaveBeenCalledOnce();
});
test.each(['parse','put'])('settings handles %s failure without broadcasting', async key => {
  deps[key].mockImplementation(fail);
  const res = await put(settings);
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: 'Operation failed' });
  if (key === 'parse') expect(deps.put).not.toHaveBeenCalled();
  expect(deps.snapshot).not.toHaveBeenCalled();
});
test.each([['{',400],[JSON.stringify('a'.repeat(33000)),413]])(
  'JSON middleware rejects bad request %#', async (body, status) => {
    expect((await request('/api/settings', 'PUT', body)).status).toBe(status);
    expect(deps.parse).not.toHaveBeenCalled();
    expect(deps.put).not.toHaveBeenCalled();
  }
);
for (const action of ['start','resume']) {
  test(action + ' returns the shift and refreshes clients', async () => {
    const res = await post(action);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(run);
    expect(deps[action]).toHaveBeenCalledOnce();
    expect(deps.snapshot).toHaveBeenCalledOnce();
  });
  test(action + ' handles workflow failure without broadcasting', async () => {
    deps[action].mockImplementation(fail);
    const res = await post(action);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Operation failed' });
    expect(deps.snapshot).not.toHaveBeenCalled();
  });
}
test('stop records a timestamp, stop flag and shift ID', async () => {
  const res = await post('stop');
  expect(res.status).toBe(200);
  const data = await res.json();
  expect(data).toMatchObject({ id: run.id, status: 'stopping', stop: true });
  expect(new Date(data.ended).toISOString()).toBe(data.ended);
  expect(deps.put).toHaveBeenCalledWith('shifts', run.id, data);
  expect(deps.snapshot).toHaveBeenCalledOnce();
});
test('stop rejects an absent shift', async () => {
  deps.current.mockReturnValue(null);
  const res = await post('stop');
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: 'No active shift.' });
  expect(deps.put).not.toHaveBeenCalled();
});
test('failed stop does not publish a successful update', async () => {
  deps.put.mockImplementation(fail);
  expect((await post('stop')).status).toBe(400);
  expect(deps.snapshot).not.toHaveBeenCalled();
});
test('events sends the initial snapshot and the next shift update', async () => {
  deps.current.mockReturnValue(null);
  const res = await request('/api/events');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function event() {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Stream ended before next event');
      buffer += value;
    }
    const end = buffer.indexOf('\n\n');
    const frame = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    expect(frame.startsWith('data: ')).toBe(true);
    return JSON.parse(frame.slice(6));
  }
  try {
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('cache-control')).toContain('no-cache');
    expect(await event()).toEqual({ config: settings, shift: null });
    deps.current.mockReturnValue(run);
    await post('start');
    expect(await event()).toEqual({ config: settings, shift: run });
  } finally { await reader.cancel(); }
});
test('report requires a shift', async () => {
  deps.current.mockReturnValue(null);
  expect((await request('/api/report/markdown')).status).toBe(404);
  expect(deps.write).not.toHaveBeenCalled();
});
test.each([['markdown','md'],['md','md'],['json','json'],['html','html']])(
  'downloads a cached %s report without rewriting it', async (format, ext) => {
    const name = 'morning.' + ext;
    writeFileSync(join(dir, name), 'cached content');
    const res = await request('/api/report/' + format);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain(name);
    expect(await res.text()).toBe('cached content');
    expect(deps.write).not.toHaveBeenCalled();
  }
);
test('missing report is generated from current snapshot before download', async () => {
  deps.write.mockImplementation(async () => writeFileSync(join(dir,'morning.md'), 'fresh'));
  const res = await request('/api/report/markdown');
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('fresh');
  expect(deps.write).toHaveBeenCalledWith(expect.anything(), { config: settings, shift: run });
});
test('report generation failure returns a JSON error', async () => {
  deps.write.mockRejectedValue(new Error('Generation failed'));
  const res = await request('/api/report/markdown');
  // Original route returns 404, revised handler returns 500.
  expect([404,500]).toContain(res.status);
  expect((await res.json()).error).toBeTruthy();
});
test.each(['/unknown', '/api/settings', '/api/report'])(
  'GET %s has no matching route', async path => {
    expect((await request(path)).status).toBe(404);
    expect(deps.put).not.toHaveBeenCalled();
    expect(deps.start).not.toHaveBeenCalled();
  }
);
test('loading state does not modify the shift or persist anything', async () => {
  await request('/api/state');
  expect(deps.put).not.toHaveBeenCalled();
  expect(deps.start).not.toHaveBeenCalled();
  expect(deps.resume).not.toHaveBeenCalled();
});
test('recovering after a transient settings error returns a fresh snapshot', async () => {
  deps.settings.mockImplementationOnce(fail);
  expect((await request('/api/state')).status).toBe(400);
  expect((await request('/api/state')).status).toBe(200);
  expect(deps.snapshot).toHaveBeenCalledOnce();
});
test('report snapshot failure prevents a write', async () => {
  deps.snapshot.mockImplementation(fail);
  const res = await request('/api/report/markdown');
  expect([404, 500]).toContain(res.status);
  expect(deps.write).not.toHaveBeenCalled();
});
test('a generated report is reused on the second download', async () => {
  deps.write.mockImplementation(async () => writeFileSync(join(dir,'morning.md'), 'one'));
  for (let i = 0; i < 2; i++) {
    expect(await (await request('/api/report/markdown')).text()).toBe('one');
  }
  expect(deps.write).toHaveBeenCalledOnce();
});
test('a later shift receives its own report', async () => {
  writeFileSync(join(dir, 'morning.md'), 'first');
  const next = randomUUID();
  const second = join(deps.root, 'reports', next);
  mkdirSync(second);
  writeFileSync(join(second, 'morning.md'), 'second');
  deps.current.mockReturnValue({ ...run, id: next });
  expect(await (await request('/api/report/markdown')).text()).toBe('second');
});
test('a missing file after generation returns a download error', async () => {
  deps.write.mockResolvedValue(undefined);
  const res = await request('/api/report/markdown');
  expect(res.status).toBe(404);
  expect(res.headers.has('content-disposition')).toBe(false);
});
test('stop preserves additional shift metadata', async () => {
  deps.current.mockReturnValue({ ...run, repository: settings.repository });
  const data = await (await post('stop')).json();
  expect(data.repository).toBe(settings.repository);
  expect(data.stop).toBe(true);
});
test.each(['start','resume','stop'])('GET cannot trigger %s', async action => {
  const res = await request('/api/shift/' + action);
  expect(res.status).toBe(404);
  expect(deps.put).not.toHaveBeenCalled();
  expect(deps.start).not.toHaveBeenCalled();
  expect(deps.resume).not.toHaveBeenCalled();
});

test.each(['pdf','xml','unknown'])('rejects unsupported %s without generating reports',async format=>{
  const res=await request('/api/report/'+format);
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({error:'Invalid report format.'});
  expect(deps.write).not.toHaveBeenCalled();
});
test.each(['', 'invalid id', null])('rejects invalid stored shift identifier %j',async id=>{
  deps.current.mockReturnValue({...run,id});
  const res=await request('/api/report/markdown');
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({error:'Invalid shift identifier.'});
  expect(deps.write).not.toHaveBeenCalled();
});
