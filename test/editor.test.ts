/**
 * Static checks on the editor (alexa.html and the editor script,
 * src/editor/alexa-editor.ts), which runs in the browser and is not
 * exercised by the runtime tests.
 */
import { describe, expect, it } from 'vitest';

import { editor, script } from './helpers/editor-source.js';

describe('editor', () => {
  it('never logs the account password to the browser console', () => {
    expect(editor).not.toMatch(/console\.\w+\(/);
  });

  it("recognises Node-RED's stored-password placeholder", () => {
    // "__PWRD__" in Node-RED 4.1 and 5 (editor-client updateNodeCredentials).
    expect(script).toContain("const STORED_PASSWORD = '__PWRD__';");
    expect(editor).not.toMatch(/["']__?PWD__?["']/);
  });

  it('sends account settings in a POST body, never in a URL', () => {
    expect(script).toContain("url: 'alexa-smart-home-v3/check-account'");
    expect(script).toMatch(
      /type: 'POST',\s+contentType: 'application\/json',\s+data: JSON\.stringify\(request\)/,
    );
    expect(editor).not.toMatch(/check-account["'`]?\s*\+/);
    expect(editor).not.toMatch(/check-account\/\$\{/);
    expect(editor).not.toMatch(/[?&](?:user|username|pass|password)=/);
  });

  it('no longer posts the account to the runtime when the dialog is saved', () => {
    expect(editor).not.toContain('new-account');
    expect(editor).not.toContain('refresh/');
  });
});
