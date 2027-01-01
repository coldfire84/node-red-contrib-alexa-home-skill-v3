/**
 * Google executions to command-node output: one row per Google command the
 * add-in supports. Each row reads the execution's params and returns the
 * fields that change on the command node's message: `command` (renamed to
 * the Alexa name the flows use), `payload` and, for setpoints,
 * `temperatureScale`. A row returns undefined for params it does not
 * understand, so the command is answered as unsupported instead of reaching
 * the flow with Google's name and no payload. To support a new command, add
 * a row here and a fixture in test/fixtures/google-executions.json.
 * Pure: params are read, never changed.
 */
import { read, type CommandFields } from './fields.js';

type ExecutionRow = (params: unknown) => CommandFields | undefined;

const isNumber = (value: unknown): value is number => Number.isFinite(value);

const renamed =
  (command: string): ExecutionRow =>
  () => ({ command });

/** Renames the command and passes the number `params[key]`. */
const numberParam =
  (key: string, command: string): ExecutionRow =>
  (params) => {
    const value = read(params, key);
    return isNumber(value) ? { command, payload: value } : undefined;
  };

/** Renames the command and passes "ON" or "OFF" for the boolean `params[key]`. */
const onOffParam =
  (key: string, on: string, off: string): ExecutionRow =>
  (params) => {
    const value = read(params, key);
    if (value === true) return { command: on, payload: 'ON' };
    if (value === false) return { command: off, payload: 'OFF' };
    return undefined;
  };

function colorAbsolute(params: unknown): CommandFields | undefined {
  const color = read(params, 'color');
  // spectrumHSV wins when both are present, as before.
  const hsv = read(color, 'spectrumHSV');
  if (hsv !== undefined) {
    const isHsv = ['hue', 'saturation', 'value'].every((key) =>
      isNumber(read(hsv, key)),
    );
    if (!isHsv) return undefined;
    return {
      command: 'SetColor',
      payload: {
        hue: read(hsv, 'hue'),
        saturation: read(hsv, 'saturation'),
        brightness: read(hsv, 'value'),
      },
    };
  }
  const kelvin = read(color, 'temperature');
  return isNumber(kelvin)
    ? { command: 'SetColorTemperature', payload: kelvin }
    : undefined;
}

function lockUnlock(params: unknown): CommandFields | undefined {
  const lock = read(params, 'lock');
  if (lock === true) return { command: 'Lock', payload: 'Lock' };
  if (lock === false) return { command: 'Unlock', payload: 'Unlock' };
  return undefined;
}

function activateScene(params: unknown): CommandFields {
  return read(params, 'deactivate') === true
    ? { command: 'Deactivate', payload: 'OFF' }
    : { command: 'Activate', payload: 'ON' };
}

function seekRelative(params: unknown): CommandFields | undefined {
  const offset = read(params, 'relativePositionMs');
  if (!isNumber(offset) || offset === 0) return undefined;
  // Stryker disable next-line EqualityOperator: an offset of 0 is ruled out above.
  return { command: offset > 0 ? 'FastForward' : 'Rewind' };
}

/** "Start over" is a seek to the start; other positions are not supported. */
function seekToPosition(params: unknown): CommandFields | undefined {
  return read(params, 'absPositionMs') === 0
    ? { command: 'StartOver' }
    : undefined;
}

/**
 * The fan speed's name as Google sends it, as 0.4.68 passed it on: the
 * service names its speeds S1 to S10,
 * so flows see "S3", not 3. The state node reads "S3" as range value 3.
 */
function setFanSpeed(params: unknown): CommandFields | undefined {
  const name = read(params, 'fanSpeed');
  return typeof name === 'string' && name !== ''
    ? { command: 'SetRangeValue', payload: name }
    : undefined;
}

/**
 * Google's thermostat mode, upper-cased as 0.4.68 did: heatcool is
 * "HEATCOOL" (the state node reports it as Alexa's AUTO).
 */
function thermostatSetMode(params: unknown): CommandFields | undefined {
  const mode = read(params, 'thermostatMode');
  if (typeof mode !== 'string' || mode === '') return undefined;
  return { command: 'SetThermostatMode', payload: mode.toUpperCase() };
}

/**
 * Google sends relativeSteps, a whole number of steps. 0.4.68 read a field
 * Google never sends, so volume up and down reached the flow under
 * Google's name with no payload; it is AdjustVolume with the steps, as an
 * Alexa volume step is. msg.params still carries relativeSteps.
 */
const volumeRelative = numberParam('relativeSteps', 'AdjustVolume');

/** The scales a setpoint can be labelled with. */
const TEMPERATURE_SCALES: readonly unknown[] = ['CELSIUS', 'FAHRENHEIT'];

/**
 * Google sends setpoints in degrees Celsius. From 0.64 the service converts
 * them to the thermostat's own scale and names it in temperatureScale;
 * without a known name (an older service) the value is Celsius.
 */
function setpointScale(params: unknown): string {
  const scale = read(params, 'temperatureScale');
  return TEMPERATURE_SCALES.includes(scale) ? String(scale) : 'CELSIUS';
}

function setpoint(params: unknown): CommandFields | undefined {
  const value = read(params, 'thermostatTemperatureSetpoint');
  return isNumber(value)
    ? {
        command: 'SetTargetTemperature',
        payload: value,
        temperatureScale: setpointScale(params),
      }
    : undefined;
}

function selectChannel(params: unknown): CommandFields | undefined {
  // The same payload as Alexa ChangeChannel: the number, else the name.
  for (const key of ['channelNumber', 'channelName', 'channelCode']) {
    const value = read(params, key);
    if (typeof value === 'string' && value !== '') {
      return { command: 'ChangeChannel', payload: value };
    }
  }
  return undefined;
}

function setInput(params: unknown): CommandFields | undefined {
  const input = read(params, 'newInput');
  return typeof input === 'string' && input !== ''
    ? { command: 'SelectInput', payload: input }
    : undefined;
}

/**
 * "Open the blind a bit more": Google's openRelativePercent, -100 to 100,
 * as the change of an Alexa AdjustRangeValue, the way OpenClose's
 * openPercent is SetRangeValue. The state node adds it to the last
 * rangeValue it reported.
 */
const openCloseRelative = numberParam(
  'openRelativePercent',
  'AdjustRangeValue',
);

const GOOGLE = 'action.devices.commands.';

const GOOGLE_EXECUTIONS: ReadonlyMap<string, ExecutionRow> = new Map(
  (
    [
      ['ActivateScene', activateScene],
      ['BrightnessAbsolute', numberParam('brightness', 'SetBrightness')],
      ['ColorAbsolute', colorAbsolute],
      ['LockUnlock', lockUnlock],
      ['mediaPause', renamed('Pause')],
      ['mediaResume', renamed('Play')],
      ['mediaNext', renamed('Next')],
      ['mediaPrevious', renamed('Previous')],
      ['mediaStop', renamed('Stop')],
      ['mediaSeekRelative', seekRelative],
      ['mediaSeekToPosition', seekToPosition],
      ['mute', onOffParam('mute', 'SetMute', 'SetMute')],
      ['OnOff', onOffParam('on', 'TurnOn', 'TurnOff')],
      ['OpenClose', numberParam('openPercent', 'SetRangeValue')],
      ['OpenCloseRelative', openCloseRelative],
      ['relativeChannel', numberParam('relativeChannelChange', 'SkipChannels')],
      ['selectChannel', selectChannel],
      ['SetFanSpeed', setFanSpeed],
      ['SetInput', setInput],
      ['setVolume', numberParam('volumeLevel', 'SetVolume')],
      ['ThermostatTemperatureSetpoint', setpoint],
      ['ThermostatSetMode', thermostatSetMode],
      ['volumeRelative', volumeRelative],
    ] as const
  ).map(([name, row]) => [GOOGLE + name, row]),
);

/** The Google command names the add-in supports. */
export const GOOGLE_COMMAND_NAMES: readonly string[] = [
  ...GOOGLE_EXECUTIONS.keys(),
];

/**
 * The fields that change on the command node's message for a Google
 * command, or undefined when the command, or its params, are not supported.
 */
export function mapGoogleExecution(
  command: unknown,
  params: unknown,
): CommandFields | undefined {
  const rows: ReadonlyMap<unknown, ExecutionRow> = GOOGLE_EXECUTIONS;
  return rows.get(command)?.(params);
}
