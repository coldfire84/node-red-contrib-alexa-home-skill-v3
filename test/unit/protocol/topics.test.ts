import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AVAILABILITY_MAX_DEVICES,
  AVAILABILITY_MAX_PAYLOAD_BYTES,
} from '../../../src/protocol/constants.js';
import {
  commandSubscriptions,
  deviceTopic,
  parseInboundTopic,
  availabilityListProblem,
  availabilityPayload,
} from '../../../src/protocol/topics.js';
import {
  parseMqttTopic,
  validateAvailabilityPayload,
} from '../../contract/messages.js';

const ids = (count: number, length = 1): string[] =>
  Array.from({ length: count }, (_, index) =>
    String(index).padStart(length, '0'),
  );

const RUN = '7c1b2a3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

describe('availabilityPayload', () => {
  it('lists the devices as given', () => {
    expect(availabilityPayload('0.5.0', ['1', '42'])).toBe(
      '{"status":"online","schema":1,"type":"node-red","version":"0.5.0","devices":["1","42"]}',
    );
  });

  it('leaves the whole list out when one ID cannot be listed: a list is always complete', () => {
    expect(
      JSON.parse(availabilityPayload('0.5.0', ['42', 'x'.repeat(257)])),
    ).toEqual({
      status: 'online',
      schema: 1,
      type: 'node-red',
      version: '0.5.0',
    });
  });

  it('does not list a command node without a device (an empty ID)', () => {
    expect(JSON.parse(availabilityPayload('0.5.0', ['', '42']))).toMatchObject({
      devices: ['42'],
    });
    expect(JSON.parse(availabilityPayload('0.5.0', ['']))).toMatchObject({
      devices: [],
    });
  });

  it('keeps the longest ID the contract allows', () => {
    const longest = 'x'.repeat(256);
    expect(JSON.parse(availabilityPayload('1', [longest]))).toMatchObject({
      devices: [longest],
    });
  });

  it('sends the largest list that fits', () => {
    const payload = availabilityPayload('0.5.0', ids(AVAILABILITY_MAX_DEVICES));
    expect(JSON.parse(payload)).toMatchObject({
      devices: ids(AVAILABILITY_MAX_DEVICES),
    });
    expect(validateAvailabilityPayload(payload).ok).toBe(true);
  });

  it('leaves the list out when there are too many devices', () => {
    expect(
      availabilityPayload('0.5.0', ids(AVAILABILITY_MAX_DEVICES + 1)),
    ).toBe(
      '{"status":"online","schema":1,"type":"node-red","version":"0.5.0"}',
    );
  });

  it('leaves the list out when the message would be too large', () => {
    // 100 IDs of 200 characters: under the count limit, over the size limit.
    const devices = ids(100, 200);
    const payload = availabilityPayload('0.5.0', devices);
    expect(payload).toBe(
      '{"status":"online","schema":1,"type":"node-red","version":"0.5.0"}',
    );
    expect(JSON.stringify(devices).length).toBeGreaterThan(
      AVAILABILITY_MAX_PAYLOAD_BYTES,
    );
  });

  it('sends a list right at the size limit', () => {
    const base = JSON.stringify({
      status: 'online',
      schema: 1,
      type: 'node-red',
      version: '1',
      devices: [],
    });
    // Each listed ID costs its length plus three bytes ("" and a comma).
    const room = AVAILABILITY_MAX_PAYLOAD_BYTES - base.length + 1;
    const devices = ids(Math.floor(room / 203), 200);
    const used = base.length + devices.length * 203 - 1;
    const last = 'y'.repeat(AVAILABILITY_MAX_PAYLOAD_BYTES - used - 3);
    const payload = availabilityPayload('1', [...devices, last]);
    expect(new TextEncoder().encode(payload)).toHaveLength(
      AVAILABILITY_MAX_PAYLOAD_BYTES,
    );
    expect(JSON.parse(payload)).toHaveProperty('devices');
    expect(
      JSON.parse(availabilityPayload('1', [...devices, `${last}y`])),
    ).not.toHaveProperty('devices');
    // The run ID counts too: the same list no longer fits with one.
    expect(
      JSON.parse(availabilityPayload('1', [...devices, last], RUN)),
    ).toEqual({
      status: 'online',
      schema: 1,
      type: 'node-red',
      version: '1',
      runId: RUN,
    });
    expect(availabilityListProblem('1', [...devices, last], RUN)).toMatch(
      /^the list would take \d+ bytes/,
    );
  });

  it('carries the run ID, with or without a list', () => {
    const payload = availabilityPayload('0.5.0', ['42'], RUN);
    expect(payload).toBe(
      `{"status":"online","schema":1,"type":"node-red","version":"0.5.0","runId":"${RUN}","devices":["42"]}`,
    );
    expect(validateAvailabilityPayload(payload).ok).toBe(true);
    expect(
      JSON.parse(
        availabilityPayload('0.5.0', ids(AVAILABILITY_MAX_DEVICES + 1), RUN),
      ),
    ).toMatchObject({ runId: RUN });
  });
});

describe('availabilityListProblem', () => {
  it('is undefined when every device can be listed', () => {
    expect(availabilityListProblem('0.5.0', ['1', '42', ''])).toBeUndefined();
    expect(
      availabilityListProblem('0.5.0', ids(AVAILABILITY_MAX_DEVICES)),
    ).toBeUndefined();
  });

  it('names a device ID too long to list, shortened', () => {
    expect(availabilityListProblem('0.5.0', ['42', 'x'.repeat(257)])).toBe(
      `the device ID "${'x'.repeat(40)}…" is longer than 256 characters`,
    );
  });

  it('says how many devices there are when there are too many', () => {
    expect(
      availabilityListProblem('0.5.0', ids(AVAILABILITY_MAX_DEVICES + 1)),
    ).toBe('1001 devices have command nodes, more than the 1000 it can list');
  });

  it('says how large the message would be when it is too large', () => {
    expect(availabilityListProblem('0.5.0', ids(100, 200))).toMatch(
      /^the list would take \d+ bytes, more than the 16384 allowed$/,
    );
  });

  it('never lets a partial list through: all devices or no list', () => {
    void fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 0, maxLength: 300 }), {
          maxLength: 80,
        }),
        (devices) => {
          const message = JSON.parse(availabilityPayload('1', devices)) as {
            devices?: string[];
          };
          const listed = devices.filter((device) => device !== '');
          if (availabilityListProblem('1', devices) === undefined) {
            expect(message.devices).toEqual(listed);
          } else {
            expect(message).not.toHaveProperty('devices');
          }
        },
      ),
    );
  });
});

describe('deviceTopic', () => {
  it.each(['command', 'response', 'state', 'message'] as const)(
    'builds %s/<username>/<endpointId> like the contract',
    (kind) => {
      expect(deviceTopic(kind, 'alice', '42')).toBe(`${kind}/alice/42`);
      expect(parseMqttTopic(deviceTopic(kind, 'alice', '42'))).toEqual({
        kind,
        username: 'alice',
        endpointId: '42',
      });
    },
  );

  it('keeps the username exactly as stored', () => {
    expect(deviceTopic('state', 'Alice.Smith@example.com', '7')).toBe(
      'state/Alice.Smith@example.com/7',
    );
  });

  it.each([
    ['an empty username', '', '42'],
    ['a username with a slash', 'alice/bob', '42'],
    ['a username with a wildcard', 'alice+', '42'],
    ['an endpoint ID with a slash', 'alice', '42/43'],
    ['an endpoint ID with a wildcard', 'alice', '#'],
    ['an empty endpoint ID', 'alice', ''],
    ['a control character', 'alice', '4\n2'],
  ])('refuses %s', (_name, username, endpointId) => {
    expect(() => deviceTopic('response', username, endpointId)).toThrow(
      TypeError,
    );
  });
});

describe('commandSubscriptions', () => {
  it('subscribes to command/ at QoS 0 then notification/ at QoS 1 for the account, never message/', () => {
    expect(commandSubscriptions('alice')).toEqual([
      { filter: 'command/alice/#', qos: 0 },
      { filter: 'notification/alice/#', qos: 1 },
    ]);
  });

  it('subscribes to the filter the broker pattern notification/%u/# expands to', () => {
    expect(commandSubscriptions('alice')[1]?.filter).toBe(
      'notification/%u/#'.replace('%u', 'alice'),
    );
  });
});

describe('parseInboundTopic', () => {
  it.each([
    ['command/alice/42', { kind: 'command', endpointId: '42' }],
    ['message/alice/1', undefined],
    ['message/commander/42', undefined],
    ['notification/alice/user/1', { kind: 'notification' }],
    ['notification/alice/system/devices', { kind: 'notification' }],
    ['notification/bob/system/devices', { kind: 'notification' }],
    ['notification/alice/x/y/z', { kind: 'notification' }],
    ['notificationx/alice/user/1', undefined],
    ['command/messageboard/42', undefined],
    ['state/alice/42', undefined],
    ['response/alice/42', undefined],
    ['command/bob/42', undefined],
    ['command/Alice/42', undefined],
    ['command/alice', undefined],
    ['command/alice/42/x', undefined],
    ['command/alice/', undefined],
    ['xcommand/alice/42', undefined],
    ['availability/platform', { kind: 'platform' }],
    ['availability/platform/x', undefined],
    ['availability/alice/0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908', undefined],
  ])('%s', (topic, expected) => {
    expect(parseInboundTopic(topic, 'alice')).toEqual(expected);
  });

  it('matches no topic without a username', () => {
    expect(
      parseInboundTopic('command/undefined/42', undefined),
    ).toBeUndefined();
  });
});
