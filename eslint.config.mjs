import eslint from '@eslint/js';
import typescriptEslint from '@typescript-eslint/eslint-plugin';
import typescriptParser from '@typescript-eslint/parser';

export default [
  eslint.configs.recommended,
  ...typescriptEslint.configs['flat/strict'],
  {
    files: ['**/*.ts'],
    languageOptions: {
      parser: typescriptParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      curly: ['error', 'all'],
      eqeqeq: ['error', 'always'],
    },
  },
  {
    files: ['extensions/*/src/webview/**/*.ts', 'src/family/webview/**/*.ts'],
    languageOptions: {
      globals: {
        acquireVsCodeApi: 'readonly',
        document: 'readonly',
        window: 'readonly',
      },
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        AbortSignal: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        process: 'readonly',
        WebSocket: 'readonly',
      },
    },
  },
  {
    // The contrast audit's host runs inside VS Code as CommonJS, and its probe and driver run in a
    // webview, so each has the globals of the place it runs.
    files: ['scripts/contrast/**/*.cjs'],
    languageOptions: {
      globals: {
        __dirname: 'readonly',
        clearTimeout: 'readonly',
        exports: 'writable',
        process: 'readonly',
        require: 'readonly',
        setTimeout: 'readonly',
      },
      sourceType: 'commonjs',
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['scripts/contrast/probe.mjs', 'scripts/contrast/driver.mjs'],
    languageOptions: {
      globals: {
        CSSStyleRule: 'readonly',
        Event: 'readonly',
        window: 'readonly',
        Node: 'readonly',
        document: 'readonly',
        getComputedStyle: 'readonly',
        scrollY: 'readonly',
        setTimeout: 'readonly',
      },
    },
  },
  {
    ignores: [
      '.test-out/**',
      '.vscode-test/**',
      '.vscode/dev-extensions/**',
      '.vscode/dev-host-extensions/**',
      '.vscode/dev-user-data/**',
      'extensions/*/media/**',
      'extensions/*/out/**',
      'media/main.js',
      'node_modules/**',
      'out/**',
    ],
  },
];
