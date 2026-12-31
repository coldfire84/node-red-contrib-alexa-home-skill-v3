import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['test/integration/mosquitto.test.ts', '**/node_modules/**'],
    // The Node-RED level tests load the built add-in (dist/alexa.js); the
    // global setup builds it first, with source maps for coverage.
    globalSetup: ['test/global-setup.ts'],
    // The state node's debounce needs real timers (about 1.3 s per case).
    testTimeout: 10_000,
    coverage: {
      provider: 'v8',
      // The nodes are tested in Node-RED, which runs the built files in
      // dist/; their source maps attribute that coverage to src/nodes. The
      // other layers are covered by their unit tests, which run the source.
      // The editor script runs in the browser, not here.
      include: ['src/**/*.ts', 'dist/alexa.js', 'dist/nodes/**/*.js'],
      exclude: ['src/editor/**'],
      reporter: ['text-summary', 'text'],
      thresholds: { statements: 99, branches: 96, functions: 99, lines: 99 },
    },
  },
});
