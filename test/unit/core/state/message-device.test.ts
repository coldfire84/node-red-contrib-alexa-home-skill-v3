import { describe, expect, it } from 'vitest';

import { messageDevice } from '../../../../src/core/state/message-device.js';

const LIST = [
  { endpointId: '42', friendlyName: 'Kitchen Light' },
  { endpointId: '43', friendlyName: '' },
  { endpointId: 'lamp-1', friendlyName: 'Lamp' },
];

describe('messageDevice', () => {
  it.each([
    [{ endpointId: '42' }, '42', 'Kitchen Light'],
    [{ endpointId: 42 }, '42', 'Kitchen Light'],
    [{ endpointId: '0042' }, '42', 'Kitchen Light'],
    [{ _endpointId: '42' }, '42', 'Kitchen Light'],
    [{ endpointId: '43', _endpointId: '42' }, '43', '43'],
    [{ endpointId: 'lamp-1' }, 'lamp-1', 'Lamp'],
  ])('reads %j as device %s (%s)', (message, endpointId, name) => {
    expect(messageDevice(message, LIST)).toStrictEqual({
      kind: 'device',
      endpointId,
      name,
    });
  });

  it.each([
    [{}],
    [{ endpointId: '' }],
    [{ endpointId: -1 }],
    [{ endpointId: 1.5 }],
    [{ endpointId: { id: '42' } }],
    [{ endpointId: 'x'.repeat(257) }],
    // msg.endpointId is used when present, even when it is not an ID.
    [{ endpointId: null, _endpointId: '42' }],
  ])('refuses %j as naming no device', (message) => {
    expect(messageDevice(message, LIST)).toStrictEqual({ kind: 'missing' });
  });

  it('refuses a device not on the list', () => {
    expect(messageDevice({ endpointId: '099' }, LIST)).toStrictEqual({
      kind: 'not-listed',
      id: '99',
    });
  });

  it.each([[undefined], [{}], ['42']])(
    'refuses every device while the list is %j',
    (devices) => {
      expect(messageDevice({ endpointId: '42' }, devices)).toStrictEqual({
        kind: 'no-list',
        id: '42',
      });
    },
  );

  it('skips list entries that are not devices', () => {
    expect(
      messageDevice({ endpointId: '42' }, [null, 7, { endpointId: 42 }]),
    ).toStrictEqual({ kind: 'device', endpointId: '42', name: '42' });
  });
});
