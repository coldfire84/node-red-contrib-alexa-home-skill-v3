import { MQTT_STATE_PROPERTIES } from '../../../../src/protocol/constants.js';
import { describe, expect, it } from 'vitest';

import {
  commandToState,
  RESTORABLE_PROPERTIES,
} from '../../../../src/core/state/command-to-state.js';

describe('commandToState', () => {
  it.each([
    ['Lock', 'Lock', { lock: 'LOCKED' }],
    ['SetBrightness', 75, { brightness: 75 }],
    [
      'SetColor',
      { hue: 350.5, saturation: 0.7, brightness: 0.6 },
      { colorHue: 350.5, colorSaturation: 0.7, colorBrightness: 0.6 },
    ],
    ['SetColorTemperature', 2700, { colorTemperature: 2700 }],
    ['SelectInput', 'HDMI 1', { input: 'HDMI 1' }],
    ['SetMode', 'Wash.Cycle', { mode: 'Wash.Cycle' }],
    ['SetMute', 'ON', { mute: 'ON' }],
    ['SetPercentage', 40, { percentage: 40 }],
    ['SetRangeValue', 3, { rangeValue: 3 }],
    ['SetTargetTemperature', 21.5, { thermostatSetPoint: 21.5 }],
    ['SetThermostatMode', 'HEAT', { thermostatMode: 'HEAT' }],
    ['SetVolume', 30, { volume: 30 }],
    ['TurnOff', 'OFF', { power: 'OFF' }],
    ['TurnOn', 'ON', { power: 'ON' }],
    ['Unlock', 'Unlock', { lock: 'UNLOCKED' }],
  ])('%s %j reports %j', (command, payload, state) => {
    const result = commandToState(command, payload);
    expect(result).toStrictEqual({ kind: 'state', state });
    for (const property of Object.keys(state)) {
      expect(MQTT_STATE_PROPERTIES).toContain(property);
    }
  });

  describe('relative commands', () => {
    it.each([
      ['AdjustBrightness', 10, { brightness: 40 }, { brightness: 50 }],
      ['AdjustBrightness', -25, { brightness: 10 }, { brightness: 0 }],
      ['AdjustBrightness', 80, { brightness: 40 }, { brightness: 100 }],
      ['AdjustBrightness', 2.6, { brightness: 40 }, { brightness: 43 }],
      ['AdjustPercentage', -10, { percentage: 55 }, { percentage: 45 }],
      ['AdjustPercentage', 30, { percentage: 90 }, { percentage: 100 }],
      ['AdjustVolume', 5, { volume: 30 }, { volume: 35 }],
      ['AdjustVolume', -50, { volume: 30 }, { volume: 0 }],
      ['AdjustRangeValue', 2, { rangeValue: 3 }, { rangeValue: 5 }],
      ['AdjustRangeValue', -0.5, { rangeValue: 3 }, { rangeValue: 2.5 }],
      // Without the device's range, the change is added as it is
      ['AdjustRangeValue', 20, { rangeValue: 90 }, { rangeValue: 110 }],
      ['AdjustRangeValue', -10, { rangeValue: 5 }, { rangeValue: -5 }],
      ['AdjustRangeValue', -0.5, { rangeValue: -3 }, { rangeValue: -3.5 }],
      [
        'AdjustTargetTemperature',
        -1.5,
        { thermostatSetPoint: 21 },
        { thermostatSetPoint: 19.5 },
      ],
      [
        'AdjustTargetTemperature',
        5,
        { thermostatSetPoint: 98 },
        { thermostatSetPoint: 100 },
      ],
      [
        'AdjustTargetTemperature',
        -5,
        { thermostatSetPoint: -98 },
        { thermostatSetPoint: -100 },
      ],
      [
        'IncreaseColorTemperature',
        'IncreaseColorTemperature',
        { colorTemperature: 2700 },
        { colorTemperature: 3200 },
      ],
      [
        'IncreaseColorTemperature',
        'IncreaseColorTemperature',
        { colorTemperature: 9800 },
        { colorTemperature: 10_000 },
      ],
      [
        'DecreaseColorTemperature',
        'DecreaseColorTemperature',
        { colorTemperature: 2700 },
        { colorTemperature: 2200 },
      ],
      [
        'DecreaseColorTemperature',
        'DecreaseColorTemperature',
        { colorTemperature: 1200 },
        { colorTemperature: 1000 },
      ],
    ])('%s %j from %j reports %j', (command, payload, known, state) => {
      expect(commandToState(command, payload, known)).toStrictEqual({
        kind: 'state',
        state,
        // The known property the change was added to.
        startedFrom: Object.keys(known)[0],
      });
    });

    it('starts each relative command from a property kept across restarts', () => {
      expect(RESTORABLE_PROPERTIES).toStrictEqual([
        'brightness',
        'colorTemperature',
        'percentage',
        'rangeValue',
        'thermostatSetPoint',
        'volume',
      ]);
    });

    it.each([
      ['AdjustPercentage', -10, { percentageDelta: -10 }],
      ['AdjustTargetTemperature', -1, { targetSetpointDelta: -1 }],
      ['AdjustVolume', 5, { volumeDelta: 5 }],
      ['AdjustRangeValue', 2, { rangeValueDelta: 2 }],
    ])(
      '%s %j reports the change when the value is not known',
      (command, payload, state) => {
        expect(commandToState(command, payload)).toStrictEqual({
          kind: 'state',
          state,
        });
        expect(
          commandToState(command, payload, { percentage: 'x', volume: '1' }),
        ).toStrictEqual({ kind: 'state', state });
      },
    );

    it('reports the change when the change is not a number', () => {
      expect(commandToState('AdjustVolume', '5', { volume: 30 })).toStrictEqual(
        { kind: 'state', state: { volumeDelta: '5' } },
      );
    });

    it.each([
      ['AdjustBrightness', 10, 'brightness'],
      [
        'IncreaseColorTemperature',
        'IncreaseColorTemperature',
        'colorTemperature',
      ],
      [
        'DecreaseColorTemperature',
        'DecreaseColorTemperature',
        'colorTemperature',
      ],
    ])(
      '%s reports nothing when the value is not known',
      (command, payload, property) => {
        expect(commandToState(command, payload, { power: 'ON' })).toEqual({
          kind: 'not-known',
          property,
        });
      },
    );

    it('AdjustBrightness reports nothing for a change that is not a number', () => {
      expect(
        commandToState('AdjustBrightness', '10', { brightness: 40 }),
      ).toEqual({ kind: 'not-known', property: 'brightness' });
    });
  });

  it.each([
    'Activate',
    'ChangeChannel',
    'Deactivate',
    'FastForward',
    'Next',
    'Pause',
    'Play',
    'Previous',
    'Resume',
    'Rewind',
    'SkipChannels',
    'StartOver',
    'Stop',
  ])('%s is stateless', (command) => {
    expect(commandToState(command, command)).toEqual({ kind: 'stateless' });
  });

  it('the old FastFoward spelling is an unknown command', () => {
    expect(commandToState('FastFoward', 'FastForward')).toEqual({
      kind: 'unknown',
    });
  });

  describe('unchanged from the original add-in', () => {
    it('a state row matches loosely, by string form', () => {
      expect(commandToState(['TurnOn'], 'ON')).toEqual({
        kind: 'state',
        state: { power: 'ON' },
      });
    });

    it('the stateless list matches strictly', () => {
      expect(commandToState(['Play'], 'Play')).toEqual({ kind: 'unknown' });
    });

    it.each([[undefined], [''], [0], [null], [false]])(
      'no command (%j) means the flow sends state itself',
      (command) => {
        expect(commandToState(command, { state: {} })).toEqual({
          kind: 'none',
        });
      },
    );

    it.each([[1], [true]])('a truthy non-command %j is unknown', (command) => {
      expect(commandToState(command, {})).toEqual({ kind: 'unknown' });
    });

    it('SetColor without a payload object throws', () => {
      expect(() => commandToState('SetColor', undefined)).toThrow(TypeError);
    });
  });
});

describe('Google command output, as 0.4.68 passes it on', () => {
  it.each([
    ['S3', 3],
    ['S10', 10],
    [7, 7],
    ['speed_high', 'speed_high'],
  ])('SetRangeValue %j reports rangeValue %j', (payload, rangeValue) => {
    expect(commandToState('SetRangeValue', payload)).toEqual({
      kind: 'state',
      state: { rangeValue },
    });
  });

  it.each([
    ['HEATCOOL', 'AUTO'],
    ['HEAT', 'HEAT'],
    ['AUTO', 'AUTO'],
  ])('SetThermostatMode %s reports %s', (payload, thermostatMode) => {
    expect(commandToState('SetThermostatMode', payload)).toEqual({
      kind: 'state',
      state: { thermostatMode },
    });
  });

  it.each([['SetThermostatMode'], [['SetThermostatMode']]])(
    '%j "ON" (Google: restore the previous mode) reports no state',
    (command) => {
      expect(commandToState(command, 'ON', { thermostatMode: 'OFF' })).toEqual({
        kind: 'previous-mode',
      });
    },
  );

  it.each([['on'], ['OFF'], [true]])(
    'SetThermostatMode %j is not read as the previous mode',
    (payload) => {
      expect(commandToState('SetThermostatMode', payload)).toEqual({
        kind: 'state',
        state: { thermostatMode: payload },
      });
    },
  );
});

describe('commandToState: AdjustRangeValue within the device range', () => {
  it.each([
    [3, 9, { min: 0, max: 10 }, 10],
    [-3, 2, { min: 0, max: 10 }, 0],
    [2, 5, { min: 0, max: 10 }, 7],
    [20, 95, { min: 0, max: 100 }, 100],
    [-20, 5, { min: 0, max: 100 }, 0],
    // Negative and fractional limits
    [-5, -8, { min: -10, max: 10 }, -10],
    [4, 8, { min: -10, max: 10 }, 10],
    [1, 2, { min: 0.5, max: 2.5 }, 2.5],
    [-2, 1, { min: 0.5, max: 2.5 }, 0.5],
    [0.25, 1, { min: 0.5, max: 2.5 }, 1.25],
    // No verified range: the change as it is
    [3, 9, undefined, 12],
    [20, 95, undefined, 115],
    [-0.5, -3, undefined, -3.5],
    [3, 9, { min: '0', max: '10' }, 12],
    [3, 9, { min: 0 }, 12],
    [3, 9, { max: 10 }, 12],
    [3, 9, { min: Number.NaN, max: 10 }, 12],
    [3, 9, { min: 0, max: Number.POSITIVE_INFINITY }, 12],
    [3, 9, { min: 10, max: 0 }, 12],
  ])(
    'a change of %d from %d within %j is %d',
    (change, current, range, rangeValue) => {
      expect(
        commandToState(
          'AdjustRangeValue',
          change,
          { rangeValue: current },
          // Malformed limits too, as a list could give them
          range as unknown as Parameters<typeof commandToState>[3],
        ),
      ).toStrictEqual({
        kind: 'state',
        state: { rangeValue },
        startedFrom: 'rangeValue',
      });
    },
  );

  it('the range does not change other relative commands', () => {
    expect(
      commandToState(
        'AdjustBrightness',
        50,
        { brightness: 40 },
        {
          min: 0,
          max: 10,
        },
      ),
    ).toStrictEqual({
      kind: 'state',
      state: { brightness: 90 },
      startedFrom: 'brightness',
    });
  });
});

describe('commandToState: payload details', () => {
  it.each([
    ['S3', 3],
    ['S10', 10],
    ['xS3', 'xS3'],
    ['S3x', 'S3x'],
    [7, 7],
  ])('reads the range value %j as %j', (payload, rangeValue) => {
    expect(commandToState('SetRangeValue', payload)).toEqual({
      kind: 'state',
      state: { rangeValue },
    });
  });

  it('rounds a colour temperature to a whole number of kelvin', () => {
    expect(
      commandToState('IncreaseColorTemperature', 'IncreaseColorTemperature', {
        colorTemperature: 2700.4,
      }),
    ).toEqual({
      kind: 'state',
      state: { colorTemperature: 3200 },
      startedFrom: 'colorTemperature',
    });
  });

  it('matches a command given as an object by its string form', () => {
    expect(commandToState(['TurnOn'], undefined).kind).toBe('state');
    expect(commandToState(null, undefined)).toEqual({ kind: 'none' });
    expect(commandToState(5, undefined)).toEqual({ kind: 'unknown' });
  });
});
