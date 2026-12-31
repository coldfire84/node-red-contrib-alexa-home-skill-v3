import { describe, expect, it } from 'vitest';

import {
  createDeviceStates,
  DELTA_PROPERTIES,
} from '../../../../src/core/state/device-state.js';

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
      power: { value: 'ON', sampledAt: T0, recorded: 1 },
      brightness: { value: 40, sampledAt: T0, recorded: 1 },
    });
  });

  it('merges partial reports, so each property keeps its own sample time', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON', brightness: 40 }, T0);
    states.recordState('42', { brightness: 50 }, LATER);
    expect(states.deviceState('42')).toStrictEqual({
      power: { value: 'ON', sampledAt: T0, recorded: 1 },
      brightness: { value: 50, sampledAt: LATER, recorded: 2 },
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
