'use strict';

// Flat-config ESLint setup. Covers the backend (server.js, services/, lib/,
// routes/, scripts/, tests/unit/) and the React Router frontend (app/**/*.ts,
// *.tsx). tests/e2e/ is exercised by Playwright. Conservative ruleset:
// `eslint:recommended` (real bugs like no-undef and no-unreachable), the
// typescript-eslint recommended rules for TypeScript and the React rules of
// hooks, plus a handful of project tweaks. Style-only checks stay warnings.

const js = require('@eslint/js');
const globals = require('globals');
const tseslint = require('typescript-eslint');
const reactHooks = require('eslint-plugin-react-hooks');

const TS_FILES = ['**/*.ts', '**/*.tsx'];

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'build/**',
      '.react-router/**',
      'public/**',         // browser code, different globals
      'tests/e2e/**',      // covered by Playwright
      'Docs/**',           // archived diagrams + visualization mjs
      'output/**',
      'data/**',
      '.runtime/**',
      '.tmp/**',
      '.playwright-mcp/**',
      'codex_prompt/**',
      'database/**',       // raw SQL only
      'prompts/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      // Catch real bugs; downgrade noisy stylistic checks to warnings so they
      // surface in `npm run lint` without failing CI on day one.
      'no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrors: 'none',
      }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-constant-condition': ['warn', { checkLoops: false }],
      'no-inner-declarations': 'off',
      'no-prototype-builtins': 'off',
      'no-control-regex': 'off',
      'no-useless-escape': 'warn',
      'no-async-promise-executor': 'warn',
      // ESLint 10 added these to `recommended`. Keep the established v9
      // baseline here; adopt them later in a dedicated code-quality change.
      'no-useless-assignment': 'off',
      'preserve-caught-error': 'off',
    },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
  },
  // TypeScript: typescript-eslint's recommended set, applied to .ts/.tsx only
  // so the CommonJS backend keeps the plain JavaScript parser.
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: TS_FILES })),
  {
    files: TS_FILES,
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrors: 'none',
      }],
    },
  },
  {
    // Node:test files use top-level test / describe via the imported `test`
    // namespace — nothing browser-specific.
    files: ['tests/unit/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
];
