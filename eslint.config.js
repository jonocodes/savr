import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // New in eslint-plugin-react-hooks 7.1's recommended set. The existing
      // hits are real but need per-component refactors, so they warn until
      // they're cleaned up rather than block this upgrade.
      'react-hooks/set-state-in-effect': 'warn',
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // Lookbehind is a syntax error before Safari 16.4 and can't be
      // compiled away, so one regex stops the app loading on older iPhones.
      // See "Browser support" in the README.
      'no-restricted-syntax': ['error', {
        selector: 'Literal[regex.pattern=/\\(\\?<[=!]/]',
        message: 'Regex lookbehind breaks Safari before 16.4 (see Browser support in the README). Use a capture group instead.',
      }],
    },
  },
  {
    // Every spec runs under the app's Content-Security-Policy (#149): take
    // `test` from the fixtures that fail on violations, and poll with
    // waitForInPage, since the policy refuses waitForFunction's in-page eval.
    files: ['tests/e2e/**/*.ts'],
    ignores: ['tests/e2e/fixtures.ts', 'tests/e2e/extension-save.spec.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{
          name: '@playwright/test',
          importNames: ['test'],
          message: 'Import test from tests/e2e/fixtures.ts (it fails tests on CSP violations).',
        }],
      }],
      'no-restricted-properties': ['error', {
        property: 'waitForFunction',
        message: "Use waitForInPage from tests/e2e/fixtures.ts: Savr's CSP blocks waitForFunction's eval.",
      }],
    },
  },
  {
    // The Cloudflare workers are deployed as-is (no build step) and run on
    // the Workers runtime, so they need the platform globals declared.
    files: ['infra/cors-worker/**/*.{js,mjs}', 'infra/cors-stats/**/*.{js,mjs}'],
    languageOptions: {
      globals: {
        fetch: 'readonly',
        Headers: 'readonly',
        Request: 'readonly',
        Response: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        TextEncoder: 'readonly',
        crypto: 'readonly',
        caches: 'readonly',
        console: 'readonly',
      },
    },
  },
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'lib/**',
      'storybook-static/**',
      'src/routeTree.gen.ts',
      '.nitro/**',
      '.output/**',
      '.tanstack/**',
      'test-server/**',
      'coverage/**',
      'bookmarklet/**',
      'browser-extension/**',
      'extension2/**',
      'public/**/*.js',
      '*.js',
      '*.cjs',
      'scripts/**',
      'infra/**',
    ],
  }
)
