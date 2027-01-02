import { describe, expect, it } from 'vitest';

import {
  deviceRange,
  deviceCapabilities,
  takesCommands,
  unsupportedProperties,
} from '../../../../src/core/state/capabilities.js';
import { discoveryEndpoint } from '../../../fixtures/devices.js';
import { STATE_PROPERTY_NAMES } from '../../../../src/core/state/validate.js';

describe('takesCommands', () => {
  it.each([
    [
      'a temperature and humidity sensor',
      ['TemperatureSensor', 'HumiditySensor'],
      false,
    ],
    ['a contact sensor', ['ContactSensor'], false],
    ['a motion sensor', ['MotionSensor'], false],
    ['no capability beyond Alexa itself', [], false],
    ['a thermostat', ['ThermostatController', 'TemperatureSensor'], true],
    ['a light with a motion sensor', ['PowerController', 'MotionSensor'], true],
    ['a capability not known here', ['SceneController'], true],
    ['capabilities not known (yet)', undefined, true],
  ])('%s: %j takes commands: %s', (_name, capabilities, expected) => {
    expect(takesCommands(capabilities)).toBe(expected);
  });
});

describe('unsupportedProperties', () => {
  it('lists the properties no capability of the device covers', () => {
    expect(
      unsupportedProperties(
        ['power', 'brightness', 'colorHue'],
        ['PowerController'],
      ),
    ).toEqual([
      { property: 'brightness', neededOneOf: ['BrightnessController'] },
      { property: 'colorHue', neededOneOf: ['ColorController'] },
    ]);
  });

  it.each([
    ['brightness', 'BrightnessController'],
    ['colorHue', 'ColorController'],
    ['colorSaturation', 'ColorController'],
    ['colorBrightness', 'ColorController'],
    ['colorTemperature', 'ColorTemperatureController'],
    ['contact', 'ContactSensor'],
    ['input', 'InputController'],
    ['lock', 'LockController'],
    ['mode', 'ModeController'],
    ['motion', 'MotionSensor'],
    ['percentage', 'PercentageController'],
    ['percentageDelta', 'PercentageController'],
    ['playback', 'PlaybackController'],
    ['power', 'PowerController'],
    ['rangeValue', 'RangeController'],
    ['rangeValueDelta', 'RangeController'],
    ['volume', 'Speaker'],
    ['volume', 'StepSpeaker'],
    ['volumeDelta', 'Speaker'],
    ['volumeDelta', 'StepSpeaker'],
    ['mute', 'Speaker'],
    ['mute', 'StepSpeaker'],
    ['temperature', 'TemperatureSensor'],
    ['temperature', 'ThermostatController'],
    ['thermostatSetPoint', 'ThermostatController'],
    ['thermostatMode', 'ThermostatController'],
    ['targetSetpointDelta', 'ThermostatController'],
    ['humidity', 'HumiditySensor'],
  ])('%s is covered by %s', (property, capability) => {
    expect(unsupportedProperties([property], [capability])).toEqual([]);
    expect(unsupportedProperties([property], [])).toHaveLength(1);
  });

  it('knows a capability for every state property', () => {
    expect(unsupportedProperties(STATE_PROPERTY_NAMES, [])).toHaveLength(
      STATE_PROPERTY_NAMES.length,
    );
  });

  it('needs HumiditySensor for humidity: a thermostat alone does not cover it', () => {
    expect(
      unsupportedProperties(
        ['humidity'],
        ['ThermostatController', 'TemperatureSensor'],
      ),
    ).toEqual([{ property: 'humidity', neededOneOf: ['HumiditySensor'] }]);
  });

  it('leaves names that are not state properties alone', () => {
    expect(unsupportedProperties(['colour', 'channel'], [])).toEqual([]);
  });
});

describe('deviceCapabilities', () => {
  const list = [
    { endpointId: '1', capabilities: ['PowerController'] },
    { endpointId: '42', capabilities: ['PowerController', 7, 'Speaker'] },
    { endpointId: '9' },
    null,
    undefined,
    'text',
  ];

  it("reads the device's capabilities, strings only", () => {
    expect(deviceCapabilities(list, '42')).toEqual([
      'PowerController',
      'Speaker',
    ]);
    expect(deviceCapabilities(list, '1')).toEqual(['PowerController']);
  });

  it('reads the names from Alexa interfaces, as the service sends them', () => {
    expect(
      deviceCapabilities(
        [
          discoveryEndpoint('7', 'Thermostat', [
            'ThermostatController',
            'TemperatureSensor',
            'HumiditySensor',
          ]),
        ],
        '7',
      ),
    ).toEqual(['ThermostatController', 'TemperatureSensor', 'HumiditySensor']);
  });

  it('leaves out the interfaces every endpoint has', () => {
    expect(
      deviceCapabilities([discoveryEndpoint('7', 'Lamp', [])], '7'),
    ).toEqual([]);
  });

  it.each([
    ['an interface that is not a string', { interface: 7 }],
    ['an object without an interface', { type: 'AlexaInterface' }],
    ['a name with other characters', 'Alexa.Power Controller'],
    ['an empty name', 'Alexa.'],
    ['a name too long', `Alexa.${'A'.repeat(65)}`],
    ['an array', ['Alexa.PowerController']],
  ])('ignores %s', (_case, entry) => {
    expect(
      deviceCapabilities(
        [{ endpointId: '7', capabilities: [entry, 'Speaker'] }],
        '7',
      ),
    ).toEqual(['Speaker']);
  });

  it('lists each capability once and reads at most 64 entries', () => {
    const capabilities = [
      'Speaker',
      { interface: 'Alexa.Speaker' },
      ...Array.from({ length: 62 }, () => 'Speaker'),
      'PowerController',
    ];
    expect(
      deviceCapabilities([{ endpointId: '7', capabilities }], '7'),
    ).toEqual(['Speaker']);
  });

  it.each([
    ['no list', undefined, '42'],
    ['a list that is not an array', { endpointId: '42' }, '42'],
    ['a device not in the list', list, '5'],
    ['a device without capabilities', list, '9'],
  ])('is undefined for %s', (_case, devices, endpointId) => {
    expect(deviceCapabilities(devices, endpointId)).toBeUndefined();
  });
});

describe('deviceCapabilities: entries', () => {
  it('reads plain names and interface names, and skips other entries', () => {
    expect(
      deviceCapabilities(
        [
          {
            endpointId: '1',
            capabilities: [
              'PowerController',
              null,
              7,
              'Alexa.BrightnessController',
              { interface: 'Alexa.ColorController' },
            ],
          },
        ],
        '1',
      ),
    ).toEqual(['PowerController', 'BrightnessController', 'ColorController']);
  });
});

describe('deviceRange', () => {
  const range = (supportedRange: unknown) => [
    {
      endpointId: '42',
      capabilities: [
        { type: 'AlexaInterface', interface: 'Alexa', version: '3' },
        {
          type: 'AlexaInterface',
          interface: 'Alexa.RangeController',
          configuration: { supportedRange },
        },
      ],
    },
  ];

  it.each([
    [
      { minimumValue: 0, maximumValue: 100, precision: 1 },
      { min: 0, max: 100 },
    ],
    [
      { minimumValue: 0, maximumValue: 10, precision: 1 },
      { min: 0, max: 10 },
    ],
  ])('reads the supportedRange %j', (supportedRange, expected) => {
    expect(deviceRange(range(supportedRange), '42')).toStrictEqual(expected);
  });

  it.each([
    [{ minimumValue: 10, maximumValue: 0 }],
    [{ minimumValue: '0', maximumValue: 100 }],
    [{ minimumValue: 0 }],
    [undefined],
  ])('is undefined for the range %j', (supportedRange) => {
    expect(deviceRange(range(supportedRange), '42')).toBeUndefined();
  });

  it('is undefined for a device without a RangeController, another device or no list', () => {
    expect(
      deviceRange(
        [
          {
            endpointId: '42',
            capabilities: [{ interface: 'Alexa.PowerController' }],
          },
        ],
        '42',
      ),
    ).toBeUndefined();
    expect(
      deviceRange(range({ minimumValue: 0, maximumValue: 10 }), '43'),
    ).toBeUndefined();
    expect(deviceRange(undefined, '42')).toBeUndefined();
  });
});
