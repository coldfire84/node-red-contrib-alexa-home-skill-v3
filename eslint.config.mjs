// @ts-check
import js from '@eslint/js';
import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import nodePlugin from 'eslint-plugin-n';
import regexp from 'eslint-plugin-regexp';
import sonarjs from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Every rule is an error: there are no warn-level rules.

/** Numbers that never need a name. */
const OBVIOUS_NUMBERS = [-1, 0, 1, 2];

const MAX_COGNITIVE_COMPLEXITY = 15;
const MAX_CYCLOMATIC_COMPLEXITY = 10;
const MAX_NESTING_DEPTH = 3;
const MAX_PARAMS = 4;
const MAX_FUNCTION_LINES = 60;

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'resources/**',
      'coverage/**',
      'reports/**',
      '.stryker-tmp/**',
    ],
  },
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
      reportUnusedInlineConfigs: 'error',
    },
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  sonarjs.configs.recommended,
  regexp.configs.recommended,
  comments.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: {
          allowDefaultProject: ['*.config.mjs', 'scripts/*.mjs'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { n: nodePlugin, unicorn },
    rules: {
      // Disabling a rule must say why.
      '@eslint-community/eslint-comments/require-description': 'error',

      // Size and complexity.
      'sonarjs/cognitive-complexity': ['error', MAX_COGNITIVE_COMPLEXITY],
      complexity: ['error', MAX_CYCLOMATIC_COMPLEXITY],
      'max-depth': ['error', MAX_NESTING_DEPTH],
      'max-params': ['error', MAX_PARAMS],
      'max-lines-per-function': [
        'error',
        { max: MAX_FUNCTION_LINES, skipBlankLines: true, skipComments: true },
      ],

      // Magic numbers: name them.
      '@typescript-eslint/no-magic-numbers': [
        'error',
        {
          ignore: OBVIOUS_NUMBERS,
          ignoreArrayIndexes: true,
          ignoreDefaultValues: true,
          ignoreEnums: true,
          ignoreNumericLiteralTypes: true,
          ignoreReadonlyClassProperties: true,
          ignoreTypeIndexes: true,
          enforceConst: true,
        },
      ],

      // Naming.
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'default',
          format: ['camelCase'],
          leadingUnderscore: 'allow',
        },
        { selector: 'import', format: ['camelCase', 'PascalCase'] },
        {
          selector: 'variable',
          format: ['camelCase', 'UPPER_CASE', 'PascalCase'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'variable',
          types: ['boolean'],
          format: ['PascalCase'],
          prefix: ['is', 'has', 'should', 'can', 'did', 'was'],
        },
        { selector: 'typeLike', format: ['PascalCase'] },
        { selector: 'enumMember', format: ['PascalCase', 'UPPER_CASE'] },
        // Property names often mirror external formats (Alexa, MQTT, HTTP headers).
        { selector: ['objectLiteralProperty', 'typeProperty'], format: null },
        {
          selector: ['objectLiteralMethod'],
          format: null,
          modifiers: ['requiresQuotes'],
        },
      ],
      'id-length': [
        'error',
        { min: 2, exceptions: ['_', 'i', 'j', 'x', 'y'], properties: 'never' },
      ],
      'unicorn/name-replacements': [
        'error',
        {
          checkFilenames: false,
          checkProperties: false,
          extendDefaultReplacements: false,
          replacements: {
            msg: { message: true },
            conf: { config: true },
            res: { response: true, result: true },
            req: { request: true },
            e: { error: true, event: true },
            err: { error: true },
            cb: { callback: true },
          },
        },
      ],

      // Scope.
      'no-var': 'error',
      'prefer-const': 'error',
      'no-shadow': 'off',
      '@typescript-eslint/no-shadow': 'error',
      'block-scoped-var': 'error',
      'no-implicit-globals': 'error',
      'unicorn/no-useless-undefined': 'error',

      // Node.js hygiene.
      'n/no-deprecated-api': 'error',
      'n/prefer-node-protocol': 'error',
    },
  },
  {
    // The runtime code runs on every Node.js version in package.json
    // "engines": no built-in or global newer than the oldest.
    files: ['src/**/*.ts'],
    rules: {
      'n/no-unsupported-features/node-builtins': 'error',
      'n/no-unsupported-features/es-builtins': 'error',
    },
  },
  {
    // The editor script runs in the browser, beside Node-RED's editor
    // (jQuery as $, RED); it is checked against its own tsconfig.
    files: ['src/editor/**/*.ts'],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: {
        projectService: false,
        project: './tsconfig.editor.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      'n/no-unsupported-features/node-builtins': 'off',
      'n/no-unsupported-features/es-builtins': 'off',
      // TypeScript checks the globals the script uses (globals.d.ts).
      'no-undef': 'off',
    },
  },
  {
    // The Devices sidebar's parts are scripts, joined into one function by
    // scripts/build.mjs: a name one part declares is used by another, so
    // only unused locals are errors here. test/devices-sidebar.test.ts
    // checks that every top-level name is used somewhere.
    files: ['src/editor/devices-sidebar/**/*.ts'],
    languageOptions: { sourceType: 'script' },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { vars: 'local' }],
      // The build wraps the joined parts in one function; the test checks
      // the built script is wrapped.
      'no-implicit-globals': 'off',
    },
  },
  {
    // Tests: a describe() callback is a container, not a function to keep
    // short, and literal expected values are the specification.
    files: ['test/**/*.ts'],
    rules: {
      'max-lines-per-function': 'off',
      '@typescript-eslint/no-magic-numbers': 'off',
    },
  },
  {
    // Plain JavaScript (configs, scripts): no type information.
    files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      '@typescript-eslint/no-magic-numbers': 'off',
    },
  },
);
