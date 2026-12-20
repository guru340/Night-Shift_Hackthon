import { expect, test } from 'vitest';
import { settingsSchema, settings } from '../../packages/shared/config.ts';
import { fixture } from './fixture.mjs';

test.each(['repo', '/repo', 'owner/', 'a/b/c', 'owner name/repo', 'https://github.com/demo/sample', '', 'a/b c'])(
  'rejects malformed repository %j at the repository field', repository => {
    const result = settingsSchema.safeParse({ repository });
    expect(result.success).toBe(false);
    expect(result.error.issues.some(issue => issue.path[0] === 'repository')).toBe(true);
  }
);
test.each([null, false, 12, 'demo/sample'])('rejects non-object settings %j', input => {
  expect(settingsSchema.safeParse(input).success).toBe(false);
});
test('builds a valid repository from environment values', context => {
  const { store } = fixture(context);
  const data = settings(store);
  expect(data.repository).toBe('demo/sample');
  expect(settingsSchema.safeParse(data).success).toBe(true);
});
test('accepts hyphens, dots and underscores in repository names', context => {
  const { store } = fixture(context);
  const input = { ...settings(store), repository: 'team-one/my_project.v2' };
  expect(settingsSchema.parse(input).repository).toBe(input.repository);
});
