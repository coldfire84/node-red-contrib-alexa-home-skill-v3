/**
 * Alexa directives to command-node output: one row per directive the add-in
 * supports. Each row reads the directive's payload and returns the fields
 * the command node adds to its message (`payload`, and `temperatureScale`
 * for thermostats). To support a new directive, add a row here and a fixture
 * in test/fixtures/alexa-directives.json. Pure: no I/O.
 */
import { read, type CommandFields } from './fields.js';

type DirectiveRow = (payload: unknown) => CommandFields | undefined;

/** Checks a value a row passes on. */
type Check = (value: unknown) => boolean;

const isNumber: Check = (value) => Number.isFinite(value);

const isText: Check = (value) => typeof value === 'string' && value !== '';

/** Alexa's colour: `{ hue, saturation, brightness }`, all numbers. */
const isColor: Check = (value) =>
  ['hue', 'saturation', 'brightness'].every((key) =>
    isNumber(read(value, key)),
  );

const constant =
  (value: string): DirectiveRow =>
  () => ({ payload: value });

/** Passes `payload[key]` on, when it is what the directive sends. */
const field =
  (key: string, isValid: Check): DirectiveRow =>
  (payload) => {
    const value = read(payload, key);
    return isValid(value) ? { payload: value } : undefined;
  };

/** Thermostat directives carry `{ value, scale }`. */
const temperature =
  (key: string): DirectiveRow =>
  (payload) => {
    const value = read(read(payload, key), 'value');
    const scale = read(read(payload, key), 'scale');
    if (!isNumber(value) || (scale !== undefined && !isText(scale))) {
      return undefined;
    }
    return { payload: value, temperatureScale: scale };
  };

function adjustVolume(payload: unknown): CommandFields | undefined {
  // Alexa.StepSpeaker sends volumeSteps, Alexa.Speaker sends volume.
  const steps = read(payload, 'volumeSteps');
  if (steps !== undefined)
    return isNumber(steps) ? { payload: steps } : undefined;
  const volume = read(payload, 'volume');
  return isNumber(volume) ? { payload: volume } : undefined;
}

/**
 * The channel number, else the channel name, as 0.4.68 gave; else the call
 * sign, the affiliate call sign, then the URI. Unsupported without any.
 */
function changeChannel(payload: unknown): CommandFields | undefined {
  const channel = read(payload, 'channel');
  const candidates = [
    read(channel, 'number'),
    read(read(payload, 'channelMetadata'), 'name'),
    read(channel, 'callSign'),
    read(channel, 'affiliateCallSign'),
    read(channel, 'uri'),
  ];
  const found = candidates.find(
    (value) => typeof value === 'string' && value !== '',
  );
  return found === undefined ? undefined : { payload: found };
}

/** A single setpoint; thermostats with two setpoints are not supported. */
function setTargetTemperature(payload: unknown): CommandFields | undefined {
  return temperature('targetSetpoint')(payload);
}

/** Alexa sends mute as a boolean; anything else is not read. */
function setMute(payload: unknown): CommandFields | undefined {
  const mute = read(payload, 'mute');
  if (mute === true) return { payload: 'ON' };
  if (mute === false) return { payload: 'OFF' };
  return undefined;
}

const ALEXA_DIRECTIVES: ReadonlyMap<string, DirectiveRow> = new Map([
  ['Activate', constant('ON')],
  ['Deactivate', constant('OFF')],
  ['AdjustBrightness', field('brightnessDelta', isNumber)],
  ['AdjustPercentage', field('percentageDelta', isNumber)],
  ['AdjustRangeValue', field('rangeValueDelta', isNumber)],
  ['AdjustTargetTemperature', temperature('targetSetpointDelta')],
  ['AdjustVolume', adjustVolume],
  ['ChangeChannel', changeChannel],
  ['DecreaseColorTemperature', constant('DecreaseColorTemperature')],
  ['FastForward', constant('FastForward')],
  ['IncreaseColorTemperature', constant('IncreaseColorTemperature')],
  ['Lock', constant('Lock')],
  ['Next', constant('Next')],
  ['Pause', constant('Pause')],
  ['Play', constant('Play')],
  ['Previous', constant('Previous')],
  ['Rewind', constant('Rewind')],
  ['SelectInput', field('input', isText)],
  ['SetBrightness', field('brightness', isNumber)],
  ['SetColor', field('color', isColor)],
  ['SetColorTemperature', field('colorTemperatureInKelvin', isNumber)],
  ['SetMode', field('mode', isText)],
  ['SetMute', setMute],
  ['SetPercentage', field('percentage', isNumber)],
  ['SetRangeValue', field('rangeValue', isNumber)],
  ['SetTargetTemperature', setTargetTemperature],
  [
    'SetThermostatMode',
    (payload) => field('value', isText)(read(payload, 'thermostatMode')),
  ],
  ['SetVolume', field('volume', isNumber)],
  ['SkipChannels', field('channelCount', isNumber)],
  ['StartOver', constant('StartOver')],
  ['Stop', constant('Stop')],
  ['TurnOff', constant('OFF')],
  ['TurnOn', constant('ON')],
  ['Unlock', constant('Unlock')],
]);

/** The directive names the add-in supports. */
export const ALEXA_DIRECTIVE_NAMES: readonly string[] = [
  ...ALEXA_DIRECTIVES.keys(),
];

/**
 * The fields the command node adds for an Alexa directive, or undefined
 * when the directive is not supported or its payload lacks a field the row
 * passes on, or has one of the wrong type (a number, a non-empty string or
 * a colour, as Alexa sends it). Such a directive is answered as failed
 * instead of reaching the flow. Never throws.
 */
export function mapAlexaDirective(
  name: unknown,
  payload: unknown,
): CommandFields | undefined {
  const rows: ReadonlyMap<unknown, DirectiveRow> = ALEXA_DIRECTIVES;
  return rows.get(name)?.(payload);
}
