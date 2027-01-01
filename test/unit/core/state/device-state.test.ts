import { describe, expect, it } from 'vitest';

import {
  createDeviceStates,
  DELTA_PROPERTIES,
  STORE_MAX_DEVICES,
  STORED_TEXT_MAX_LENGTH,
} from '../../../../src/core/state/device-state.js';
import { leaseStates } from '../../../../src/core/state/state-lease.js';

const T0 = 1_000;
const LATER = 2_000;

describe('createDeviceStates', () => {
  it('knows nothing about a device that has not reported', () => {
    expect(createDeviceStates().deviceState('42')).toBeUndefined();
  });

  it('forgets a device, and only that device', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON' }, T0);
    states.recordState('43', { power: 'OFF' }, T0);
    states.forgetState('42');
    expect(states.deviceState('42')).toBeUndefined();
    expect(states.deviceState('43')?.power?.value).toBe('OFF');
  });

  it('keeps each property with the time it was sampled', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON', brightness: 40 }, T0);
    expect(states.deviceState('42')).toStrictEqual({
      power: {
        value: 'ON',
        sampledAt: T0,
        recorded: 1,
        isUnsent: true,
        source: 'flow',
      },
      brightness: {
        value: 40,
        sampledAt: T0,
        recorded: 1,
        isUnsent: true,
        source: 'flow',
      },
    });
  });

  it('merges partial reports, so each property keeps its own sample time', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON', brightness: 40 }, T0);
    states.recordState('42', { brightness: 50 }, LATER);
    expect(states.deviceState('42')).toStrictEqual({
      power: {
        value: 'ON',
        sampledAt: T0,
        recorded: 1,
        isUnsent: true,
        source: 'flow',
      },
      brightness: {
        value: 50,
        sampledAt: LATER,
        recorded: 2,
        isUnsent: true,
        source: 'flow',
      },
    });
  });

  it('never replaces a newer sample with an older one', () => {
    const states = createDeviceStates();
    states.recordState('42', { brightness: 50 }, LATER);
    states.recordState('42', { brightness: 40 }, T0);
    expect(states.deviceState('42')?.brightness).toStrictEqual({
      value: 50,
      sampledAt: LATER,
      recorded: 1,
      isUnsent: true,
      source: 'flow',
    });
  });

  it('replaces a sample taken at the same time', () => {
    const states = createDeviceStates();
    states.recordState('42', { brightness: 40 }, T0);
    states.recordState('42', { brightness: 50 }, T0);
    expect(states.deviceState('42')?.brightness?.value).toBe(50);
  });

  it.each([...DELTA_PROPERTIES])('does not keep the change %s', (name) => {
    const states = createDeviceStates();
    states.recordState('42', { [name]: 10, power: 'ON' }, T0);
    expect(Object.keys(states.deviceState('42') ?? {})).toStrictEqual([
      'power',
    ]);
  });

  it('keeps devices apart', () => {
    const states = createDeviceStates();
    states.recordState('1', { power: 'ON' }, T0);
    states.recordState('2', { power: 'OFF' }, T0);
    expect(states.deviceState('1')?.power?.value).toBe('ON');
    expect(states.deviceState('2')?.power?.value).toBe('OFF');
  });

  it('returns a copy that later reports do not change', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON' }, T0);
    const before = states.deviceState('42');
    states.recordState('42', { power: 'OFF' }, LATER);
    expect(before?.power?.value).toBe('ON');
  });
});

describe('limits and device IDs', () => {
  it('keeps one device for every spelling of its ID', () => {
    const states = createDeviceStates();
    states.recordState('007', { power: 'ON' }, T0);
    expect(states.deviceState('7')?.power?.value).toBe('ON');
    states.forgetState('7');
    expect(states.deviceState('007')).toBeUndefined();
  });

  it('drops the device updated longest ago beyond STORE_MAX_DEVICES', () => {
    const states = createDeviceStates();
    for (let device = 0; device < STORE_MAX_DEVICES; device += 1) {
      states.recordState(String(device), { power: 'ON' }, T0);
    }
    // Device 0 is updated again, so device 1 is now the oldest.
    states.recordState('0', { power: 'OFF' }, LATER);
    states.recordState('new', { power: 'ON' }, LATER);
    expect(states.deviceState('1')).toBeUndefined();
    expect(states.deviceState('0')?.power?.value).toBe('OFF');
    expect(states.deviceState('new')?.power?.value).toBe('ON');
  });

  it('reports but does not keep a text value longer than STORED_TEXT_MAX_LENGTH, and drops the older one', () => {
    const states = createDeviceStates();
    states.recordState('42', { input: 'HDMI 1', power: 'ON' }, T0);
    states.recordState(
      '42',
      { input: 'x'.repeat(STORED_TEXT_MAX_LENGTH + 1) },
      LATER,
    );
    expect(Object.keys(states.deviceState('42') ?? {})).toStrictEqual([
      'power',
    ]);
    states.recordState(
      '42',
      { input: 'x'.repeat(STORED_TEXT_MAX_LENGTH) },
      LATER,
    );
    expect(states.deviceState('42')?.input?.value).toHaveLength(
      STORED_TEXT_MAX_LENGTH,
    );
  });
});

describe('what was sent', () => {
  it('marks a value unsent until it is sent, and only the properties sent', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON', brightness: 40 }, T0);
    expect(states.markSent('042', { power: 'ON', volume: 10 })).toStrictEqual([
      'power',
    ]);
    expect(states.deviceState('42')?.power?.isUnsent).toBe(false);
    expect(states.deviceState('42')?.brightness?.isUnsent).toBe(true);
    // A new value is unsent again.
    states.recordState('42', { power: 'OFF' }, LATER);
    expect(states.deviceState('42')?.power?.isUnsent).toBe(true);
  });

  it('marks nothing for a device it does not know', () => {
    const states = createDeviceStates();
    expect(states.markSent('42', { power: 'ON' })).toStrictEqual([]);
    expect(states.deviceState('42')).toBeUndefined();
  });

  it('keeps a newer value unsent when an older one is sent', () => {
    const states = createDeviceStates();
    states.recordState('42', { brightness: 60 }, LATER);
    // Sampled earlier, so it is not kept; it still goes out.
    states.recordState('42', { brightness: 40 }, T0);
    expect(states.markSent('42', { brightness: 40 })).toStrictEqual([]);
    expect(states.deviceState('42')?.brightness).toMatchObject({
      value: 60,
      isUnsent: true,
    });
  });

  it('counts the recordings', () => {
    const states = createDeviceStates();
    expect(states.recordings()).toBe(0);
    states.recordState('42', { power: 'ON' }, T0);
    states.recordState('43', { power: 'ON' }, T0);
    expect(states.recordings()).toBe(2);
  });
});

describe('knownDevices and clear', () => {
  it('lists the devices kept, by key, in the order they were last updated', () => {
    const states = createDeviceStates();
    states.recordState('007', { power: 'ON' }, T0);
    states.recordState('42', { power: 'ON' }, T0);
    states.recordState('7', { power: 'OFF' }, LATER);
    expect(states.knownDevices()).toStrictEqual(['42', '7']);
  });

  it('forgets every device, and keeps counting recordings', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON' }, T0);
    states.recordState('43', { power: 'ON' }, T0);
    states.clear();
    expect(states.knownDevices()).toStrictEqual([]);
    expect(states.deviceState('42')).toBeUndefined();
    expect(states.recordings()).toBe(2);
    states.recordState('42', { power: 'OFF' }, LATER);
    expect(states.deviceState('42')?.power).toMatchObject({
      value: 'OFF',
      recorded: 3,
      isUnsent: true,
    });
  });
});

describe('leaseStates', () => {
  it('reads and writes the store while held', () => {
    const store = createDeviceStates();
    const { states } = leaseStates(store);
    states.recordState('42', { power: 'ON' }, T0);
    expect(store.deviceState('42')?.power?.value).toBe('ON');
    expect(states.deviceState('42')?.power?.value).toBe('ON');
    states.markSent('42', { power: 'ON' });
    expect(store.deviceState('42')?.power?.isUnsent).toBe(false);
    expect(states.recordings()).toBe(1);
    states.forgetState('42');
    expect(store.deviceState('42')).toBeUndefined();
  });

  it('writes nothing once released, and still reads', () => {
    const store = createDeviceStates();
    const lease = leaseStates(store);
    lease.states.recordState('42', { power: 'ON' }, T0);
    lease.release();
    lease.states.recordState('42', { power: 'OFF' }, LATER);
    expect(lease.states.markSent('42', { power: 'ON' })).toStrictEqual([]);
    lease.states.forgetState('42');
    expect(store.deviceState('42')?.power).toMatchObject({
      value: 'ON',
      isUnsent: true,
    });
    expect(lease.states.deviceState('42')?.power?.value).toBe('ON');
  });

  it('clears the store while held, and nothing once released', () => {
    const store = createDeviceStates();
    const first = leaseStates(store);
    first.states.recordState('42', { power: 'ON' }, T0);
    first.release();
    first.states.clear();
    expect(first.states.knownDevices()).toStrictEqual(['42']);
    const second = leaseStates(store);
    second.states.clear();
    expect(store.knownDevices()).toStrictEqual([]);
  });

  it('gives a new lease on the same store to the next session', () => {
    const store = createDeviceStates();
    const first = leaseStates(store);
    first.states.recordState('42', { brightness: 50 }, T0);
    first.release();
    const second = leaseStates(store);
    second.states.recordState('42', { brightness: 60 }, LATER);
    expect(store.deviceState('42')?.brightness?.value).toBe(60);
  });
});

describe('applyList', () => {
  /** A list entry, with the bridge details the service adds from 0.64. */
  const listed = (
    endpointId: string,
    capabilities: readonly string[],
    bridge?: Record<string, unknown>,
  ) => ({
    endpointId,
    capabilities,
    ...(bridge === undefined ? {} : { bridge }),
  });
  const LAMP = ['PowerController', 'BrightnessController'];
  const THERMOSTAT = ['ThermostatController', 'TemperatureSensor'];

  it("takes the service's stored values as restored, never as unsent", () => {
    const states = createDeviceStates();
    states.applyList([listed('42', LAMP, { state: { brightness: 50 } })]);
    expect(states.deviceState('42')).toStrictEqual({
      brightness: {
        value: 50,
        sampledAt: Number.NEGATIVE_INFINITY,
        recorded: 0,
        isUnsent: false,
        source: 'restored',
      },
    });
  });

  it('never replaces a value the flow reported', () => {
    const states = createDeviceStates();
    states.recordState('42', { brightness: 30 }, T0);
    states.applyList([listed('42', LAMP, { state: { brightness: 50 } })]);
    expect(states.deviceState('42')?.brightness).toMatchObject({
      value: 30,
      source: 'flow',
    });
  });

  it('is replaced by the flow, whenever the flow sampled it', () => {
    const states = createDeviceStates();
    states.applyList([listed('42', LAMP, { state: { brightness: 50 } })]);
    states.recordState('42', { brightness: 30 }, T0);
    expect(states.deviceState('42')?.brightness).toMatchObject({
      value: 30,
      source: 'flow',
    });
  });

  it("replaces restored values with the next list's, and drops those it no longer has", () => {
    const states = createDeviceStates();
    states.applyList([
      listed('42', [...LAMP, 'PercentageController'], {
        state: { brightness: 50, percentage: 10 },
      }),
    ]);
    states.applyList([
      listed('42', [...LAMP, 'PercentageController'], {
        state: { brightness: 60 },
      }),
    ]);
    const known = states.deviceState('42');
    expect(known?.brightness?.value).toBe(60);
    expect(known).not.toHaveProperty('percentage');
  });

  it('drops a device the list does not have, flow values included', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON' }, T0);
    states.recordState('43', { power: 'ON' }, T0);
    states.applyList([listed('043', LAMP)]);
    expect(states.deviceState('42')).toBeUndefined();
    expect(states.deviceState('43')?.power?.value).toBe('ON');
  });

  it("drops what the device's capabilities no longer cover", () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON', brightness: 40 }, T0);
    states.applyList([listed('42', ['PowerController'])]);
    expect(Object.keys(states.deviceState('42') ?? {})).toStrictEqual([
      'power',
    ]);
  });

  it('keeps everything of an entry that lists no capabilities', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON', brightness: 40 }, T0);
    states.applyList([{ endpointId: '42' }]);
    expect(Object.keys(states.deviceState('42') ?? {})).toStrictEqual([
      'power',
      'brightness',
    ]);
  });

  it('drops the setpoint and temperature when the scale changes, flow values included', () => {
    const states = createDeviceStates();
    states.applyList([
      listed('42', THERMOSTAT, { temperatureScale: 'CELSIUS' }),
    ]);
    states.recordState(
      '42',
      { thermostatSetPoint: 21, temperature: 20, thermostatMode: 'HEAT' },
      T0,
    );
    states.applyList([
      listed('42', THERMOSTAT, { temperatureScale: 'FAHRENHEIT' }),
    ]);
    expect(Object.keys(states.deviceState('42') ?? {})).toStrictEqual([
      'thermostatMode',
    ]);
  });

  it.each([
    ['the first list', undefined, 'CELSIUS'],
    ['an unchanged scale', 'CELSIUS', 'CELSIUS'],
    ['a list without a scale', 'CELSIUS', undefined],
  ])('keeps the setpoint for %s', (_label, before, after) => {
    const states = createDeviceStates();
    if (before !== undefined) {
      states.applyList([
        listed('42', THERMOSTAT, { temperatureScale: before }),
      ]);
    }
    states.recordState('42', { thermostatSetPoint: 21 }, T0);
    states.applyList([
      listed(
        '42',
        THERMOSTAT,
        after === undefined ? undefined : { temperatureScale: after },
      ),
    ]);
    expect(states.deviceState('42')?.thermostatSetPoint?.value).toBe(21);
  });

  it('keeps no place for a listed device with nothing to keep', () => {
    const states = createDeviceStates();
    states.applyList([listed('42', LAMP)]);
    expect(states.deviceState('42')).toBeUndefined();
  });

  it('does nothing with a value that is not a device list', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON' }, T0);
    states.applyList({ error: 'not a list' });
    expect(states.deviceState('42')?.power?.value).toBe('ON');
  });

  it('does nothing through a released lease', () => {
    const store = createDeviceStates();
    store.recordState('42', { power: 'ON' }, T0);
    const lease = leaseStates(store);
    lease.release();
    expect(lease.states.applyList([])('42', 'power')).toBe(false);
    expect(store.deviceState('42')?.power?.value).toBe('ON');
  });

  it('says what it makes out of date among state not yet sent', () => {
    const states = createDeviceStates();
    states.applyList([
      listed('42', THERMOSTAT, { temperatureScale: 'CELSIUS' }),
      listed('43', LAMP),
    ]);
    const isOutdated = states.applyList([
      listed('042', THERMOSTAT, { temperatureScale: 'FAHRENHEIT' }),
      listed('43', ['PowerController']),
    ]);
    expect(
      ['thermostatSetPoint', 'targetSetpointDelta', 'temperature'].map((name) =>
        isOutdated('42', name),
      ),
    ).toStrictEqual([true, true, true]);
    expect(isOutdated('42', 'thermostatMode')).toBe(false);
    expect(isOutdated('43', 'brightness')).toBe(true);
    expect(isOutdated('43', 'power')).toBe(false);
    // Not a state property: left to the service, as before.
    expect(isOutdated('43', 'colour')).toBe(false);
    expect(isOutdated('44', 'power')).toBe(true);
  });

  it('makes nothing out of date with a value that is not a device list', () => {
    const states = createDeviceStates();
    expect(states.applyList({ error: 'not a list' })('42', 'power')).toBe(
      false,
    );
  });
});
