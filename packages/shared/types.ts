import type { Event } from '../persistence/store.ts';
import type { Cloud } from '../integrations/cloud.ts';
import type { runMaven, diagnose } from '../agents/java.ts';
export type Batch = Awaited<ReturnType<typeof runMaven>>;
export type Gate = Awaited<ReturnType<Cloud['gate']>>;
export type Settings = {
  repository: string; branch: string; start: string; end: string; timezone: string;
  repetitions: number; attempts: number; maxRepairs: number; dryRun: boolean; notify: boolean;
};
export type Shift = {
  id: string; mode: 'demo'|'manual'|'overnight'; started: string; ended?: string; deadline: string;
  settings: Settings; status: string; lastPoll?: string; completedCycle?: number; stop?: boolean; current?: string;
  // The persisted cycle is the recovery boundary for one Omega workflow run.
  cycle?: number; currentCycle?: number;
};
export type Attempt = {
  number: number; branch: string; diff?: string; original?: string; repaired?: string; commit?: string;
  after: Batch[]; suite?: Batch; error?: string; localVerified?: boolean; gate?: Gate;
  pr?: { number: number; url: string; sha: string }; ready?: boolean;
};
export type FindingEvidence = {
  conditions: string[];
  seeds: string[];
  traces: string[];
};
export type Finding = {
  id: string; sha: string; test: string; file: string; before: Batch[]; baseline?: Batch;
  classification: 'flaky'|'failing'|'passing'|'inconclusive'; diagnosis?: ReturnType<typeof diagnose>;
  // Seeds and failure traces are copied from real isolated observations only.
  seeds?: string[]; failureTrace?: string; evidence?: FindingEvidence;
  attempts: Attempt[]; status: string; review?: string; trust?: string;
};
export type Snapshot = {
  run?: Shift; events: Event[]; findings: Finding[]; settings: Settings; nextAction: string;
  metrics: { executions: number; flaky: number; verified: number; prs: number; reviews: number; gate: Gate['status'] };
};
