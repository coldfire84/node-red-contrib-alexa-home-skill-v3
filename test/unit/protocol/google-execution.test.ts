import { GOOGLE_COMMAND_PARAMS } from '../../contract/messages.js';
import { describe, expect, it } from 'vitest';

import { commandToState } from '../../../src/core/state/command-to-state.js';
import {
  GOOGLE_COMMAND_NAMES,
  mapGoogleExecution,
} from '../../../src/protocol/google-execution.js';

import { byName, itMapsEach, loadFixtures } from './fixtures.js';

interface Fixture {
  readonly label: string;
  readonly message: {
    readonly execution: {
      readonly execution: readonly [
        { readonly command: string; readonly params: Record<string, unknown> },
      ];
    };
  };
  /** The fields that change on the message; null when unsupported. */
  readonly expected: Readonly<Record<string, unknown>> | null;
}

/** One fixture per supported command (and per params shape). */
const fixtures = loadFixtures('google-executions.json') as readonly Fixture[];

const GOOGLE = 'action.devices.commands.';

describe('mapGoogleExecution', () => {
  itMapsEach(fixtures, ({ message, expected }) => {
    const [{ command, params }] = message.execution.execution;
    expect(mapGoogleExecution(command, { ...params })).toStrictEqual(
      expected ?? undefined,
    );
  });

  it('supports exactly the commands in the MQTT contract', () => {
    expect([...GOOGLE_COMMAND_NAMES].sort(byName)).toEqual(
      Object.keys(GOOGLE_COMMAND_PARAMS).sort(byName),
    );
  });

  it('has a fixture for every command', () => {
    const covered = new Set(
      fixtures.map((fixture) => fixture.message.execution.execution[0].command),
    );
    expect(GOOGLE_COMMAND_NAMES.filter((name) => !covered.has(name))).toEqual(
      [],
    );
  });

  it.each([[GOOGLE + 'Dock'], ['OnOff'], ['toString'], [7], [undefined]])(
    'does not support %s',
    (command) => {
      expect(mapGoogleExecution(command, {})).toBeUndefined();
    },
  );

  it('never changes the params', () => {
    const params = { absPositionMs: 30_000 };
    mapGoogleExecution(GOOGLE + 'mediaSeekToPosition', params);
    expect(params).toStrictEqual({ absPositionMs: 30_000 });
  });

  it('ColorAbsolute prefers spectrumHSV over temperature', () => {
    expect(
      mapGoogleExecution(GOOGLE + 'ColorAbsolute', {
        color: {
          temperature: 3000,
          spectrumHSV: { hue: 1, saturation: 1, value: 1 },
        },
      }),
    ).toMatchObject({ command: 'SetColor' });
  });

  it.each([
    ['mediaSeekRelative', { relativePositionMs: 0 }],
    ['OnOff', { on: 1 }],
    ['OnOff', { on: 'maybe' }],
    ['LockUnlock', {}],
    ['mute', { mute: 'yes' }],
    ['setVolume', {}],
    ['ThermostatTemperatureSetpoint', {}],
    ['ThermostatSetMode', {}],
    ['ThermostatSetMode', { thermostatMode: 3 }],
    ['OpenClose', {}],
    ['OpenClose', { openRelativePercent: 5 }],
    ['OpenCloseRelative', {}],
    ['OpenCloseRelative', { openRelativePercent: '5' }],
    ['OpenCloseRelative', { openPercent: 30 }],
    ['selectChannel', {}],
    ['relativeChannel', { relativeChannelChange: 'up' }],
    ['SetInput', { newInput: '' }],
    ['SetFanSpeed', { fanSpeedPercent: 50 }],
    ['volumeRelative', { volumeRelativeLevel: 2 }],
    ['volumeRelative', { relativeSteps: '2' }],
    ['volumeRelative', {}],
    ['ColorAbsolute', {}],
    ['OnOff', undefined],
    ['mediaSeekToPosition', undefined],
    ['BrightnessAbsolute', null],
    ['setVolume', { volumeLevel: Number.POSITIVE_INFINITY }],
    ['setVolume', { volumeLevel: Number.NaN }],
    ['setVolume', { volumeLevel: '20' }],
    ['SetFanSpeed', { fanSpeed: '' }],
    ['SetFanSpeed', { fanSpeed: 7 }],
    ['ThermostatSetMode', { thermostatMode: '' }],
    ['selectChannel', { channelNumber: '', channelName: '' }],
    ['selectChannel', { channelNumber: 101 }],
    ['SetInput', { newInput: 5 }],
  ])('%s with params %j is unsupported, without throwing', (name, params) => {
    expect(mapGoogleExecution(GOOGLE + name, params)).toBeUndefined();
  });

  it.each([
    ['no scale (services before 0.64)', {}],
    ['a scale that is neither name', { temperatureScale: 'KELVIN' }],
    ['a scale in lower case', { temperatureScale: 'fahrenheit' }],
  ])('labels a setpoint with %s as CELSIUS', (_label, scale) => {
    expect(
      mapGoogleExecution(GOOGLE + 'ThermostatTemperatureSetpoint', {
        thermostatTemperatureSetpoint: 21,
        ...scale,
      }),
    ).toStrictEqual({
      command: 'SetTargetTemperature',
      payload: 21,
      temperatureScale: 'CELSIUS',
    });
  });

  it.each([
    ['BrightnessRelative', { brightnessRelativePercent: '10' }],
    [
      'BrightnessRelative',
      { brightnessRelativePercent: null, brightnessRelativeWeight: 2 },
    ],
    ['BrightnessRelative', { brightnessRelativeWeight: 'up' }],
    [
      'BrightnessRelative',
      { brightnessRelativePercent: Number.POSITIVE_INFINITY },
    ],
    ['BrightnessRelative', undefined],
    ['TemperatureRelative', { thermostatTemperatureRelativeDegree: 'warmer' }],
    [
      'TemperatureRelative',
      { thermostatTemperatureRelativeDegree: Number.NaN },
    ],
    ['TemperatureRelative', { thermostatTemperatureRelativeWeight: '1' }],
    ['TemperatureRelative', undefined],
  ])('%s with params %j is unsupported', (name, params) => {
    expect(mapGoogleExecution(GOOGLE + name, params)).toBeUndefined();
  });

  it.each([
    [
      'BrightnessRelative',
      { brightnessRelativePercent: 20 },
      { brightness: 40 },
      { brightness: 60 },
    ],
    [
      'BrightnessRelative',
      { brightnessRelativeWeight: -2 },
      { brightness: 40 },
      { brightness: 20 },
    ],
    [
      'TemperatureRelative',
      { thermostatTemperatureRelativeWeight: 1 },
      { thermostatSetPoint: 20 },
      { thermostatSetPoint: 21 },
    ],
  ])(
    'reaches the state node like the Alexa command: %s %j from %j reports %j',
    (name, params, known, state) => {
      const fields = mapGoogleExecution(GOOGLE + name, params);
      expect(
        commandToState(String(fields?.command), fields?.payload, known),
      ).toMatchObject({ kind: 'state', state });
    },
  );

  it('reaches the state node like the Alexa command: without a known value, a setpoint change is reported as the change', () => {
    const fields = mapGoogleExecution(GOOGLE + 'TemperatureRelative', {
      thermostatTemperatureRelativeDegree: -1.5,
    });
    expect(
      commandToState(String(fields?.command), fields?.payload),
    ).toStrictEqual({ kind: 'state', state: { targetSetpointDelta: -1.5 } });
  });

  it('reaches the state node like the Alexa command: without a known brightness, nothing is reported', () => {
    const fields = mapGoogleExecution(GOOGLE + 'BrightnessRelative', {
      brightnessRelativeWeight: 1,
    });
    expect(
      commandToState(String(fields?.command), fields?.payload),
    ).toMatchObject({ kind: 'not-known', property: 'brightness' });
  });

  it.each(['returnChannel'])('%s is not supported', (name) => {
    expect(mapGoogleExecution(GOOGLE + name, {})).toBeUndefined();
  });

  it.each(['S10', 'S3', 'speed_high'])(
    'passes the fan speed %s on as its name, as 0.4.68 did',
    (fanSpeed) => {
      expect(
        mapGoogleExecution(GOOGLE + 'SetFanSpeed', { fanSpeed }),
      ).toStrictEqual({ command: 'SetRangeValue', payload: fanSpeed });
    },
  );

  it('gives volume up or down as AdjustVolume with the steps Google sends', () => {
    expect(
      mapGoogleExecution(GOOGLE + 'volumeRelative', { relativeSteps: -2 }),
    ).toStrictEqual({ command: 'AdjustVolume', payload: -2 });
  });

  it('selectChannel skips an empty number for the name', () => {
    expect(
      mapGoogleExecution(GOOGLE + 'selectChannel', {
        channelNumber: '',
        channelName: 'BBC One',
      }),
    ).toStrictEqual({ command: 'ChangeChannel', payload: 'BBC One' });
  });

  it.each([
    ['heat', 'HEAT'],
    ['cool', 'COOL'],
    ['auto', 'AUTO'],
    ['heatcool', 'HEATCOOL'],
    ['eco', 'ECO'],
    ['off', 'OFF'],
    ['fan-only', 'FAN-ONLY'],
  ])('thermostat mode %s is %s', (mode, alexa) => {
    expect(
      mapGoogleExecution(GOOGLE + 'ThermostatSetMode', {
        thermostatMode: mode,
      }),
    ).toStrictEqual({ command: 'SetThermostatMode', payload: alexa });
  });
});
