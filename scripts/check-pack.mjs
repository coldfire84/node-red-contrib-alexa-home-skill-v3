// Checks what npm would publish: only the files the add-in needs, no
// source maps or type declarations, and within the size budget.
//
// Usage: node scripts/check-pack.mjs
// Runs `npm pack --dry-run --json` (which runs the build through prepack).
import { execFileSync } from 'node:child_process';

/** The files the package may contain, as patterns on their paths. */
const ALLOWED = [
  /^package\.json$/u,
  /^README\.md$/u,
  /^LICENSE$/u,
  /^CHANGELOG\.md$/u,
  /^dist\/(?:[\w-]+\/)*[\w-]+\.js$/u,
  /^dist\/alexa\.html$/u,
  /^dist\/icons\/[\w-]+\.png$/u,
  /^dist\/locales\/[\w-]+\/alexa\.json$/u,
  /^resources\/(?:alexa-editor|devices-sidebar)\.js$/u,
];

/** The files the package must contain for Node-RED to load it. */
const REQUIRED = [
  'package.json',
  'dist/alexa.js',
  'dist/alexa.html',
  'resources/alexa-editor.js',
  'resources/devices-sidebar.js',
  'dist/locales/en-US/alexa.json',
];

/** The largest packed (gzip) and unpacked sizes, in bytes. */
const MAX_PACKED_BYTES = 88 * 1024;
const MAX_UNPACKED_BYTES = 352 * 1024;

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const [report] = JSON.parse(
  execFileSync(npm, ['pack', '--dry-run', '--json', '--ignore-scripts=false'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }),
);

const paths = report.files.map((entry) => entry.path).sort();
const problems = [
  ...paths
    .filter((name) => !ALLOWED.some((pattern) => pattern.test(name)))
    .map((name) => `not allowed in the package: ${name}`),
  ...REQUIRED.filter((name) => !paths.includes(name)).map(
    (name) => `missing from the package: ${name}`,
  ),
  ...paths
    .filter((name) => /\.(?:map|d\.ts|ts|mts|cts)$/u.test(name))
    .map((name) => `source, map or declaration file in the package: ${name}`),
];
if (report.size > MAX_PACKED_BYTES) {
  problems.push(
    `packed size ${String(report.size)} bytes is over the budget of ${String(MAX_PACKED_BYTES)}`,
  );
}
if (report.unpackedSize > MAX_UNPACKED_BYTES) {
  problems.push(
    `unpacked size ${String(report.unpackedSize)} bytes is over the budget of ${String(MAX_UNPACKED_BYTES)}`,
  );
}

console.log(
  `${report.filename}: ${String(paths.length)} files, ${String(report.size)} bytes packed, ${String(report.unpackedSize)} unpacked`,
);
for (const name of paths) console.log(`  ${name}`);
if (problems.length > 0) {
  for (const problem of problems) console.error(`check-pack: ${problem}`);
  process.exitCode = 1;
}
