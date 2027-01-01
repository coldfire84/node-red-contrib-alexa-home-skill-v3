import { describe, expect, it } from 'vitest';

import { createDeviceStates } from '../../../../src/core/state/device-state.js';
import { snapshotState } from '../../../../src/core/state/snapshot.js';

const COLOUR = { colorHue: 10, colorSaturation: 0.5, colorBrightness: 1 };

function known(...samples: [Record<string, unknown>, number][]) {
  const states = createDeviceStates();
  for (const [state, at] of samples) states.recordState('42', state, at);
  return states.deviceState('42') ?? {};
}

describe('snapshotState', () => {
  it('is every known property with its latest value', () => {
    expect(
      snapshotState(
        known([{ power: 'ON', brightness: 40 }, 1], [{ brightness: 60 }, 2]),
      ),
    ).toEqual({ power: 'ON', brightness: 60 });
  });

  it('is empty when nothing is known', () => {
    expect(snapshotState({})).toEqual({});
  });

  it('keeps the colour when it is newer than the colour temperature', () => {
    expect(
      snapshotState(known([{ colorTemperature: 3000 }, 1], [COLOUR, 2])),
    ).toEqual(COLOUR);
  });

  it('keeps the colour temperature when it is newer than the colour', () => {
    expect(
      snapshotState(
        known([{ power: 'ON', ...COLOUR }, 1], [{ colorTemperature: 3000 }, 2]),
      ),
    ).toEqual({ power: 'ON', colorTemperature: 3000 });
  });

  it('keeps what was recorded last when colour and temperature share a millisecond', () => {
    expect(
      snapshotState(known([{ colorTemperature: 3000 }, 5], [COLOUR, 5])),
    ).toEqual(COLOUR);
    expect(
      snapshotState(known([COLOUR, 5], [{ colorTemperature: 3000 }, 5])),
    ).toEqual({ colorTemperature: 3000 });
  });

  it('switches back to a colour recorded again in the same millisecond', () => {
    expect(
      snapshotState(
        known([COLOUR, 5], [{ colorTemperature: 3000 }, 5], [COLOUR, 5]),
      ),
    ).toEqual(COLOUR);
  });

  it('keeps the newer sample when an older one is recorded later', () => {
    expect(
      snapshotState(known([COLOUR, 5], [{ colorTemperature: 3000 }, 4])),
    ).toEqual(COLOUR);
    expect(
      snapshotState(known([{ colorTemperature: 3000 }, 5], [COLOUR, 4])),
    ).toEqual({ colorTemperature: 3000 });
  });

  it('includes a humidity reading', () => {
    expect(
      snapshotState(known([{ temperature: 19.5, humidity: 48.5 }, 1])),
    ).toEqual({ temperature: 19.5, humidity: 48.5 });
  });

  it("leaves out values restored from the service's device list", () => {
    const states = createDeviceStates();
    states.applyList([
      {
        endpointId: '42',
        capabilities: ['PowerController', 'BrightnessController'],
        bridge: { state: { brightness: 50 } },
      },
    ]);
    states.recordState('42', { power: 'ON' }, 1);
    expect(snapshotState(states.deviceState('42') ?? {})).toEqual({
      power: 'ON',
    });
  });

  it('leaves out changes (the *Delta properties)', () => {
    expect(
      snapshotState(known([{ percentage: 10, percentageDelta: 5 }, 1])),
    ).toEqual({ percentage: 10 });
  });
});
