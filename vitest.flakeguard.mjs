import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/flakeguard/**/*.test.mjs'],
    environment: 'node',
    isolate: true,
    coverage: {
      provider: 'v8',
      include: ['apps/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}', 'packages/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'],
      exclude: ['**/*.d.ts', '**/*.{test,spec}.*', '**/node_modules/**'],
      reportsDirectory: 'coverage/flakeguard',
      reporter: ['text', 'html', 'lcov']
    }
  }
});
