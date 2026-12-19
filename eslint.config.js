import sonarjs from 'eslint-plugin-sonarjs';

import tseslint from 'typescript-eslint';

export default [
  { ignores: ['**/dist/**'] },
  ...tseslint.configs.recommended.map(config => ({ ...config, files: ['**/*.{ts,tsx}'] })),
  sonarjs.configs.recommended,
];
