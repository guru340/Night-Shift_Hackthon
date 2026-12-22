import { expect, test, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { currentShift, resumeShift, runShift, startShift } from '../../packages/workflows/shift.ts';
import { limits, settings } from '../../packages/shared/config.ts';
import { fixture } from './fixture.mjs';

const omegaCalls = vi.hoisted(() => ({ workflow: vi.fn() }));
vi.mock('../../packages/workflows/omega.ts', async original => ({
  ...await original(),
  openHarness: vi.fn(async () => ({ stop: vi.fn(async () => undefined) })),
  workflow: vi.fn(async (...args) => omegaCalls.workflow(...args)),
}));

test('fresh store has no active shift', context => {
  const { store } = fixture(context);
  expect(currentShift(store)).toBeFalsy();
});
test('reading current shift is idempotent', context => {
  const { store } = fixture(context);
  const first = currentShift(store);
  expect(currentShift(store)).toEqual(first);
});
test('saving settings does not implicitly start a shift', context => {
  const { store } = fixture(context);
  store.put('control', 'settings', settings(store));
  expect(currentShift(store)).toBeFalsy();
});

test('manual shifts persist one cycle and never schedule a second cycle', async context => {
  const { root, store } = fixture(context);
  mkdirSync(join(root, 'sample-java-app', 'src'), { recursive: true });
  writeFileSync(join(root, 'sample-java-app', 'pom.xml'), '<project/>');
  store.put('control', 'settings', { ...settings(store), repository: 'local/sample' });
  omegaCalls.workflow.mockClear();
  const run = startShift(store, 'manual', false);

  await runShift(store, run);
  expect(store.get('shifts', run.id)).toMatchObject({ status: 'completed', cycle: 1, currentCycle: 1 });
  expect(omegaCalls.workflow).toHaveBeenCalledOnce();

  await runShift(store, run);
  expect(omegaCalls.workflow).toHaveBeenCalledOnce();
});

test('resume preserves the interrupted cycle checkpoint', context => {
  const { store } = fixture(context);
  const run = startShift(store, 'overnight', false);
  store.put('shifts', run.id, { ...run, status: 'failed', cycle: 4, currentCycle: 4 });

  const resumed = resumeShift(store, false);
  expect(resumed).toMatchObject({ status: 'running', cycle: 4, currentCycle: 4 });
  expect(store.get('shifts', run.id)).toMatchObject({ status: 'running', cycle: 4, currentCycle: 4 });
});

test('overnight polling records the receipt and stop branch without real waiting', async context => {
  const { root, store } = fixture(context);
  mkdirSync(join(root, 'sample-java-app', 'src'), { recursive: true });
  writeFileSync(join(root, 'sample-java-app', 'pom.xml'), '<project/>');
  store.put('control', 'settings', { ...settings(store), repository: 'local/sample' });
  const run = startShift(store, 'overnight', false);
  vi.useFakeTimers();
  try {
    const worker = runShift(store, run);
    for (let attempt = 0; attempt < 10 && !store.get('shifts', run.id)?.lastPoll; attempt++) await Promise.resolve();
    expect(store.get('shifts', run.id)).toMatchObject({ status: 'running', cycle: 1, currentCycle: 1 });
    vi.advanceTimersByTime(limits.poll);
    for (let attempt = 0; attempt < 10 && store.get('shifts', run.id)?.cycle !== 2; attempt++) await Promise.resolve();
    expect(store.get('shifts', run.id)).toMatchObject({ status: 'running', cycle: 2, currentCycle: 2 });
    expect(omegaCalls.workflow).toHaveBeenCalledTimes(2);
    store.put('stop', run.id, true);
    vi.advanceTimersByTime(limits.poll);
    await worker;
    expect(store.get('shifts', run.id).status).toBe('stopped');
  } finally {
    vi.useRealTimers();
  }
});
