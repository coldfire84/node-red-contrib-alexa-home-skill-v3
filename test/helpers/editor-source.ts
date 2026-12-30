/** The editor's sources, read as text for the static checks. */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { packageDir } from '../harness.js';

/** The editor definition Node-RED loads. */
export const html = readFileSync(path.join(packageDir, 'alexa.html'), 'utf8');

/** The editor script, as written (built to resources/alexa-editor.js). */
export const script = readFileSync(
  path.join(packageDir, 'src', 'editor', 'alexa-editor.ts'),
  'utf8',
);

/** Both, for checks that apply to everything the browser runs. */
export const editor = `${html}\n${script}`;
