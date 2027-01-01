import { describe, expect, it } from 'vitest';

import {
  readBridge,
  readDeviceList,
  withoutBridgeDetails,
} from '../../../../src/core/state/restore.js';

/** A device list entry with the given capabilities and bridge details. */
const entry = (
  capabilities: readonly string[],
  bridge: unknown,
  endpointId: unknown = '42',
) => ({ endpointId, capabilities, bridge });

const LIGHT = ['PowerController', 'BrightnessController'];

describe('readBridge', () => {
  it('reads the restorable state and the temperature scale', () => {
    expect(
      readBridge(
        entry(['ThermostatController', 'TemperatureSensor'], {
          state: { thermostatSetPoint: 70 },
          temperatureScale: 'FAHRENHEIT',
        }),
      ),
    ).toStrictEqual({
      capabilities: ['ThermostatController', 'TemperatureSensor'],
      state: { thermostatSetPoint: 70 },
      temperatureScale: 'FAHRENHEIT',
    });
  });

  it('reads only its own fields', () => {
    const inherited = Object.create({
      bridge: { state: { brightness: 50 } },
    }) as Record<string, unknown>;
    inherited.capabilities = LIGHT;
    expect(readBridge(inherited).state).toStrictEqual({});
    const parsed: unknown = JSON.parse(
      '{"capabilities":["BrightnessController"],"bridge":{"state":{"__proto__":{"brightness":5},"brightness":50}}}',
    );
    expect(readBridge(parsed).state).toStrictEqual({ brightness: 50 });
  });

  it('reads only own capabilities, and only own interface names', () => {
    const bridge = { state: { brightness: 50 } };
    const inheritedList = Object.create({ capabilities: LIGHT }) as Record<
      string,
      unknown
    >;
    inheritedList.bridge = bridge;
    expect(readBridge(inheritedList)).toMatchObject({
      capabilities: undefined,
      state: {},
    });
    const inheritedName: unknown = Object.create({
      interface: 'Alexa.BrightnessController',
    });
    expect(readBridge({ capabilities: [inheritedName], bridge })).toMatchObject(
      { capabilities: [], state: {} },
    );
  });

  it.each([
    ['an array', [{ state: { brightness: 50 } }]],
    ['a string', 'brightness'],
    ['null', null],
    ['a class instance', new Map([['state', { brightness: 50 }]])],
  ])('ignores bridge details that are %s', (_label, bridge) => {
    expect(readBridge(entry(LIGHT, bridge)).state).toStrictEqual({});
  });

  it.each([
    ['out of range', 150],
    ['a string', '50'],
    ['not a number', Number.NaN],
    ['null', null],
    ['not whole', 50.5],
  ])('skips a value that is %s', (_label, brightness) => {
    expect(
      readBridge(entry(LIGHT, { state: { brightness } })).state,
    ).toStrictEqual({});
  });

  it('skips properties a relative command does not start from', () => {
    expect(
      readBridge(
        entry(['LockController', 'HumiditySensor', 'PowerController'], {
          state: { lock: 'LOCKED', humidity: 40, power: 'ON' },
        }),
      ).state,
    ).toStrictEqual({});
  });

  it("skips properties the entry's own capabilities do not cover", () => {
    expect(
      readBridge(
        entry(['PowerController'], {
          state: { brightness: 50, volume: 20 },
        }),
      ).state,
    ).toStrictEqual({});
    expect(
      readBridge({ endpointId: '42', bridge: { state: { brightness: 50 } } }),
    ).toStrictEqual({
      capabilities: undefined,
      state: {},
      temperatureScale: undefined,
    });
  });

  it.each(['celsius', 'KELVIN', 5, null])(
    'reads a temperature scale of %j as not given',
    (temperatureScale) => {
      expect(
        readBridge(entry(['TemperatureSensor'], { temperatureScale }))
          .temperatureScale,
      ).toBeUndefined();
    },
  );

  it('reads an entry without bridge details (services before 0.64)', () => {
    expect(readBridge({ endpointId: '42', capabilities: LIGHT })).toStrictEqual(
      {
        capabilities: ['PowerController', 'BrightnessController'],
        state: {},
        temperatureScale: undefined,
      },
    );
  });
});

describe('readDeviceList', () => {
  it('reads each device by its canonical endpoint ID, the first entry of a repeat', () => {
    const listed = readDeviceList([
      entry(LIGHT, { state: { brightness: 50 } }, '007'),
      entry(LIGHT, { state: { brightness: 60 } }, 7),
      entry(LIGHT, undefined, 'lamp'),
    ]);
    expect([...(listed?.keys() ?? [])]).toStrictEqual(['7', 'lamp']);
    expect(listed?.get('7')?.state).toStrictEqual({ brightness: 50 });
  });

  it.each([
    ['not a list', { devices: [] }],
    ['an entry without an endpoint ID', [entry(LIGHT, undefined, '')]],
    ['an entry that is not an object', ['42']],
  ])('is undefined for %s', (_label, devices) => {
    expect(readDeviceList(devices)).toBeUndefined();
  });
});

describe('withoutBridgeDetails', () => {
  it('removes the bridge details from each entry, and changes nothing else', () => {
    const devices = [
      entry(LIGHT, { state: { brightness: 50 } }),
      { endpointId: '43', friendlyName: 'Fan' },
      'not a device',
    ];
    expect(withoutBridgeDetails(devices)).toStrictEqual([
      { endpointId: '42', capabilities: LIGHT },
      { endpointId: '43', friendlyName: 'Fan' },
      'not a device',
    ]);
    // The list the node keeps is left as it is.
    expect(devices[0]).toHaveProperty('bridge');
  });

  it('leaves a value that is not a list alone', () => {
    const value = { bridge: {} };
    expect(withoutBridgeDetails(value)).toBe(value);
  });
});
