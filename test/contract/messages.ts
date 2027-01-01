/**
 * The MQTT messages between the service and the add-in, written out as
 * schemas for the contract tests: what the service accepts from the
 * add-in, and the commands it sends. Test-only.
 */
import {
  anyNumber,
  arrayOf,
  flag,
  matching,
  nonEmptyText,
  numberIn,
  numberUpTo,
  object,
  oneOf,
  optional,
  stringMap,
  text,
  wholeNumber,
  type Check,
} from './schema.js';

export type Checked<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly issues: readonly string[] };

const checked = <Value>(problems: readonly string[], value: Value) =>
  (problems.length === 0
    ? { ok: true, value }
    : { ok: false, issues: problems }) as Checked<Value>;

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;
const installId = optional(matching(UUID, 'an install ID (a lower-case UUID)'));

const detection = oneOf(['DETECTED', 'NOT_DETECTED']);
const fraction = numberIn(0, 1);
const percent = numberIn(0, 100);

/** The state properties the service stores, and their values. */
const stateProperties = object(
  {
    brightness: optional(percent),
    colorBrightness: optional(fraction),
    colorHue: optional(numberIn(0, 360)),
    colorSaturation: optional(fraction),
    // The service's range check lets values below 0 through.
    colorTemperature: optional(numberUpTo(10_000)),
    contact: optional(detection),
    humidity: optional(numberIn(0, 100)),
    input: optional(text),
    lock: optional(oneOf(['LOCKED', 'UNLOCKED'])),
    mode: optional(text),
    motion: optional(detection),
    mute: optional(flag),
    percentage: optional(percent),
    percentageDelta: optional(numberIn(-100, 100)),
    playback: optional(text),
    power: optional(oneOf(['ON', 'OFF'])),
    rangeValue: optional(anyNumber),
    rangeValueDelta: optional(anyNumber),
    temperature: optional(anyNumber),
    thermostatMode: optional(text),
    thermostatSetPoint: optional(anyNumber),
    targetSetpointDelta: optional(anyNumber),
    volume: optional(anyNumber),
    volumeDelta: optional(anyNumber),
  },
  { closed: true },
);

const COLOUR = ['colorHue', 'colorSaturation', 'colorBrightness'];

/** The rules across properties: a whole colour or none, never both kinds. */
function stateRules(state: Readonly<Record<string, unknown>>): string[] {
  const keys = Object.keys(state);
  const colour = COLOUR.filter((key) => keys.includes(key));
  if (keys.length === 0) {
    return ['/payload/state must hold at least one state property'];
  }
  if (colour.length > 0 && colour.length < COLOUR.length) {
    return ['/payload/state must hold the whole colour or none of it'];
  }
  if (colour.length > 0 && keys.includes('colorTemperature')) {
    return ['/payload/state must not hold both a colour and colorTemperature'];
  }
  return [];
}

const stateShape = object(
  {
    messageId: nonEmptyText,
    installId,
    payload: object({ state: stateProperties }, { closed: true }),
  },
  { closed: true },
);

/** `state/<username>/<endpointId>`, add-in to service. */
export function validateStateMessage(value: unknown): Checked<unknown> {
  const problems = stateShape(value, '');
  if (problems.length > 0) return checked(problems, value);
  const { payload } = value as {
    payload: { state: Readonly<Record<string, unknown>> };
  };
  return checked(stateRules(payload.state), value);
}

const responseShape = object(
  {
    messageId: nonEmptyText,
    success: flag,
    // Only on automatic acknowledgements, from add-in 0.6.0.
    auto: optional(oneOf([true])),
    // Only when the add-in answered a command it cannot read, from 0.6.1.
    reason: optional(oneOf(['unsupported'])),
    installId,
    handledMs: optional(wholeNumber),
  },
  { closed: true },
);

/** `response/<username>/<endpointId>`, add-in to service. */
export const validateResponseMessage = (value: unknown): Checked<unknown> =>
  checked(responseShape(value, ''), value);

const fields = (
  shape: Readonly<Record<string, Check | { optional: Check }>> = {},
) => object(shape);
const temperature = object({ value: anyNumber, scale: optional(text) });

/** The Alexa directives the add-in maps, with the payload fields it reads. */
export const ALEXA_COMMAND_PAYLOADS: Readonly<Record<string, Check>> = {
  Activate: fields(),
  Deactivate: fields(),
  AdjustBrightness: fields({ brightnessDelta: anyNumber }),
  AdjustPercentage: fields({ percentageDelta: anyNumber }),
  AdjustRangeValue: fields({ rangeValueDelta: anyNumber }),
  AdjustTargetTemperature: fields({ targetSetpointDelta: temperature }),
  AdjustVolume: fields({
    volume: optional(anyNumber),
    volumeSteps: optional(anyNumber),
  }),
  ChangeChannel: fields({
    channel: fields({
      number: optional(text),
      callSign: optional(text),
      affiliateCallSign: optional(text),
      uri: optional(text),
    }),
    channelMetadata: optional(fields({ name: optional(text) })),
  }),
  DecreaseColorTemperature: fields(),
  FastForward: fields(),
  IncreaseColorTemperature: fields(),
  Lock: fields(),
  Next: fields(),
  Pause: fields(),
  Play: fields(),
  Previous: fields(),
  Rewind: fields(),
  SelectInput: fields({ input: text }),
  SetBrightness: fields({ brightness: anyNumber }),
  SetColor: fields({
    color: object({
      hue: anyNumber,
      saturation: anyNumber,
      brightness: anyNumber,
    }),
  }),
  SetColorTemperature: fields({ colorTemperatureInKelvin: anyNumber }),
  SetMode: fields({ mode: text }),
  SetMute: fields({ mute: flag }),
  SetPercentage: fields({ percentage: anyNumber }),
  SetRangeValue: fields({ rangeValue: anyNumber }),
  SetTargetTemperature: fields({ targetSetpoint: optional(temperature) }),
  SetThermostatMode: fields({ thermostatMode: object({ value: text }) }),
  SetVolume: fields({ volume: anyNumber }),
  SkipChannels: fields({ channelCount: anyNumber }),
  StartOver: fields(),
  Stop: fields(),
  TurnOff: fields(),
  TurnOn: fields(),
  Unlock: fields(),
};

const GOOGLE = 'action.devices.commands.';

/** The Google commands the add-in maps, with the params it reads. */
export const GOOGLE_COMMAND_PARAMS: Readonly<Record<string, Check>> = {
  [`${GOOGLE}ActivateScene`]: fields({ deactivate: optional(flag) }),
  [`${GOOGLE}BrightnessAbsolute`]: fields({ brightness: optional(anyNumber) }),
  [`${GOOGLE}BrightnessRelative`]: fields({
    brightnessRelativePercent: optional(anyNumber),
    brightnessRelativeWeight: optional(anyNumber),
  }),
  [`${GOOGLE}ColorAbsolute`]: fields({
    color: fields({
      temperature: optional(anyNumber),
      spectrumHSV: optional(
        object({ hue: anyNumber, saturation: anyNumber, value: anyNumber }),
      ),
    }),
  }),
  [`${GOOGLE}LockUnlock`]: fields({ lock: optional(flag) }),
  [`${GOOGLE}mediaNext`]: fields(),
  [`${GOOGLE}mediaPause`]: fields(),
  [`${GOOGLE}mediaPrevious`]: fields(),
  [`${GOOGLE}mediaResume`]: fields(),
  [`${GOOGLE}mediaSeekRelative`]: fields({ relativePositionMs: anyNumber }),
  [`${GOOGLE}mediaSeekToPosition`]: fields({ absPositionMs: anyNumber }),
  [`${GOOGLE}mediaStop`]: fields(),
  [`${GOOGLE}mute`]: fields({ mute: flag }),
  [`${GOOGLE}OnOff`]: fields({ on: flag }),
  [`${GOOGLE}OpenClose`]: fields({ openPercent: anyNumber }),
  [`${GOOGLE}OpenCloseRelative`]: fields({ openRelativePercent: anyNumber }),
  [`${GOOGLE}relativeChannel`]: fields({ relativeChannelChange: anyNumber }),
  [`${GOOGLE}selectChannel`]: fields({
    channelCode: optional(text),
    channelName: optional(text),
    channelNumber: optional(text),
  }),
  [`${GOOGLE}SetFanSpeed`]: fields({ fanSpeed: text }),
  [`${GOOGLE}SetInput`]: fields({ newInput: text }),
  [`${GOOGLE}setVolume`]: fields({ volumeLevel: optional(anyNumber) }),
  [`${GOOGLE}ThermostatSetMode`]: fields({ thermostatMode: optional(text) }),
  [`${GOOGLE}ThermostatTemperatureSetpoint`]: fields({
    thermostatTemperatureSetpoint: optional(anyNumber),
    // The thermostat's own scale, which the service converts to (0.64 on).
    temperatureScale: optional(oneOf(['CELSIUS', 'FAHRENHEIT'])),
  }),
  [`${GOOGLE}TemperatureRelative`]: fields({
    thermostatTemperatureRelativeDegree: optional(anyNumber),
    thermostatTemperatureRelativeWeight: optional(anyNumber),
    temperatureScale: optional(oneOf(['CELSIUS', 'FAHRENHEIT'])),
  }),
  [`${GOOGLE}volumeRelative`]: fields({ relativeSteps: anyNumber }),
};

const alexaShape = object({
  directive: object({
    header: object({
      namespace: nonEmptyText,
      name: nonEmptyText,
      payloadVersion: oneOf(['3']),
      messageId: nonEmptyText,
      instance: optional(nonEmptyText),
    }),
    endpoint: object({
      endpointId: nonEmptyText,
      scope: optional(object({ type: optional(text) })),
      cookie: optional(stringMap),
    }),
    payload: object({}),
  }),
});

interface AlexaCommand {
  readonly directive: {
    readonly header: Readonly<Record<string, unknown>> & { name: string };
    readonly endpoint: Readonly<Record<string, unknown>> & {
      endpointId: string;
      scope?: Readonly<Record<string, unknown>>;
    };
    readonly payload: unknown;
  };
}

function alexaProblems(value: unknown): string[] {
  const problems = alexaShape(value, '');
  if (problems.length > 0) return problems;
  const { header, endpoint, payload } = (value as AlexaCommand).directive;
  // The service removes Alexa's tokens before it sends a directive on.
  if ('correlationToken' in header) {
    problems.push('/directive/header/correlationToken must not be sent');
  }
  if (endpoint.scope !== undefined && 'token' in endpoint.scope) {
    problems.push('/directive/endpoint/scope/token must not be sent');
  }
  const payloadCheck = ALEXA_COMMAND_PAYLOADS[header.name];
  return [
    ...problems,
    ...(payloadCheck?.(payload, '/directive/payload') ?? []),
  ];
}

const googleShape = object({
  requestId: nonEmptyText,
  id: nonEmptyText,
  execution: object({
    devices: arrayOf(object({ id: nonEmptyText }), { min: 1 }),
    execution: arrayOf(
      object({ command: nonEmptyText, params: optional(object({})) }),
      { min: 1 },
    ),
  }),
});

interface GoogleCommand {
  readonly id: string;
  readonly execution: {
    readonly devices: readonly { readonly id: string }[];
    readonly execution: readonly { command: string; params?: unknown }[];
  };
}

function googleProblems(value: unknown): string[] {
  const problems = googleShape(value, '');
  if (problems.length > 0) return problems;
  const { id, execution } = value as GoogleCommand;
  if (!execution.devices.some((device) => device.id === id)) {
    problems.push('/id must be one of the ids in execution.devices');
  }
  const [first] = execution.execution;
  const paramsCheck =
    first === undefined ? undefined : GOOGLE_COMMAND_PARAMS[first.command];
  return [
    ...problems,
    ...(paramsCheck?.(first?.params ?? {}, '/execution/execution/0/params') ??
      []),
  ];
}

const has = (value: unknown, key: string): boolean =>
  typeof value === 'object' && value !== null && key in value;

/** `command/<username>/<endpointId>`, service to add-in. */
export function validateCommandMessage(value: unknown): Checked<unknown> {
  if (has(value, 'directive')) return checked(alexaProblems(value), value);
  if (has(value, 'execution')) return checked(googleProblems(value), value);
  return checked(['/ must be an Alexa directive or a Google execution'], value);
}

const validateAlertMessage = (value: unknown): Checked<unknown> =>
  checked(
    object(
      { severity: oneOf(['warn', 'error']), message: text },
      { closed: true },
    )(value, ''),
    value,
  );

const UNSAFE_IN_LEVEL = /[#+/\p{Cc}]/u;
const isSafeLevel = (level: string): boolean =>
  level.length > 0 && !UNSAFE_IN_LEVEL.test(level);

const KINDS = ['command', 'response', 'state', 'message'] as const;
type Kind = (typeof KINDS)[number];

export interface DeviceTopic {
  readonly kind: Kind;
  readonly username: string;
  readonly endpointId: string;
}

/** Splits `<kind>/<username>/<endpointId>`, or undefined. */
export function parseMqttTopic(topic: string): DeviceTopic | undefined {
  const levels = topic.split('/');
  const [kind = '', username = '', endpointId = ''] = levels;
  if (levels.length !== 3 || !(KINDS as readonly string[]).includes(kind)) {
    return undefined;
  }
  return isSafeLevel(username) && isSafeLevel(endpointId)
    ? { kind: kind as Kind, username, endpointId }
    : undefined;
}

const VALIDATORS: Readonly<Record<Kind, (value: unknown) => Checked<unknown>>> =
  {
    command: validateCommandMessage,
    response: validateResponseMessage,
    state: validateStateMessage,
    message: validateAlertMessage,
  };

/** A message on a device topic, checked against the topic's kind. */
export function validateMqttMessage(
  topic: string,
  message: unknown,
): Checked<unknown> {
  const parsed = parseMqttTopic(topic);
  if (parsed === undefined) {
    return checked([`topic ${topic} is not a device topic`], message);
  }
  const result = VALIDATORS[parsed.kind](message);
  if (!result.ok || parsed.kind !== 'command') return result;
  const named = has(message, 'directive')
    ? (message as AlexaCommand).directive.endpoint.endpointId
    : (message as GoogleCommand).id;
  return checked(
    named === parsed.endpointId
      ? []
      : [`the endpoint ID ${named} is not the topic's, ${parsed.endpointId}`],
    message,
  );
}

/** Splits `availability/<username>/<installId>`, or undefined. */
export function parseAvailabilityTopic(
  topic: string,
): { readonly username: string; readonly installId: string } | undefined {
  const [root, username = '', id = '', ...rest] = topic.split('/');
  if (root !== 'availability' || rest.length > 0) return undefined;
  return isSafeLevel(username) && UUID.test(id)
    ? { username, installId: id }
    : undefined;
}

const availabilityShape = object(
  {
    status: oneOf(['online']),
    schema: oneOf([1]),
    type: optional(matching(/^[a-z][\da-z-]{0,31}$/u, 'a client type')),
    version: matching(/^[\d.A-Za-z-]{1,32}$/u, 'a version'),
    runId: optional(matching(UUID, 'a run ID (a lower-case UUID)')),
    devices: optional(
      arrayOf(
        matching(/^.{1,256}$/su, 'an endpoint ID of 1 to 256 characters'),
        { max: 1000, unique: true },
      ),
    ),
  },
  { closed: true },
);

/**
 * An availability payload: empty (the install is gone, value null) or the
 * online message, at most 16 KiB.
 */
export function validateAvailabilityPayload(payload: string): Checked<unknown> {
  if (payload === '') return { ok: true, value: null };
  if (Buffer.byteLength(payload) > 16_384) {
    return { ok: false, issues: ['/ must be at most 16384 bytes'] };
  }
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return { ok: false, issues: ['/ must be empty or JSON'] };
  }
  return checked(availabilityShape(value, ''), value);
}
