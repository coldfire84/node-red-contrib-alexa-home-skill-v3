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
      power: { value: 'ON', sampledAt: T0, recorded: 1, isUnsent: true },
      brightness: { value: 40, sampledAt: T0, recorded: 1, isUnsent: true },
    });
  });

  it('merges partial reports, so each property keeps its own sample time', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON', brightness: 40 }, T0);
    states.recordState('42', { brightness: 50 }, LATER);
    expect(states.deviceState('42')).toStrictEqual({
      power: { value: 'ON', sampledAt: T0, recorded: 1, isUnsent: true },
      brightness: { value: 50, sampledAt: LATER, recorded: 2, isUnsent: true },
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
    states.markSent('042', ['power', 'volume']);
    expect(states.deviceState('42')?.power?.isUnsent).toBe(false);
    expect(states.deviceState('42')?.brightness?.isUnsent).toBe(true);
    // A new value is unsent again.
    states.recordState('42', { power: 'OFF' }, LATER);
    expect(states.deviceState('42')?.power?.isUnsent).toBe(true);
  });

  it('marks nothing for a device it does not know', () => {
    const states = createDeviceStates();
    states.markSent('42', ['power']);
    expect(states.deviceState('42')).toBeUndefined();
  });

  it('counts the recordings', () => {
    const states = createDeviceStates();
    expect(states.recordings()).toBe(0);
    states.recordState('42', { power: 'ON' }, T0);
    states.recordState('43', { power: 'ON' }, T0);
    expect(states.recordings()).toBe(2);
  });
});

describe('leaseStates', () => {
  it('reads and writes the store while held', () => {
    const store = createDeviceStates();
    const { states } = leaseStates(store);
    states.recordState('42', { power: 'ON' }, T0);
    expect(store.deviceState('42')?.power?.value).toBe('ON');
    expect(states.deviceState('42')?.power?.value).toBe('ON');
    states.markSent('42', ['power']);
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
    lease.states.markSent('42', ['power']);
    lease.states.forgetState('42');
    expect(store.deviceState('42')?.power).toMatchObject({
      value: 'ON',
      isUnsent: true,
    });
    expect(lease.states.deviceState('42')?.power?.value).toBe('ON');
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
