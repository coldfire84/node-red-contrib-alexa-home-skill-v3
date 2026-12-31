/**
 * Static checks on the editor (alexa.html and the editor script,
 * src/editor/alexa-editor.ts), which runs in the browser and is not
 * exercised by the runtime tests.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { packageDir } from './harness.js';
import { editor, script } from './helpers/editor-source.js';

/** The built editor script, as Node-RED serves it. */
const built = readFileSync(
  path.join(packageDir, 'resources', 'alexa-editor.js'),
  'utf8',
);

/**
 * Runs the built editor script against a fake RED and jQuery, and calls
 * showVersion; answers with what the version element was given.
 */
interface VersionLine {
  text?: string;
  title?: string;
  shown: boolean;
}

function showVersion(registry: unknown): VersionLine {
  const element: VersionLine = { shown: false };
  const selected: string[] = [];
  const jQuery = (selector: string) => {
    selected.push(selector);
    const wrapped = {
      text(value: string) {
        element.text = value;
        return wrapped;
      },
      attr(name: string, value: string) {
        if (name === 'title') element.title = value;
        return wrapped;
      },
      show() {
        element.shown = true;
        return wrapped;
      },
    };
    return wrapped;
  };
  const window = {} as {
    alexaSmartHomeV3?: { showVersion(type: string, id: string): void };
  };
  // The package's own built editor script, in a context of fakes.
  // eslint-disable-next-line sonarjs/code-eval -- runs our own build output, not input
  runInNewContext(built, { window, $: jQuery, RED: { nodes: { registry } } });
  window.alexaSmartHomeV3?.showVersion('alexa-smart-home-v3', 'the-line');
  if (element.shown) expect(selected).toEqual(['#the-line']);
  return element;
}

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

  it("shows the add-in's version from Node-RED's node registry, with the package on hover", () => {
    const registry = {
      getNodeSetForType: (type: string) =>
        type === 'alexa-smart-home-v3'
          ? { module: 'node-red-contrib-alexa-smart-home', version: '0.5.0' }
          : undefined,
    };
    expect(showVersion(registry)).toEqual({
      text: 'Add-in version 0.5.0',
      title: 'node-red-contrib-alexa-smart-home 0.5.0',
      shown: true,
    });
  });

  it('shows the version without a hover text when the package name is missing', () => {
    expect(
      showVersion({ getNodeSetForType: () => ({ version: '0.5.0' }) }),
    ).toEqual({ text: 'Add-in version 0.5.0', shown: true });
  });

  it.each([
    ['no registry', undefined],
    ['no getNodeSetForType', {}],
    ['no node set', { getNodeSetForType: () => undefined }],
    ['no version', { getNodeSetForType: () => ({}) }],
    ['an empty version', { getNodeSetForType: () => ({ version: '' }) }],
    [
      'a version that is not text',
      { getNodeSetForType: () => ({ version: 5 }) },
    ],
  ])('shows nothing when the editor has %s', (_name, registry) => {
    expect(showVersion(registry)).toEqual({ shown: false });
  });
});
