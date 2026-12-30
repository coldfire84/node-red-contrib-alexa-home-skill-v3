/**
 * Builds the package once before the tests run: the Node-RED level suites
 * load the built dist/alexa.js, as Node-RED does, not the source.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

export function setup(): void {
  execFileSync(
    process.execPath,
    [
      path.join(import.meta.dirname, '..', 'scripts', 'build.mjs'),
      '--source-maps',
    ],
    { stdio: 'inherit' },
  );
}
