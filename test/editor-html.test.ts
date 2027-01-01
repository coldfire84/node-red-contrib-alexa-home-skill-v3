/**
 * The editor file (alexa.html): markup the editor relies on, and help text
 * that must match the code and the shared timing budget.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { ACK_TIMEOUT_MS } from '../src/protocol/constants.js';
import { describe, expect, it } from 'vitest';

import { packageDir } from './harness.js';
import { editor, html, script } from './helpers/editor-source.js';

/** The contents of each <script data-…-name="type"> block. */
function block(kind: 'template' | 'help', type: string): string {
  const start = html.indexOf(`data-${kind}-name="${type}"`);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf('</script>', start));
}

const count = (text: string, pattern: RegExp): number =>
  [...text.matchAll(pattern)].length;

describe('editor templates', () => {
  it.each(['alexa-smart-home-v3', 'alexa-smart-home-v3-state'])(
    '%s: balanced divs, a labelled, focusable refresh button and a status line',
    (type) => {
      const template = block('template', type);
      expect(count(template, /<div\b/g)).toBe(count(template, /<\/div>/g));
      expect(template).toMatch(
        /<button type="button" id="node-input-device-refresh"[^>]* aria-label="Refresh device list"/,
      );
      expect(template).not.toMatch(/<a id="node-input-device-refresh"/);
      expect(template).toMatch(
        /<span id="node-input-device-status" role="status" aria-live="polite"/,
      );
      expect(template).toMatch(
        /<button type="button" id="node-input-device-retry"[^>]*>Retry<\/button>/,
      );
    },
  );

  it('the account dialog has a Check account button and a status line', () => {
    const template = block('template', 'alexa-smart-home-v3-conf');
    expect(count(template, /<div\b/g)).toBe(count(template, /<\/div>/g));
    expect(template).toMatch(
      /<button type="button" id="node-config-check-account"[^>]*>.*Check account<\/button>/,
    );
    expect(template).toMatch(
      /<span id="node-config-check-result" role="status" aria-live="polite"/,
    );
    // No empty gap under the button: the result's row shows once it is used.
    expect(template).toMatch(
      /<div class="form-row" id="node-config-check-result-row" style="display: none;">\s*<label[^>]*>&nbsp;<\/label>\s*<span id="node-config-check-result"/,
    );
    expect(script).toContain("$('#node-config-check-result-row').show();");
    expect(template).toMatch(
      /Your username and password for <a href="https:\/\/red\.cb-net\.co\.uk" target="_blank">red\.cb-net\.co\.uk<\/a>\.\s*<b>Check account<\/b> tests them before you deploy\./,
    );
  });

  it.each([
    'Choose an account first.',
    'Loading devices…',
    ' devices',
    'No devices yet.',
  ])('the device picker can say %j', (text) => {
    expect(script).toContain(text);
  });

  it('the state node has a Device from message box that hides the device picker', () => {
    const template = block('template', 'alexa-smart-home-v3-state');
    expect(template).toMatch(
      /<input type="checkbox" id="node-input-deviceFromMessage"[^>]*>\s*<label for="node-input-deviceFromMessage"[^>]*> Device from message<\/label>/,
    );
    expect(template).toMatch(
      /<div id="node-input-device-rows">[\s\S]*id="node-input-device"[\s\S]*id="node-input-device-retry"/,
    );
    // Flows saved by 0.5.0 and earlier have no value: the configured device.
    expect(html).toContain('deviceFromMessage: { value: false }');
    expect(block('help', 'alexa-smart-home-v3-state')).toMatch(
      /<dt class="optional">Device from message<\/dt>/,
    );
    expect(block('help', 'alexa-smart-home-v3-state')).toMatch(
      /<dt class="optional">endpointId <span class="property-type">string<\/span><\/dt>/,
    );
  });

  it('closes the Auto Acknowledge label', () => {
    expect(block('template', 'alexa-smart-home-v3')).toMatch(
      /<label for="node-input-acknowledge"[^>]*> Auto Acknowledge<\/label>/,
    );
  });

  it('shares one device picker between the command and state nodes', () => {
    expect(count(html, /alexaSmartHomeV3\.prepareDevicePicker\(this\)/g)).toBe(
      2,
    );
    expect(count(html, /alexaSmartHomeV3\.saveDeviceName\(this\)/g)).toBe(2);
    expect(count(script, /alexa-smart-home-v3\/devices\//g)).toBe(1);
  });

  it('shows text from the service as text, never as markup', () => {
    expect(script).toContain("element.append($('<span/>').text(message));");
    expect(editor).not.toMatch(/\.html\((?!\))/);
    expect(editor).not.toMatch(/\bhtml:/);
    expect(editor).not.toMatch(/innerHTML|insertAdjacentHTML/);
  });

  it('lists devices by name in natural order', () => {
    // On a copy (filter makes one), so the answer is left as it came.
    expect(script).toMatch(/\.filter\([\s\S]*?\)\s*\.sort\(byName\)/);
    expect(script).toMatch(
      /localeCompare\([\s\S]*numeric: true,[\s\S]*sensitivity: 'base'/,
    );
  });

  it('keeps endpoint IDs as strings and does not wait a fixed time', () => {
    expect(editor).not.toContain('parseInt');
    expect(editor).not.toContain('setTimeout');
  });

  it('has no Context Store or state filter field, and keeps both saved values', () => {
    const template = block('template', 'alexa-smart-home-v3-conf');
    expect(template).not.toContain('node-config-input-statefilter');
    expect(template).not.toContain('node-config-input-contextName');
    expect(html).not.toContain('prepareContextStores');
    // Flows saved by 0.4 hold both; keeping the defaults means they load
    // without the account being marked as changed.
    expect(html).toContain('contextName: { value: "memory" }');
    expect(html).toContain('statefilter: { value: true }');
  });

  it('has editor scripts that parse', () => {
    const scripts = [
      ...html.matchAll(/<script type="text\/javascript">([\s\S]*?)<\/script>/g),
    ].map(([, code]) => code ?? '');
    expect(scripts.length).toBeGreaterThan(3);
    for (const code of scripts) {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval, sonarjs/code-eval -- parses the editor's own scripts without running them
      expect(() => new Function(code)).not.toThrow();
    }
  });

  it('loads the editor script once, from the package resources Node-RED serves', () => {
    expect(
      count(
        html,
        /<script src="resources\/node-red-contrib-alexa-smart-home\/alexa-editor\.js"><\/script>/g,
      ),
    ).toBe(1);
    const built = readFileSync(
      path.join(packageDir, 'resources', 'alexa-editor.js'),
      'utf8',
    );
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, sonarjs/code-eval -- parses the built editor script without running it
    expect(() => new Function(built)).not.toThrow();
    expect(built).toContain('window.alexaSmartHomeV3 = {');
  });

  it('loads the Devices sidebar once, after the editor script', () => {
    const tag =
      /<script src="resources\/node-red-contrib-alexa-smart-home\/devices-sidebar\.js"><\/script>/g;
    expect(count(html, tag)).toBe(1);
    expect(html.indexOf('devices-sidebar.js')).toBeGreaterThan(
      html.indexOf('alexa-editor.js'),
    );
    expect(html).toContain('window.alexaSmartHomeV3Devices.add()');
    expect(html).toContain('window.alexaSmartHomeV3Devices.remove()');
  });

  it('uses Font Awesome 4 icons only', () => {
    expect(html).not.toContain('icon-tag');
  });
});

describe('help text', () => {
  const seconds = ACK_TIMEOUT_MS / 1000;
  const within = `within ${String(seconds)} second`;

  it('gives the acknowledgement window from the shared timing budget', () => {
    expect(block('help', 'alexa-smart-home-v3-resp')).toContain(within);
    expect(block('help', 'alexa-smart-home-v3')).toContain(within);
  });

  it('uses the palette names of the nodes', () => {
    expect(html).not.toContain('Alexa Home Response');
    expect(block('help', 'alexa-smart-home-v3')).toContain(
      'Alexa Smart Home v3 Response',
    );
  });

  it.each([
    'command',
    'payload',
    'temperatureScale',
    'extraInfo',
    'params',
    'assistant',
    'name',
    'topic',
    'acknowledge',
    '_messageId',
    '_endpointId',
    '_confId',
  ])('documents the command node output msg.%s', (field) => {
    expect(block('help', 'alexa-smart-home-v3')).toMatch(
      new RegExp(`<dt[^>]*>[^<]*\\b${field}\\b`),
    );
  });

  it('says the known state is kept across deploys and picked up again after a start', () => {
    const help = block('help', 'alexa-smart-home-v3-state');
    expect(help).toContain('so a deploy does not lose it');
    expect(help).toContain('the last state the service holds for each device');
  });

  it('lists humidity among the state properties', () => {
    expect(block('help', 'alexa-smart-home-v3-state')).toMatch(
      /^humidity +number 0-100 \(relative humidity, %\)$/m,
    );
  });

  it('says flow-built state updates need only msg.payload.state', () => {
    const help = block('help', 'alexa-smart-home-v3-state');
    expect(help).toContain('Set <code>msg.payload.state</code>');
    expect(help).not.toContain('Failure to include msg.acknowledge');
  });
});

describe('the add-in version line', () => {
  const VERSION_LINE =
    /<span id="([\w-]+)" style="display: none; color: var\(--red-ui-secondary-text-color, #999\); font-size: 0\.85em;"><\/span>\s*<\/div>\s*$/;

  it.each([
    ['alexa-smart-home-v3-conf', 'alexa-smart-home-v3-conf-version'],
    ['alexa-smart-home-v3', 'alexa-smart-home-v3-version'],
    ['alexa-smart-home-v3-state', 'alexa-smart-home-v3-version'],
    ['alexa-smart-home-v3-resp', 'alexa-smart-home-v3-version'],
  ])(
    '%s: a hidden, muted line at the bottom of the dialog, filled when it opens',
    (type, id) => {
      expect(VERSION_LINE.exec(block('template', type))?.[1]).toBe(id);
      const registration = html.slice(
        html.indexOf(`RED.nodes.registerType("${type}"`),
        html.indexOf(
          '</script>',
          html.indexOf(`RED.nodes.registerType("${type}"`),
        ),
      );
      const prepare = registration.slice(registration.indexOf('oneditprepare'));
      expect(prepare).toContain(
        `window.alexaSmartHomeV3.showVersion(this.type, "${id}");`,
      );
    },
  );
});
