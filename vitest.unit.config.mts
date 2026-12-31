import { defineConfig } from 'vitest/config';

/**
 * The unit tests alone: no build of dist and no Node-RED. Mutation testing
 * of src/core and src/protocol runs against these (stryker.config.mjs).
 */
export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
  },
});
