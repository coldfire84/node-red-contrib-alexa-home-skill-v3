// Builds the add-in: tsc compiles src/ to CommonJS in dist/ (one file per
// module, dist/alexa.js is the entry Node-RED loads), the editor file and
// icons are copied next to it, where Node-RED looks for them, and the
// editor script (src/editor) is compiled for the browser into resources/,
// which Node-RED serves at resources/<package name>/.
//
// Usage: node scripts/build.mjs [--source-maps]
// Source maps are for the tests and coverage only; the published package
// never contains them (package.json "files" and scripts/check-pack.mjs).
import { execFileSync } from 'node:child_process';
import { cp, rm } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const withMaps = process.argv.includes('--source-maps');

const tsc = (project, extra = []) => {
  execFileSync(
    process.execPath,
    [
      path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
      '-p',
      path.join(root, project),
      ...extra,
    ],
    { stdio: 'inherit' },
  );
};

await rm(dist, { recursive: true, force: true });
await rm(path.join(root, 'resources'), { recursive: true, force: true });
tsc('tsconfig.build.json', withMaps ? ['--sourceMap', '--inlineSources'] : []);
tsc('tsconfig.editor.json');
await cp(path.join(root, 'alexa.html'), path.join(dist, 'alexa.html'));
await cp(path.join(root, 'icons'), path.join(dist, 'icons'), {
  recursive: true,
});
