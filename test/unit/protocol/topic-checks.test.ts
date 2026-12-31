/** The checks that keep every topic the add-in builds to its own levels. */
import { describe, expect, it } from 'vitest';

import {
  availabilityMessages,
  deviceTopic,
  isInstallId,
  parseInboundTopic,
} from '../../../src/protocol/topics.js';

const INSTALL = '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908';
const LEVEL_RULE =
  'must be non-empty, without "/", "#", "+" or control characters';

describe('isInstallId', () => {
  it('accepts a lower-case UUID', () => {
    expect(isInstallId(INSTALL)).toBe(true);
  });

  it.each([
    ['upper case', INSTALL.toUpperCase()],
    ['a prefix', `x${INSTALL}`],
    ['a suffix', `${INSTALL}x`],
    ['a list holding one', [INSTALL]],
    ['a number', 1],
  ])('refuses %s', (_label, value) => {
    expect(isInstallId(value)).toBe(false);
  });
});

describe('deviceTopic', () => {
  it('names the field that cannot be a topic level', () => {
    expect(() => deviceTopic('response', 'a/b', '42')).toThrow(
      new TypeError(
        `Cannot build a response topic: the username ${LEVEL_RULE}; got "a/b".`,
      ),
    );
    expect(() => deviceTopic('state', 'alice', '#')).toThrow(
      new TypeError(
        `Cannot build a state topic: the endpoint ID ${LEVEL_RULE}; got "#".`,
      ),
    );
  });
});

describe('availabilityMessages', () => {
  it('builds the topic of this install', () => {
    expect(availabilityMessages('alice', INSTALL, '0.5.0')?.offline).toEqual({
      topic: `availability/alice/${INSTALL}`,
      payload: '',
      retain: true,
      qos: 0,
    });
  });

  it('leaves the run ID out when there is none', () => {
    const online = availabilityMessages('alice', INSTALL, '0.5.0')?.online([]);
    expect(JSON.parse(online?.payload ?? '')).toEqual({
      status: 'online',
      schema: 1,
      type: 'node-red',
      version: '0.5.0',
      devices: [],
    });
  });

  it.each([
    ['no username', undefined, INSTALL],
    ['an empty username', '', INSTALL],
    ['a username with a wildcard', 'al+ce', INSTALL],
    ['an install ID that is not a UUID', 'alice', 'install-1'],
  ])('is undefined for %s', (_label, username, installId) => {
    expect(availabilityMessages(username, installId, '0.5.0')).toBeUndefined();
  });
});

describe('parseInboundTopic', () => {
  it('reads a command for the account', () => {
    expect(parseInboundTopic('command/alice/42', 'alice')).toEqual({
      kind: 'command',
      endpointId: '42',
    });
  });

  it.each([
    ['no endpoint level', 'command/alice'],
    ['an empty endpoint level', 'command/alice/'],
    ['an extra level', 'command/alice/42/x'],
    ['another account', 'command/bob/42'],
    ['another kind', 'state/alice/42'],
  ])('reads nothing from a topic with %s', (_label, topic) => {
    expect(parseInboundTopic(topic, 'alice')).toBeUndefined();
  });

  it('reads nothing for an account without a username', () => {
    expect(parseInboundTopic('command//42', undefined)).toBeUndefined();
    expect(parseInboundTopic('command//42', '')).toBeUndefined();
  });
});
