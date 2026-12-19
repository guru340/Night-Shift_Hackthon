import { constants, existsSync, lstatSync, realpathSync } from 'node:fs';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { writeFileAtomically, writeFileExclusively } from '@future-agi/omega-memory';
import { localModel, runTeam } from './team.js';

const dayPattern = /^\d{4}-\d{2}-\d{2}$/u;

export function isDay(day) {
  if (typeof day !== 'string' || !dayPattern.test(day)) return false;
  const date = new Date(day);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day;
}

// Walk one component at a time so a pre-existing link cannot redirect a later mkdir or write.
export function childPath(parent, name) {
  const base = realpathSync(parent);
  const path = join(base, name);
  if (dirname(path) !== base) throw new Error('Path outside the allowed directory.');
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return path;
  if (entry.isSymbolicLink() || (entry.isFile() && entry.nlink > 1)) {
    throw new Error('Linked files and directories are not allowed.');
  }
  const canonical = realpathSync(path);
  if (dirname(canonical) !== base) throw new Error('Path outside the allowed directory.');
  return canonical;
}

function journal(dir) {
  const file = childPath(dir, 'events.jsonl');
  const flag = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0);
  return (event, fields = {}) => {
    const record = { timestamp: new Date().toISOString(), event, ...fields };
    return appendFile(file, `${JSON.stringify(record)}\n`, { flag, mode: 0o600, flush: true });
  };
}

function recordProgress(checkpointPath, log) {
  return async ({ kind, workflowRunId, nodeId, superstep, checkpoint }) => {
    if (kind === 'workflow.model.stream') return;
    if (kind === 'workflow.checkpointed') {
      await writeFileAtomically(checkpointPath, JSON.stringify(checkpoint));
    }
    await log(kind, { workflowRunId, nodeId, superstep, phase: checkpoint?.phase, next: checkpoint?.nextNodeIds });
  };
}

async function loadNotes(root, day, log) {
  const path = childPath(childPath(root, 'notes'), `${day}.md`);
  await log('notes.read.started');
  const notes = (await readFile(path, 'utf8')).trim();
  if (!notes) throw new Error(`No progress notes in ${path}`);
  await log('notes.read.finished');
  return notes;
}

async function buildReport({ root, day, dir, model, log }) {
  const path = childPath(dir, 'checkpoint.json');
  let checkpoint;
  if (existsSync(path)) {
    checkpoint = JSON.parse(await readFile(path, 'utf8'));
    if (checkpoint?.state?.input?.day !== day || checkpoint.state.input.model !== model.id) {
      throw new Error('Checkpoint does not match the report date or model. Restore the original configuration.');
    }
    await log('run.resumed', { next: checkpoint.nextNodeIds });
    // A crash can occur between the last output checkpoint and the report rename.
    if (checkpoint.completedNodeIds.includes('report')) return checkpoint.state.nodes.report;
  }
  const input = checkpoint?.state.input ?? { day, model: model.id, notes: await loadNotes(root, day, log) };
  const result = await runTeam({ model, input, checkpoint, onEvent: recordProgress(path, log) });
  if (result.status !== 'succeeded') {
    const step = result.steps.at(-1)?.nodeId ?? 'startup';
    throw new Error(`Workflow ${result.status} at ${step}. Check the provider and retry ${day}.`);
  }
  return result.output;
}

export async function runReport({ root, day: requestedDay, model = localModel }) {
  if (!isDay(requestedDay)) throw new Error('Expected a calendar date in YYYY-MM-DD format.');
  // Build names from the parsed calendar value, never a raw CLI argument.
  const day = new Date(requestedDay).toISOString().slice(0, 10);
  const runs = childPath(root, 'runs');
  await mkdir(runs, { recursive: true, mode: 0o700 });
  const dir = childPath(runs, day);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const log = journal(dir);
  const report = childPath(dir, 'status.md');
  let skipped = existsSync(report);
  try {
    if (!skipped) {
      // The report itself is the daily success marker. Recheck it under Omega's file lock.
      await writeFileExclusively(report, async () => {
        if (existsSync(report)) {
          skipped = true;
          return readFile(report, 'utf8');
        }
        await log('run.started', { day });
        const body = await buildReport({ root, day, dir, model, log });
        if (typeof body !== 'string' || !body.trim()) throw new Error('Empty report from writer.');
        await log('report.publish.started');
        return `# Project status — ${day}\n\n${body.trim()}\n`;
      });
    }
    await log(skipped ? 'run.skipped' : 'report.publish.finished');
    return { report, skipped };
  } catch (error) {
    await log('run.failed', { code: error.code ?? error.name });
    throw error;
  }
}
