import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'demo/dist', 'design/dist', 'design/.preview-build', 'src/api/schema.gen.ts', 'playwright-report', 'test-results'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.strictTypeChecked],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // React's escape hatch around escaping; the CSP's Trusted Types would block it anyway.
      'no-restricted-syntax': [
        'error',
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: 'Render text, not HTML.' },
      ],
      // Every API call goes through the generated client in src/api.
      'no-restricted-globals': ['error', { name: 'fetch', message: 'Use the client in src/api.' }],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/api/client.ts', 'src/house/stream.ts'],
    rules: {
      'no-restricted-properties': ['error', { object: 'globalThis', property: 'fetch', message: 'Use the API client or the local house connection.' }],
    },
  },
);
