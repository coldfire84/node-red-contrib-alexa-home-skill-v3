import { ALEXA_COMMAND_PAYLOADS } from '../../contract/messages.js';
import { describe, expect, it } from 'vitest';

import {
  ALEXA_DIRECTIVE_NAMES,
  mapAlexaDirective,
} from '../../../src/protocol/alexa-directive.js';

import { byName, itMapsEach, loadFixtures } from './fixtures.js';

interface Fixture {
  readonly label: string;
  readonly message: {
    readonly directive: {
      readonly header: { readonly name: string };
      readonly payload: unknown;
    };
  };
  readonly expected: Readonly<Record<string, unknown>>;
}

/** One fixture per supported directive (and per payload shape). */
const fixtures = loadFixtures('alexa-directives.json') as readonly Fixture[];

describe('mapAlexaDirective', () => {
  itMapsEach(fixtures, ({ message, expected }) => {
    const { name } = message.directive.header;
    expect(mapAlexaDirective(name, message.directive.payload)).toStrictEqual(
      expected,
    );
  });

  it('supports exactly the directives in the MQTT contract', () => {
    expect([...ALEXA_DIRECTIVE_NAMES].sort(byName)).toEqual(
      Object.keys(ALEXA_COMMAND_PAYLOADS).sort(byName),
    );
  });

  it('has a fixture for every directive', () => {
    const covered = new Set(
      fixtures.map((fixture) => fixture.message.directive.header.name),
    );
    expect(ALEXA_DIRECTIVE_NAMES.filter((name) => !covered.has(name))).toEqual(
      [],
    );
  });

  it.each([['ReportState'], ['toString'], ['constructor'], [42], [undefined]])(
    'does not support %s',
    (name) => {
      expect(mapAlexaDirective(name, {})).toBeUndefined();
    },
  );

  describe('payload shapes, unchanged from the original add-in', () => {
    it('AdjustVolume without volume or volumeSteps is unsupported', () => {
      expect(mapAlexaDirective('AdjustVolume', {})).toBeUndefined();
    });

    it('AdjustVolume prefers volumeSteps', () => {
      expect(
        mapAlexaDirective('AdjustVolume', { volumeSteps: 2, volume: 9 }),
      ).toStrictEqual({ payload: 2 });
    });

    it.each([
      [{ channel: {}, channelMetadata: {} }],
      [{}],
      [{ channel: {} }],
      [{ channel: { number: '' } }],
      [{ channel: null }],
    ])('ChangeChannel with payload %j is unsupported', (payload) => {
      expect(mapAlexaDirective('ChangeChannel', payload)).toBeUndefined();
    });

    it('ChangeChannel prefers the number, then the name, the call signs and the URI', () => {
      const channel = {
        callSign: 'WKCTS-TV',
        affiliateCallSign: 'KCTS',
        uri: 'entity://provider/channel/12307',
      };
      expect(
        mapAlexaDirective('ChangeChannel', {
          channel: { ...channel, number: '9' },
          channelMetadata: { name: 'PBS' },
        }),
      ).toStrictEqual({ payload: '9' });
      // The name before the call signs, as 0.4.68 gave it.
      expect(
        mapAlexaDirective('ChangeChannel', {
          channel,
          channelMetadata: { name: 'PBS' },
        }),
      ).toStrictEqual({ payload: 'PBS' });
      expect(mapAlexaDirective('ChangeChannel', { channel })).toStrictEqual({
        payload: 'WKCTS-TV',
      });
      expect(
        mapAlexaDirective('ChangeChannel', { channel: { uri: channel.uri } }),
      ).toStrictEqual({ payload: channel.uri });
      expect(
        mapAlexaDirective('ChangeChannel', {
          channel: { affiliateCallSign: 'KCTS', uri: channel.uri },
        }),
      ).toStrictEqual({ payload: 'KCTS' });
    });

    it.each([
      [{}],
      [{ lowerSetpoint: { value: 18 }, upperSetpoint: { value: 22 } }],
    ])(
      'SetTargetTemperature without a single setpoint (%j) is unsupported',
      (payload) => {
        expect(
          mapAlexaDirective('SetTargetTemperature', payload),
        ).toBeUndefined();
      },
    );

    it('a thermostat directive always sets temperatureScale, even if absent', () => {
      expect(
        mapAlexaDirective('SetTargetTemperature', {
          targetSetpoint: { value: 20 },
        }),
      ).toStrictEqual({ payload: 20, temperatureScale: undefined });
    });

    it.each([
      [true, 'ON'],
      [false, 'OFF'],
    ])('SetMute %s gives %s', (mute, payload) => {
      expect(mapAlexaDirective('SetMute', { mute })).toStrictEqual({ payload });
    });

    it.each([[1], [0], ['1'], [''], [[1]], [[]], ['maybe'], [null], [{}]])(
      'SetMute with mute %j, not a boolean, is unsupported',
      (mute) => {
        expect(mapAlexaDirective('SetMute', { mute })).toBeUndefined();
      },
    );

    it.each([
      ['AdjustBrightness', undefined],
      ['AdjustBrightness', {}],
      ['SetBrightness', { brightness: { value: 5 } }],
      ['SetBrightness', { brightness: '50' }],
      ['SetPercentage', { percentage: Number.NaN }],
      ['SetRangeValue', { rangeValue: null }],
      ['SetVolume', { volume: [1] }],
      ['SkipChannels', {}],
      ['AdjustVolume', { volumeSteps: 'up' }],
      ['SetColorTemperature', { colorTemperatureInKelvin: '2700' }],
      ['SetColor', { color: { hue: 1, saturation: 1 } }],
      ['SetColor', { color: 'red' }],
      ['SelectInput', { input: 3 }],
      ['SetMode', { mode: '' }],
      ['SetThermostatMode', { thermostatMode: 'HEAT' }],
      ['SetThermostatMode', {}],
      ['AdjustTargetTemperature', { targetSetpointDelta: { value: '1' } }],
      ['SetTargetTemperature', { targetSetpoint: { value: 20, scale: 7 } }],
    ])(
      '%s with payload %j is unsupported instead of reaching the flow',
      (name, payload) => {
        expect(mapAlexaDirective(name, payload)).toBeUndefined();
      },
    );

    it('a constant directive ignores the payload', () => {
      expect(mapAlexaDirective('TurnOn', undefined)).toStrictEqual({
        payload: 'ON',
      });
    });
  });
});
