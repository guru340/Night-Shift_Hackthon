import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { Store } from '../../packages/persistence/store.ts';

export function fixture({ onTestFinished }) {
  const root = mkdtempSync(join(tmpdir(), 'fg-contract-'));
  let store;
  onTestFinished(() => {
    try {
      if (typeof store?.close === 'function') store.close();
      else store?.db?.close?.();
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  for (const [key, value] of Object.entries({
    GITHUB_OWNER: 'demo', GITHUB_REPO: 'sample', GITHUB_TOKEN: '',
    SONAR_TOKEN: '', GITHUB_ALLOWLIST: 'demo/sample', TIMEZONE: 'Asia/Kolkata',
    SHIFT_START: '23:00', SHIFT_END: '07:00'
  })) vi.stubEnv(key, value);
  store = new Store(root);
  return { root, store };
}
