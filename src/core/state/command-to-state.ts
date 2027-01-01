/**
 * Command-node output to device state, for state nodes wired after a
 * command node: one row per command that changes state. A flow that sends
 * `{ command, payload }` to a state node gets the state below reported;
 * commands that only act (play, pause, …) report nothing. Pure: no I/O.
 *
 * Relative commands (AdjustBrightness, IncreaseColorTemperature, …) report
 * the new absolute value, worked out from the device's known state and kept
 * within the property's range. A range device's rangeValue is kept within
 * the device's own range only when the device list gives one; without it
 * the change is added as it is, as before. When the current value is not
 * known, those
 * that have a change property (percentageDelta, …) report the change as
 * before, and the others report nothing.
 *
 * Thermostat values are numbers in the device's own scale: the service
 * converts Alexa's and Google's temperatures before they reach the flow,
 * so nothing here converts.
 */
import type { StateProperties } from '../model.js';

export type CommandState =
  /**
   * The command changes these state properties. A relative command names
   * the known property it added its change to (startedFrom).
   */
  | {
      readonly kind: 'state';
      readonly state: StateProperties;
      readonly startedFrom?: string;
    }
  /** The command has no state to report (media controls). */
  | { readonly kind: 'stateless' }
  /** A relative command for a property whose current value is not known. */
  | { readonly kind: 'not-known'; readonly property: string }
  /**
   * Google's thermostat mode "on", passed on as SetThermostatMode "ON":
   * Google sends it to restore the previous mode, which is not known here.
   */
  | { readonly kind: 'previous-mode' }
  /** A command the state node does not know. */
  | { readonly kind: 'unknown' }
  /** No command: the flow sends state itself. */
  | { readonly kind: 'none' };

/** A device's known property values, by name. */
export type KnownState = Readonly<Record<string, unknown>>;

/**
 * The properties a relative command starts from: the values worth keeping
 * across a restart, and the ones the service's device list gives back.
 */
export const RESTORABLE_PROPERTIES: readonly string[] = [
  'brightness',
  'colorTemperature',
  'percentage',
  'rangeValue',
  'thermostatSetPoint',
  'volume',
];

/** What a row makes of a command: state, or a value it needs and lacks. */
type RowResult = Extract<
  CommandState,
  { readonly kind: 'state' | 'not-known' }
>;

type StateRow = (
  payload: unknown,
  known: KnownState,
  range: RangeLimits | undefined,
) => RowResult;

const stated = (state: StateProperties): RowResult => ({
  kind: 'state',
  state,
});

const as =
  (property: string): StateRow =>
  (payload) =>
    stated({ [property]: payload });

/**
 * A Google fan speed as the command node passes it on ("S3", the service's
 * speed names S1 to S10) is range value 3; any other value as it is.
 */
function rangeValue(payload: unknown): RowResult {
  const match = typeof payload === 'string' ? /^S(\d+)$/u.exec(payload) : null;
  return stated({ rangeValue: match ? Number(match[1]) : payload });
}

/**
 * Google's heatcool mode, which the command node passes on as "HEATCOOL",
 * keeps the temperature in a range: Alexa's AUTO. Other modes as they are.
 */
const thermostatMode = (payload: unknown): RowResult =>
  stated({ thermostatMode: payload === 'HEATCOOL' ? 'AUTO' : payload });

/** Where a relative command's property may go. */
interface Bounds {
  readonly min: number;
  readonly max: number;
  /** Whole numbers only: the result is rounded. */
  readonly isWhole: boolean;
}

const PERCENT: Bounds = { min: 0, max: 100, isWhole: true };
const KELVIN: Bounds = { min: 1000, max: 10_000, isWhole: true };
const SETPOINT: Bounds = { min: -100, max: 100, isWhole: false };
/**
 * A range device's rangeValue: within the device's own range when the
 * device list gives a valid one (finite numbers, min not above max), else
 * not limited, since the device may use any range (a negative one, or one
 * above 100, set up before ranges were checked).
 */
function rangeBounds(range: RangeLimits | undefined): Bounds {
  const isValid =
    range !== undefined &&
    Number.isFinite(range.min) &&
    Number.isFinite(range.max) &&
    range.min <= range.max;
  return isValid
    ? { min: range.min, max: range.max, isWhole: false }
    : {
        min: Number.NEGATIVE_INFINITY,
        max: Number.POSITIVE_INFINITY,
        isWhole: false,
      };
}

/** A range device's own limits, as its device list entry gives them. */
export interface RangeLimits {
  readonly min: number;
  readonly max: number;
}

/** The step for Increase/DecreaseColorTemperature, as the service uses. */
const KELVIN_STEP = 500;

function within(value: number, { min, max, isWhole }: Bounds): number {
  const kept = Math.min(max, Math.max(min, value));
  return isWhole ? Math.round(kept) : kept;
}

/**
 * The property's new value: its known value plus the change. When either
 * is not a number, the change property if there is one, else nothing.
 */
const relative =
  (
    property: string,
    fixed: Bounds | ((range: RangeLimits | undefined) => Bounds),
    change: { readonly by?: number; readonly fallback?: string } = {},
  ): StateRow =>
  (payload, known, range) => {
    const current = known[property];
    const delta = change.by ?? payload;
    if (typeof current === 'number' && typeof delta === 'number') {
      const bounds = typeof fixed === 'function' ? fixed(range) : fixed;
      return {
        kind: 'state',
        state: { [property]: within(current + delta, bounds) },
        startedFrom: property,
      };
    }
    return change.fallback === undefined
      ? { kind: 'not-known', property }
      : stated({ [change.fallback]: payload });
  };

const COMMAND_STATES: ReadonlyMap<string, StateRow> = new Map<string, StateRow>(
  [
    ['AdjustBrightness', relative('brightness', PERCENT)],
    [
      'AdjustPercentage',
      relative('percentage', PERCENT, { fallback: 'percentageDelta' }),
    ],
    [
      'AdjustTargetTemperature',
      relative('thermostatSetPoint', SETPOINT, {
        fallback: 'targetSetpointDelta',
      }),
    ],
    ['AdjustVolume', relative('volume', PERCENT, { fallback: 'volumeDelta' })],
    [
      'AdjustRangeValue',
      relative('rangeValue', rangeBounds, {
        fallback: 'rangeValueDelta',
      }),
    ],
    [
      'DecreaseColorTemperature',
      relative('colorTemperature', KELVIN, { by: -KELVIN_STEP }),
    ],
    [
      'IncreaseColorTemperature',
      relative('colorTemperature', KELVIN, { by: KELVIN_STEP }),
    ],
    ['Lock', () => stated({ lock: 'LOCKED' })],
    ['SetBrightness', as('brightness')],
    [
      'SetColor',
      (payload) => {
        const color = payload as Readonly<Record<string, unknown>>;
        return stated({
          colorHue: color.hue,
          colorSaturation: color.saturation,
          colorBrightness: color.brightness,
        });
      },
    ],
    ['SetColorTemperature', as('colorTemperature')],
    ['SelectInput', as('input')],
    ['SetMode', as('mode')],
    ['SetMute', as('mute')],
    ['SetPercentage', as('percentage')],
    ['SetRangeValue', rangeValue],
    ['SetTargetTemperature', as('thermostatSetPoint')],
    ['SetThermostatMode', thermostatMode],
    ['SetVolume', as('volume')],
    ['TurnOff', as('power')],
    ['TurnOn', as('power')],
    ['Unlock', () => stated({ lock: 'UNLOCKED' })],
  ],
);

/**
 * Commands that report no state: media and channel controls, and scenes
 * (Activate, Deactivate), which have no state property.
 */
const STATELESS_COMMANDS: readonly string[] = [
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
];

/**
 * The name a command matches by. The original compared with `==`, so an
 * object whose string form is a command name (such as ["TurnOn"]) matched
 * too; numbers, booleans, null and undefined never equal a command name.
 */
function looseName(command: unknown): string | undefined {
  if (typeof command === 'string') return command;
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- the string form is what `==` compared
  if (typeof command === 'object' && command !== null) return String(command);
  return undefined;
}

/**
 * What a state node reports for a command-node message, given the device's
 * known state (for relative commands). The stateless list
 * is matched strictly (it was an indexOf), the state rows loosely (they
 * were `==`). A row reads the payload without checks: SetColor with no
 * payload object throws, as before.
 */
export function commandToState(
  command: unknown,
  payload: unknown,
  known: KnownState = {},
  range?: RangeLimits,
): CommandState {
  // "on: Restore the previous mode of the device" (Google's
  // TemperatureSetting). Alexa has no ON mode, so neither can be told it.
  if (looseName(command) === 'SetThermostatMode' && payload === 'ON') {
    return { kind: 'previous-mode' };
  }
  const rows: ReadonlyMap<unknown, StateRow> = COMMAND_STATES;
  const row = rows.get(looseName(command));
  if (row !== undefined) return row(payload, known, range);
  const stateless: readonly unknown[] = STATELESS_COMMANDS;
  if (stateless.includes(command)) {
    return { kind: 'stateless' };
  }
  return command ? { kind: 'unknown' } : { kind: 'none' };
}
