// Checks the licences of the production dependencies (everything npm
// installs with the add-in) against an allow-list of permissive licences.
//
// Usage: node scripts/check-licenses.mjs
// Reads package-lock.json: no network.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

/** SPDX identifiers the add-in can ship with (it is Apache-2.0). */
const ALLOWED = new Set([
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MIT',
  '0BSD',
  'BlueOak-1.0.0',
  'Python-2.0',
  'CC0-1.0',
]);

const lock = JSON.parse(
  readFileSync(path.join(root, 'package-lock.json'), 'utf8'),
);

/** Every SPDX identifier in an expression must be allowed ("A OR B" needs one). */
function isAllowed(expression) {
  const text = String(expression).replaceAll(/[()]/gu, '');
  if (text.includes(' OR '))
    return text.split(' OR ').some((part) => isAllowed(part));
  return text.split(' AND ').every((part) => ALLOWED.has(part.trim()));
}

const problems = [];
let count = 0;
for (const [location, entry] of Object.entries(lock.packages)) {
  if (location === '' || entry.dev === true || entry.devOptional === true)
    continue;
  count += 1;
  const name = location.replace(/^.*node_modules\//u, '');
  const license = entry.license;
  if (license === undefined || !isAllowed(license)) {
    problems.push(
      `${name}@${String(entry.version)}: ${String(license ?? 'no licence field')}`,
    );
  }
}

console.log(`check-licenses: ${String(count)} production packages checked`);
if (problems.length > 0) {
  for (const problem of problems)
    console.error(`check-licenses: not allowed: ${problem}`);
  process.exitCode = 1;
}
