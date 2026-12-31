// The integration tests against a real broker (test/integration/mosquitto.test.ts).
// They run only when MOSQUITTO_URL is set; see scripts/mosquitto.mjs.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/integration/mosquitto.test.ts'],
    testTimeout: 30_000,
  },
});
