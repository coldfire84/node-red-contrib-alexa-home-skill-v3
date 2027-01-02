// Builds the add-in: tsc compiles src/ to CommonJS in dist/ (one file per
// module, dist/alexa.js is the entry Node-RED loads), the editor file,
// icons and locales are copied next to it, where Node-RED looks for them, and the
// editor script (src/editor) is compiled for the browser into resources/,
// which Node-RED serves at resources/<package name>/. The Devices
// sidebar's parts are joined, in order, inside one function, into
// resources/devices-sidebar.js, so none of their names reach the editor's
// globals.
//
// Usage: node scripts/build.mjs [--source-maps]
// Source maps are for the tests and coverage only; the published package
// never contains them (package.json "files" and scripts/check-pack.mjs).
import { execFileSync } from 'node:child_process';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// The parts, in order: constants and types first, as a part may use what
// an earlier one declares while the script loads.
const SIDEBAR_PARTS = JSON.parse(
  await readFile(
    path.join(import.meta.dirname, 'lib', 'sidebar-parts.json'),
    'utf8',
  ),
);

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
await joinSidebar();
await cp(path.join(root, 'alexa.html'), path.join(dist, 'alexa.html'));
await cp(path.join(root, 'icons'), path.join(dist, 'icons'), {
  recursive: true,
});
await cp(path.join(root, 'locales'), path.join(dist, 'locales'), {
  recursive: true,
});

/** Joins the sidebar's compiled parts into one script, in one function. */
async function joinSidebar() {
  const resources = path.join(root, 'resources');
  const partsDir = path.join(resources, 'devices-sidebar');
  const parts = await Promise.all(
    SIDEBAR_PARTS.map((name) =>
      readFile(path.join(partsDir, `${name}.js`), 'utf8'),
    ),
  );
  const body = parts
    .map((part) => part.replace(/^"use strict";\n/u, '').trim())
    .filter((part) => part.length > 0)
    .join('\n');
  await writeFile(
    path.join(resources, 'devices-sidebar.js'),
    `(() => {\n"use strict";\n${body}\n})();\n`,
  );
  await rm(partsDir, { recursive: true, force: true });
}
