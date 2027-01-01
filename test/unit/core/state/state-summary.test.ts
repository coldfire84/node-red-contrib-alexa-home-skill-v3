import { describe, expect, it } from 'vitest';

import { createDeviceStates } from '../../../../src/core/state/device-state.js';
import { summariseStates } from '../../../../src/core/state/state-summary.js';

describe('summariseStates', () => {
  it('names the properties kept, sorted, with the newest report and the values waiting', () => {
    const states = createDeviceStates();
    states.recordState('42', { power: 'ON', brightness: 40 }, 100);
    states.markSent('42', { power: 'ON' });
    states.recordState('42', { lock: 'UNLOCKED' }, 250);
    expect(summariseStates(states)).toStrictEqual([
      {
        endpointId: '42',
        properties: ['brightness', 'lock', 'power'],
        lastReportAt: 250,
        waiting: 2,
        fromServiceOnly: false,
        values: { brightness: 40, lock: 'UNLOCKED', power: 'ON' },
      },
    ]);
  });

  it("says when only the service's values are kept, with no report time", () => {
    const states = createDeviceStates();
    states.applyList([
      {
        endpointId: '12',
        capabilities: ['BrightnessController', 'ColorTemperatureController'],
        bridge: { state: { brightness: 50, colorTemperature: 2700 } },
      },
    ]);
    expect(summariseStates(states)).toStrictEqual([
      {
        endpointId: '12',
        properties: ['brightness', 'colorTemperature'],
        lastReportAt: null,
        waiting: 0,
        fromServiceOnly: true,
        values: { brightness: 50, colorTemperature: 2700 },
      },
    ]);
  });

  it("takes the report time from the flow's values only", () => {
    const states = createDeviceStates();
    states.applyList([
      {
        endpointId: '12',
        capabilities: ['BrightnessController', 'PowerController'],
        bridge: { state: { brightness: 50 } },
      },
    ]);
    states.recordState('12', { power: 'OFF' }, 900);
    expect(summariseStates(states)).toStrictEqual([
      {
        endpointId: '12',
        properties: ['brightness', 'power'],
        lastReportAt: 900,
        waiting: 1,
        fromServiceOnly: false,
        // The flow's values only, once it reported any.
        values: { power: 'OFF' },
      },
    ]);
  });

  it('lists the devices by endpoint ID', () => {
    const states = createDeviceStates();
    for (const id of ['9', '10', 'a'])
      states.recordState(id, { power: 'ON' }, 1);
    expect(summariseStates(states).map(({ endpointId }) => endpointId)).toEqual(
      ['10', '9', 'a'],
    );
  });

  it('is empty when nothing is kept', () => {
    expect(summariseStates(createDeviceStates())).toStrictEqual([]);
  });

  it('gives out only text, numbers and true or false', () => {
    const states = createDeviceStates();
    states.recordState('42', { input: 'HDMI 1', mute: true, volume: 20 }, 1);
    states.recordState('43', { input: { nested: 'no' } }, 1);
    expect(summariseStates(states).map(({ values }) => values)).toStrictEqual([
      { input: 'HDMI 1', mute: true, volume: 20 },
      {},
    ]);
  });
});
