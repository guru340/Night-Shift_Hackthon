import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['tests/extended/*.test.*', 'tests/flakeguard/**/*.test.mjs'],
    environment: 'node',
    isolate: true, maxWorkers: 2, testTimeout: 30000, hookTimeout: 30000,
    coverage: {
      provider: 'v8',
      include: ['apps/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}', 'packages/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'],
      exclude: ['**/dist/**', '**/build/**', '**/*.d.ts', '**/*.{test,spec}.*', '**/node_modules/**'],
      reportsDirectory: 'coverage/flakeguard',
      reporter: ['text', 'html', 'lcov']
    }
  }
});
