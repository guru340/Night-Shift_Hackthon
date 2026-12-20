import { expect, test } from 'vitest';
import { settings } from '../../packages/shared/config.ts';
import { currentShift } from '../../packages/workflows/shift.ts';
import { snapshot } from '../../packages/agents/report.ts';
import { fixture } from './fixture.mjs';

test('idle snapshot serializes to an API object', context => {
  const { store } = fixture(context);
  const state = snapshot(store, settings(store), currentShift(store));
  expect(JSON.parse(JSON.stringify(state))).toEqual(expect.any(Object));
});
test('snapshot leaves settings unchanged', context => {
  const { store } = fixture(context);
  const data = settings(store);
  const original = structuredClone(data);
  snapshot(store, data, currentShift(store));
  expect(data).toEqual(original);
});
test('viewing the idle dashboard does not create a run', context => {
  const { store } = fixture(context);
  snapshot(store, settings(store), currentShift(store));
  expect(currentShift(store)).toBeFalsy();
});
