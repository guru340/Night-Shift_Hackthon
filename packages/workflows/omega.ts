import { AgentWorkflowRunner, OmegaRuntime, ToolRegistry, defineWorkflow, inputStep, outputStep, toolStep, type AgentWorkflowCheckpoint } from '@future-agi/omega-core';
import { defineHarness, tool } from '@future-agi/omega-sdk';
import { FileMemoryStore } from '@future-agi/omega-memory';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { message, type Store } from '../persistence/store.ts';

export const team = {
  discover: 'Scout', reproduce: 'Scout', investigate: 'Investigation', repair: 'Repair',
  verify: 'Verification', publish: 'Pull Request', report: 'Morning Report',
} as const;
export type Stage = keyof typeof team;
export type Work = { stage: Stage; execute: () => Promise<string> };
export type Harness = Awaited<ReturnType<ReturnType<typeof defineHarness>['start']>>;
export function openHarness(store: Store) {
  const owned = new Set<string>();
  return defineHarness({ name: 'flakeguard', rootDir: join(store.home, 'omega'), sandbox: {
    kind: 'coordination-only',
    async createWorkspace() {
      const rootDir = await mkdtemp(join(store.home, 'coord-'));
      owned.add(rootDir);
      return { id: randomUUID(), providerId: 'coordination-only', rootDir, createdAt: new Date().toISOString() };
    },
    async exec() { throw new Error('Agent shell access denied'); },
    async collectArtifacts() { throw new Error('Agent file access denied'); },
    async destroyWorkspace({ rootDir }) {
      if (owned.delete(rootDir)) await rm(rootDir, { recursive: true });
    },
  } }).start();
}

// Handoffs use durable receipt references rather than copying source and traces into every checkpoint.
export async function workflow(store: Store, harness: Harness, run: string, job: string, work: Work[]) {
  const checkpoint = store.get<AgentWorkflowCheckpoint>('checkpoints', job);
  if (checkpoint?.completedNodeIds.includes('finish')) return;
  const tools = new ToolRegistry();
  const steps = work.map(({ stage, execute }, index) => {
    const role = team[stage];
    const name = `fg_${stage}`;
    tools.register(tool({ name, description: `Perform ${stage} for the current job`, inputSchema: { previous: 'string' },
      async execute({ previous }) {
        const started = Date.now();
        store.event(run, job, role, stage, 'running');
        const agent = harness.defineAgentProcess({ name: role.toLowerCase().replaceAll(' ', '-'), duty: stage,
          async main(ctx) {
            const receipt = await store.once(`steps:${job}`, stage, execute);
            ctx.memory.append({ data: { job, stage, previous, receipt } });
            return receipt;
          } });
        const result = await agent.start();
        if (result.error || result.value === undefined || result.record.status !== 'stopped') {
          const error = result.error ?? new Error(`${role} process stopped without evidence`);
          store.event(run, job, role, stage, 'failed', { error: message(error), duration: Date.now() - started });
          throw error;
        }
        store.event(run, job, role, stage, 'completed', { duration: Date.now() - started });
        return result.value;
      },
    }));
    const previous = index ? `{{nodes.${work[index - 1].stage}.content}}` : '{{input.job}}';
    return toolStep(stage, name, { arguments: { previous } });
  });
  const graph = defineWorkflow({ id: 'flakeguard', name: 'FlakeGuard AI', steps: [
    inputStep(), ...steps, outputStep('finish', { inputFrom: `nodes.${work.at(-1)?.stage}.content` }),
  ] }).workflow;
  const runtime = new OmegaRuntime({ tools, memory: new FileMemoryStore(join(store.home, 'memory.json')) });
  const runner = new AgentWorkflowRunner({ runtime, onEvent(event) {
    if (event.kind !== 'workflow.checkpointed' || !event.checkpoint) return;
    const cp = event.checkpoint;
    store.put('checkpoints', job, cp);
    const stage = cp.completedNodeIds.at(-1) as Stage;
    if (Object.hasOwn(team, stage)) store.event(run, job, team[stage], stage, 'checkpoint', { checkpoint: cp.id });
  } });
  if (checkpoint) store.event(run, job, 'Worker', 'resume', 'recovered', { checkpoint: checkpoint.id,
    duration: Date.now() - Date.parse(checkpoint.createdAt) });
  const input = { input: { job } };
  const result = checkpoint ? await runner.resume(graph, input, { checkpoint }) : await runner.run(graph, input);
  if (result.status !== 'succeeded') throw new Error(`Omega ${result.status}: ${message(JSON.stringify(result.output))}`);
}
