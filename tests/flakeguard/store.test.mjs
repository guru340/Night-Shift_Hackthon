import { expect, test } from 'vitest';
import { message } from '../../packages/persistence/store.ts';
import { settings } from '../../packages/shared/config.ts';
import { fixture } from './fixture.mjs';

test('formats Error messages for the API', () => {
  expect(message(new Error('Invalid settings'))).toBe('Invalid settings');
});
test('handles string exceptions', () => {
  expect(message('No active shift.')).toBe('No active shift.');
});
test('saved settings take precedence over defaults', context => {
  const { store } = fixture(context);
  const value = { ...settings(store), repository: 'demo/other' };
  store.put('control', 'settings', value);
  expect(settings(store).repository).toBe('demo/other');
});
test('replacing saved settings returns the latest repository', context => {
  const { store } = fixture(context);
  for (const repository of ['demo/first', 'demo/second']) {
    store.put('control', 'settings', { ...settings(store), repository });
    expect(settings(store).repository).toBe(repository);
  }
});
