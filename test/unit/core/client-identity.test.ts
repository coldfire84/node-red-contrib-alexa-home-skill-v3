import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { addInVersion, userAgent } from '../../../src/core/client-identity.js';

describe('addInVersion', () => {
  it.each([
    ['0.5.0', '0.5.0'],
    ['0.5.0-next.1', '0.5.0-next.1'],
    ['0.5.0 (host)', 'unknown'],
    [undefined, 'unknown'],
  ])('reports %j as %s', (version, reported) => {
    expect(addInVersion(version)).toBe(reported);
  });
});

describe('userAgent', () => {
  it('names the add-in, Node-RED and the Node.js major version, and nothing else', () => {
    expect(
      userAgent({ addIn: '0.5.0', nodeRed: '5.0.12', node: '24.11.1' }),
    ).toBe('node-red-contrib-alexa-smart-home/0.5.0 node-red/5.0.12 node/24');
  });

  it('keeps pre-release versions', () => {
    expect(
      userAgent({
        addIn: '0.5.0-next.1',
        nodeRed: '5.0.0-beta.2',
        node: '22.0.0',
      }),
    ).toBe(
      'node-red-contrib-alexa-smart-home/0.5.0-next.1 node-red/5.0.0-beta.2 node/22',
    );
  });

  it.each([
    [undefined, 'unknown'],
    ['', 'unknown'],
    ['5.0.12 (linux; host)', 'unknown'],
    ['5.0.12/x', 'unknown'],
    ['a'.repeat(33), 'unknown'],
    [412, 'unknown'],
  ])('sends %j from Node-RED as %s', (nodeRed, sent) => {
    expect(userAgent({ addIn: '0.5.0', nodeRed, node: '24.1.0' })).toBe(
      `node-red-contrib-alexa-smart-home/0.5.0 node-red/${sent} node/24`,
    );
  });

  it('sends an unreadable Node.js version as unknown', () => {
    expect(userAgent({ addIn: '0.5.0', nodeRed: '5.0.12', node: 24 })).toBe(
      'node-red-contrib-alexa-smart-home/0.5.0 node-red/5.0.12 node/unknown',
    );
  });

  it('is always three product tokens of safe characters', async () => {
    await fc.assert(
      fc.property(
        fc.anything(),
        fc.anything(),
        fc.anything(),
        (addIn, nodeRed, node) => {
          expect(userAgent({ addIn, nodeRed, node })).toMatch(
            /^node-red-contrib-alexa-smart-home\/[\d.A-Z-]{1,32} node-red\/[\d.A-Z-]{1,32} node\/[\d.A-Z-]{1,32}$/i,
          );
        },
      ),
    );
  });
});
