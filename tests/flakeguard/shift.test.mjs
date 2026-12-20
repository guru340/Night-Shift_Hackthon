import { expect, test } from 'vitest';
import { currentShift } from '../../packages/workflows/shift.ts';
import { settings } from '../../packages/shared/config.ts';
import { fixture } from './fixture.mjs';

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
