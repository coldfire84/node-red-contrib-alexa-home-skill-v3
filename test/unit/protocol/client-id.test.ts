import { describe, expect, it } from 'vitest';

import { nodeRedClientId } from '../../../src/protocol/client-id.js';

const INSTALL = '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908';

describe('nodeRedClientId', () => {
  it('is the username, the marker and the install ID', () => {
    expect(nodeRedClientId('alice', INSTALL)).toBe(`alice-nrash-${INSTALL}`);
  });

  it.each([undefined, ''])('has no username part for %j', (username) => {
    expect(nodeRedClientId(username, INSTALL)).toBe(`nrash-${INSTALL}`);
  });

  it.each(['', INSTALL.toUpperCase(), `${INSTALL}0`, 'not-a-uuid'])(
    'refuses the install ID %j',
    (installId) => {
      expect(() => nodeRedClientId('alice', installId)).toThrow(
        new TypeError(
          `Cannot build a client ID: the install ID must be a lower-case UUID; got ${JSON.stringify(installId)}.`,
        ),
      );
    },
  );
});
