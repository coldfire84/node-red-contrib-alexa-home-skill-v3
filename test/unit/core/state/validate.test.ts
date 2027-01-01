import { MQTT_STATE_PROPERTIES } from '../../../../src/protocol/constants.js';
import { validateStateMessage } from '../../../contract/messages.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  checkState,
  STATE_PROPERTY_NAMES,
  unknownPropertyHint,
} from '../../../../src/core/state/validate.js';

const byName = (left: string, right: string): number =>
  left.localeCompare(right);

const sendable = (state: Record<string, unknown>): boolean =>
  checkState(state).problems.length === 0;

describe('checkState', () => {
  it.each([
    [{ brightness: 0 }],
    [{ brightness: 100 }],
    [{ percentage: 55, percentageDelta: -100 }],
    [{ colorHue: 359.5, colorSaturation: 0, colorBrightness: 1 }],
    [{ colorTemperature: 1000 }],
    [{ colorTemperature: 10_000 }],
    [{ contact: 'DETECTED', motion: 'NOT_DETECTED' }],
    [{ input: 'HDMI 1', mode: 'Wash.Cycle', playback: 'PLAYING' }],
    [{ lock: 'LOCKED' }],
    [{ mute: 'ON' }],
    [{ mute: false }],
    [{ power: 'OFF' }],
    [{ rangeValue: -3.5, rangeValueDelta: 2 }],
    [{ temperature: -40, thermostatSetPoint: 21.5, targetSetpointDelta: -1 }],
    [{ thermostatMode: 'ECO' }],
    [{ thermostatMode: 'EM_HEAT' }],
    [{ volume: 30, volumeDelta: -10 }],
    [{ humidity: 0 }],
    [{ humidity: 48.5 }],
    [{ humidity: 100, temperature: 21 }],
  ])('accepts %j', (state) => {
    expect(checkState(state)).toStrictEqual({ problems: [], unknown: [] });
  });

  it.each([
    [
      { brightness: 50.5 },
      'brightness must be a whole number from 0 to 100; got 50.5.',
    ],
    [
      { brightness: -1 },
      'brightness must be a whole number from 0 to 100; got -1.',
    ],
    [
      { brightness: '50' },
      'brightness must be a whole number from 0 to 100; got "50".',
    ],
    [
      { percentageDelta: 101 },
      'percentageDelta must be a number from -100 to 100; got 101.',
    ],
    [
      { colorTemperature: 999 },
      'colorTemperature must be a whole number from 1000 to 10000; got 999.',
    ],
    [
      { lock: 'JAMMED' },
      'lock must be one of "LOCKED", "UNLOCKED"; got "JAMMED".',
    ],
    [
      { mute: 'MAYBE' },
      'mute must be one of "ON", "OFF", true, false; got "MAYBE".',
    ],
    [
      { thermostatMode: 'HEATCOOL' },
      'thermostatMode must be one of "AUTO", "COOL", "ECO", "EM_HEAT", "HEAT", "OFF"; got "HEATCOOL".',
    ],
    [
      { thermostatMode: 'ON' },
      'thermostatMode must be one of "AUTO", "COOL", "ECO", "EM_HEAT", "HEAT", "OFF"; got "ON". Google sends ON to restore the previous mode. Send the mode the device is in now.',
    ],
    [
      { thermostatSetPoint: 150 },
      'thermostatSetPoint must be a number from -100 to 100; got 150.',
    ],
    [{ temperature: Number.NaN }, 'temperature must be a number; got NaN.'],
    [{ rangeValue: Infinity }, 'rangeValue must be a number; got Infinity.'],
    [{ input: '' }, 'input must be a non-empty string; got "".'],
    [{ mode: 3 }, 'mode must be a non-empty string; got 3.'],
    [{ humidity: -1 }, 'humidity must be a number from 0 to 100; got -1.'],
    [{ humidity: 101 }, 'humidity must be a number from 0 to 100; got 101.'],
    [{ humidity: '48' }, 'humidity must be a number from 0 to 100; got "48".'],
    [
      { humidity: Number.NaN },
      'humidity must be a number from 0 to 100; got NaN.',
    ],
  ])('rejects %j', (state, problem) => {
    expect(checkState(state).problems).toStrictEqual([problem]);
  });

  it('rejects a partial colour', () => {
    expect(
      checkState({ colorHue: 10, colorSaturation: 0.5 }).problems,
    ).toStrictEqual([
      'a colour needs all of colorHue, colorSaturation, colorBrightness; got only colorHue, colorSaturation.',
    ]);
  });

  it('rejects a colour with a colour temperature', () => {
    expect(
      checkState({
        colorHue: 1,
        colorSaturation: 1,
        colorBrightness: 1,
        colorTemperature: 2700,
      }).problems,
    ).toStrictEqual([
      'send either a colour or colorTemperature, not both: send the latest change only.',
    ]);
  });

  it('lists every problem at once', () => {
    expect(checkState({ power: 1, volume: 101 }).problems).toHaveLength(2);
  });

  it('reports unknown properties apart, and needs one known property', () => {
    expect(checkState({ power: 'ON', colour: 'red' })).toStrictEqual({
      problems: [],
      unknown: ['colour'],
    });
    expect(checkState({ colour: 'red' }).problems).toStrictEqual([
      'state must hold at least one state property.',
    ]);
    expect(checkState({}).problems).toStrictEqual([
      'state must hold at least one state property.',
    ]);
  });

  it.each([
    ['targetSetpoint', 'use thermostatSetPoint.'],
    ['colorTemperatureInKelvin', 'use colorTemperature.'],
    ['powerState', 'use power.'],
    ['relativeHumidity', 'use humidity.'],
    ['humidityAmbientPercent', 'use humidity.'],
    ['thermostatHumidityAmbient', 'use humidity.'],
  ])('suggests the name to use for %s', (name, hint) => {
    expect(unknownPropertyHint(name)).toBe(
      `${name} is not a state property and is not sent; ${hint}`,
    );
  });
});

describe('agreement with the service', () => {
  it('covers exactly the properties the MQTT protocol sends', () => {
    expect([...STATE_PROPERTY_NAMES].toSorted(byName)).toStrictEqual(
      [...MQTT_STATE_PROPERTIES].toSorted(byName),
    );
  });

  const values = fc.oneof(
    fc.integer({ min: -20_000, max: 20_000 }),
    fc.double({ min: -20_000, max: 20_000, noNaN: true }),
    fc.constantFrom(
      'ON',
      'OFF',
      'LOCKED',
      'UNLOCKED',
      'JAMMED',
      'DETECTED',
      'NOT_DETECTED',
      'AUTO',
      'HEAT',
      'HEATCOOL',
      '',
      'x',
      true,
      false,
      null,
    ),
  );
  const states = fc.dictionary(
    fc.constantFrom(...STATE_PROPERTY_NAMES),
    values,
    {
      minKeys: 1,
    },
  );

  // A fixed seed and a run count that takes well under a second, so the test
  // gives the same result on a slow or busy machine.
  it('never accepts a state the service would refuse', async () => {
    await fc.assert(
      fc.property(states, (state) => {
        fc.pre(sendable(state));
        const wire = { ...state };
        if (wire.mute === 'ON') wire.mute = true;
        if (wire.mute === 'OFF') wire.mute = false;
        const result = validateStateMessage({
          messageId: 'id',
          payload: { state: wire },
        });
        expect(result.ok).toBe(true);
      }),
      { numRuns: 500, seed: 20_260_101 },
    );
  }, 30_000);
});

describe('checkState: colour hue and other names', () => {
  it.each([-1, 360.5, Number.NaN, '10'])(
    'refuses the colour hue %j',
    (colorHue) => {
      const [problem, ...others] = checkState({
        colorHue,
        colorSaturation: 0.5,
        colorBrightness: 0.5,
      }).problems;
      expect(others).toEqual([]);
      expect(problem).toMatch(
        /^colorHue must be a number from 0 to 360; got /u,
      );
    },
  );

  it.each([
    ['lockState', 'lock'],
    ['detectionState', 'contact or motion'],
  ])('points %s to %s', (name, other) => {
    expect(unknownPropertyHint(name)).toBe(
      `${name} is not a state property and is not sent; use ${other}.`,
    );
  });
});
