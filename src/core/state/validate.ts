/**
 * Checks the state a flow sends (`msg.payload.state`) against the Alexa
 * property rules, narrowed to what the service stores. The property names
 * are the add-in's flow vocabulary, the same whatever the protocol, so the
 * check lives in the core; adapters only convert valid state.
 */

type State = Readonly<Record<string, unknown>>;

interface NumberRule {
  readonly kind: 'number';
  readonly min?: number;
  readonly max?: number;
  readonly isWhole?: boolean;
}

interface ChoiceRule {
  readonly kind: 'choice';
  readonly values: readonly unknown[];
}

interface TextRule {
  readonly kind: 'text';
}

type PropertyRule = NumberRule | ChoiceRule | TextRule;

const PERCENT = 100;
const HUE_MAX = 360;
const KELVIN_MIN = 1000;
const KELVIN_MAX = 10_000;
const SETPOINT_LIMIT = 100;

const percent: NumberRule = {
  kind: 'number',
  min: 0,
  max: PERCENT,
  isWhole: true,
};
const change: NumberRule = { kind: 'number', min: -PERCENT, max: PERCENT };
const fraction: NumberRule = { kind: 'number', min: 0, max: 1 };
const anyNumber: NumberRule = { kind: 'number' };
const text: TextRule = { kind: 'text' };
const detection: ChoiceRule = {
  kind: 'choice',
  values: ['DETECTED', 'NOT_DETECTED'],
};

/** Every state property a flow can send, with its rule. */
const PROPERTY_RULES: Readonly<Record<string, PropertyRule>> = {
  brightness: percent,
  colorBrightness: fraction,
  colorHue: { kind: 'number', min: 0, max: HUE_MAX },
  colorSaturation: fraction,
  colorTemperature: {
    kind: 'number',
    min: KELVIN_MIN,
    max: KELVIN_MAX,
    isWhole: true,
  },
  contact: detection,
  // Relative humidity in per cent; readings have decimals.
  humidity: { kind: 'number', min: 0, max: PERCENT },
  input: text,
  lock: { kind: 'choice', values: ['LOCKED', 'UNLOCKED'] },
  mode: text,
  motion: detection,
  mute: { kind: 'choice', values: ['ON', 'OFF', true, false] },
  percentage: percent,
  percentageDelta: change,
  playback: text,
  power: { kind: 'choice', values: ['ON', 'OFF'] },
  rangeValue: anyNumber,
  rangeValueDelta: anyNumber,
  temperature: anyNumber,
  thermostatMode: {
    kind: 'choice',
    values: ['AUTO', 'COOL', 'ECO', 'EM_HEAT', 'HEAT', 'OFF'],
  },
  thermostatSetPoint: {
    kind: 'number',
    min: -SETPOINT_LIMIT,
    max: SETPOINT_LIMIT,
  },
  targetSetpointDelta: anyNumber,
  volume: percent,
  volumeDelta: change,
};

/** Alexa names a flow may use for a property that has another name here. */
const OTHER_NAMES: Readonly<Record<string, string>> = {
  targetSetpoint: 'thermostatSetPoint',
  colorTemperatureInKelvin: 'colorTemperature',
  powerState: 'power',
  lockState: 'lock',
  detectionState: 'contact or motion',
  // Alexa's and Google's names for a humidity reading.
  relativeHumidity: 'humidity',
  humidityAmbientPercent: 'humidity',
  thermostatHumidityAmbient: 'humidity',
};

const COLOUR = ['colorHue', 'colorSaturation', 'colorBrightness'] as const;

/**
 * Said after the problem when a flow reports thermostatMode "ON": the
 * command node passes on Google's "on" (restore the previous mode) as ON.
 */
const MODE_ON_HINT =
  'Google sends ON to restore the previous mode. Send the mode the device is in now.';

export interface StateCheck {
  /** Why the state cannot be sent; empty when it can. */
  readonly problems: readonly string[];
  /** Properties that are not state properties: not sent, with a hint. */
  readonly unknown: readonly string[];
}

const shown = (value: unknown): string =>
  typeof value === 'string' ? JSON.stringify(value) : String(value);

/** Whether a value is a finite number within the rule's limits. */
function isWithin(rule: NumberRule, value: unknown): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const { min = -Infinity, max = Infinity, isWhole = false } = rule;
  return value >= min && value <= max && (!isWhole || Number.isInteger(value));
}

function numberProblem(rule: NumberRule, value: unknown): string | undefined {
  if (isWithin(rule, value)) return undefined;
  const { min, max, isWhole = false } = rule;
  const kind = isWhole ? 'a whole number' : 'a number';
  return min === undefined || max === undefined
    ? kind
    : `${kind} from ${String(min)} to ${String(max)}`;
}

function expected(rule: PropertyRule, value: unknown): string | undefined {
  switch (rule.kind) {
    case 'number': {
      return numberProblem(rule, value);
    }
    case 'choice': {
      return rule.values.includes(value)
        ? undefined
        : `one of ${rule.values.map(shown).join(', ')}`;
    }
    case 'text': {
      return typeof value === 'string' && value !== ''
        ? undefined
        : 'a non-empty string';
    }
  }
}

function colourProblems(state: State): string[] {
  const colour = COLOUR.filter((name) => Object.hasOwn(state, name));
  if (colour.length > 0 && colour.length < COLOUR.length) {
    return [
      `a colour needs all of ${COLOUR.join(', ')}; got only ${colour.join(', ')}.`,
    ];
  }
  if (colour.length > 0 && Object.hasOwn(state, 'colorTemperature')) {
    return [
      'send either a colour or colorTemperature, not both: send the latest change only.',
    ];
  }
  return [];
}

/** Checks a flow's state; every problem is a sentence that says how to fix it. */
export function checkState(state: State): StateCheck {
  const problems: string[] = [];
  const unknown: string[] = [];
  for (const [name, value] of Object.entries(state)) {
    const rule = PROPERTY_RULES[name];
    if (!rule) {
      unknown.push(name);
      continue;
    }
    const wanted = expected(rule, value);
    if (wanted === undefined) continue;
    const hint =
      name === 'thermostatMode' && value === 'ON' ? ` ${MODE_ON_HINT}` : '';
    problems.push(`${name} must be ${wanted}; got ${shown(value)}.${hint}`);
  }
  problems.push(...colourProblems(state));
  if (Object.keys(state).length === unknown.length) {
    problems.push('state must hold at least one state property.');
  }
  return { problems, unknown };
}

/** A hint for a property that is not a state property. */
export function unknownPropertyHint(name: string): string {
  const other = OTHER_NAMES[name];
  return other === undefined
    ? `${name} is not a state property and is not sent.`
    : `${name} is not a state property and is not sent; use ${other}.`;
}

/** Every state property name. */
export const STATE_PROPERTY_NAMES: readonly string[] =
  Object.keys(PROPERTY_RULES);
