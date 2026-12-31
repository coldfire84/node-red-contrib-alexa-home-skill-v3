// @ts-check
// Mutation testing of the core and protocol code against the unit tests.
// It runs weekly and on demand in CI (.github/workflows/mutation.yml), not
// on every pull request: run it locally with `npm run test:mutation`.

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  vitest: { configFile: 'vitest.unit.config.mts' },
  ignorePatterns: ['dist', 'reports', 'coverage'],
  disableTypeChecks: false,
  mutate: ['src/core/**/*.ts', 'src/protocol/**/*.ts'],
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'progress', 'json'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
  // Never lower these: raise them when the score improves.
  thresholds: { high: 97, low: 95, break: 95 },
};

export default config;
