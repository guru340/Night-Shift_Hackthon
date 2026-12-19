import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, mkdirSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

export const now = () => new Date().toISOString();
export const key = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);
export function redact(text: string) {
  let clean = text.replace(/(?:Bearer |gh[pousr]_|github_pat_|sk-|squ_|sqp_)[\w.=-]+/gi, '[redacted]')
    .replace(/(password|secret|token|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
  for (const [name, value] of Object.entries(process.env)) {
    if (value && value.length >= 6 && /TOKEN|KEY|PASSWORD|SECRET|WEBHOOK/i.test(name)) clean = clean.replaceAll(value, '[redacted]');
  }
  return clean;
}
export const message = (error: unknown) => redact(error instanceof Error ? error.message : String(error)).slice(0, 700);
export type Event = {
  timestamp: string; runId: string; agent: string; jobId: string; stage: string; action: string;
  status: string; duration: number; checkpoint: string | null; error?: string; attempt: number;
};
export function directory(parent: string, name: string) {
  if (!/^[a-zA-Z0-9_.-]+$/.test(name) || ['.', '..'].includes(name)) throw new Error('Invalid storage key');
  const path = join(parent, name);
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Linked storage forbidden');
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

export class Store {
  db: DatabaseSync;
  home: string;
  root: string;
  constructor(root = process.cwd()) {
    this.root = resolve(root);
    this.home = directory(this.root, '.flakeguard');
    this.db = new DatabaseSync(join(this.home, 'operations.sqlite'));
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS records (scope TEXT, name TEXT, value TEXT NOT NULL, PRIMARY KEY(scope,name));
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, run TEXT, data TEXT);
      CREATE INDEX IF NOT EXISTS timeline ON events(run,seq);`);
  }
  get<T>(scope: string, name: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM records WHERE scope=? AND name=?').get(scope, name);
    return row && JSON.parse(String(row.value));
  }
  list<T>(scope: string): T[] {
    return this.db.prepare('SELECT value FROM records WHERE scope=? ORDER BY rowid').all(scope).map(row => JSON.parse(String(row.value)));
  }
  put(scope: string, name: string, value: unknown) {
    this.db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(scope,name) DO UPDATE SET value=excluded.value').run(scope, name, JSON.stringify(value));
  }
  // Receipts are written before control passes to the next operation, not just at stage boundaries.
  async once<T>(scope: string, name: string, work: () => Promise<T>): Promise<T> {
    const saved = this.get<T>(scope, name);
    if (saved !== undefined) return saved;
    const value = await work();
    this.put(scope, name, value);
    return value;
  }
  events(id: string): Event[] {
    return this.db.prepare('SELECT data FROM events WHERE run=? ORDER BY seq').all(id).map(row => JSON.parse(String(row.data)));
  }
  event(runId: string, jobId: string, agent: string, stage: string, status: string, fields: Partial<Event> = {}) {
    const event: Event = { timestamp: now(), runId, jobId, agent, stage, status, action: stage,
      duration: 0, checkpoint: null, attempt: 1, ...fields };
    const json = JSON.stringify(event, (_, value) => typeof value === 'string' ? redact(value) : value);
    this.db.prepare('INSERT INTO events(run,data) VALUES(?,?)').run(runId, json);
    const dir = directory(directory(this.root, 'runs'), runId);
    const line = Object.entries(JSON.parse(json)).map(([k,v]) => `${k}=${v}`).join(' ');
    for (const [name, text] of [['events.jsonl',json], ['night-shift.log',line]]) {
      const file = join(dir,name);
      const entry = lstatSync(file, { throwIfNoEntry: false });
      if (entry && (!entry.isFile() || entry.nlink > 1)) throw new Error('Unsafe log path');
      appendFileSync(file, `${text}\n`, { mode: 0o600, flush:true });
    }
  }
  // The OS releases this SQLite transaction on process death. No stale PID timeout or split brain.
  lock() {
    const db = new DatabaseSync(join(this.home, 'worker.sqlite'));
    try { db.exec('BEGIN EXCLUSIVE'); }
    catch (cause) { db.close(); throw new Error('Another shift worker owns the lock', { cause }); }
    return () => db.close();
  }
}
