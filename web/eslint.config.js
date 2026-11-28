import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import react from 'eslint-plugin-react'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'src/api/generated/**',
      'src/mocks/generated/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      'test-results-full/**',
      'e2e-full-report/**',
      'blob-report/**',
      'public/mockServiceWorker.js',
      'node_modules/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  react.configs.flat.recommended,
  react.configs.flat['jsx-runtime'],
  reactHooks.configs.flat.recommended,
  {
    settings: {
      react: { version: '19.3' },
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.nodeBuiltin,
      },
    },
    rules: {
      'react/prop-types': 'off',
      // noStrings forbids literal JSX children. ignoreProps keeps technical attributes
      // (role, type, id) legal; visible copy still has to go through i18n.
      'react/jsx-no-literals': ['error', { noStrings: true, ignoreProps: true }],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.nodeBuiltin } },
  },
  {
    files: ['e2e/**/*.ts', 'e2e-full/**/*.ts'],
    rules: {
      // Playwright fixture callbacks are named `use` and are not React hooks.
      'react-hooks/rules-of-hooks': 'off',
    },
  },
  {
    files: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      // Tests assert on visible product copy, so the strings belong in the test.
      'react/jsx-no-literals': 'off',
    },
  },
  prettier,
)
