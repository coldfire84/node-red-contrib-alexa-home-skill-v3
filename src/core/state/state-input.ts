/**
 * What the state node does with an input message: turn a command node's
 * output into state, mark flow messages as acknowledged, drop a repeat of
 * the last payload this node instance accepted, check the state against the
 * property rules (validate.ts) and queue it for the state reporter, or warn why not.
 * Mutates the message the way the original did (payload, acknowledge, mute).
 */
import { unsupportedProperties } from './capabilities.js';
import {
  commandToState,
  type KnownState,
  type RangeLimits,
} from './command-to-state.js';
import { DELTA_PROPERTIES } from './device-state.js';
import { checkState, unknownPropertyHint } from './validate.js';

/** `value.hasOwnProperty(key)`: throws for null and undefined, as before. */
const hasOwn = (value: unknown, key: string): boolean =>
  Object.hasOwn(value as object, key);

/**
 * Where the node remembers the last payload it accepted (as JSON), to drop
 * a repeat. It belongs to this instance of the node: kept in memory, never
 * in Node-RED's context. The account's known state outlives a redeploy,
 * but this memory does not, so a repeat from before a redeploy is never
 * taken for one now: the reading is reported again.
 */
export interface StateMemory {
  get(key: 'lastPayload'): unknown;
  set(key: 'lastPayload', value: unknown): void;
}

/** A StateMemory for one node instance. */
export function createStateMemory(): StateMemory {
  const values = new Map<string, unknown>();
  return {
    get: (key) => values.get(key),
    set: (key, value) => {
      values.set(key, value);
    },
  };
}

export interface StateInputDependencies {
  /** The node's name, as it starts each log line. */
  readonly name: unknown;
  readonly device: unknown;
  readonly memory: StateMemory;
  /** The device's known property values, for relative commands. */
  readonly known: () => KnownState;
  /**
   * Whether a known value is the service's stored one (restored after a
   * start) rather than one the flow reported.
   */
  readonly isRestored?: (property: string) => boolean;
  readonly log: (message: string) => void;
  readonly warn: (message: string) => void;
  /**
   * Warns about a property the first time, logs it at debug level after
   * that (see createWarnOnce).
   */
  readonly warnOnce: (property: string, message: string) => void;
  /** The device's capabilities, or undefined while they are not known. */
  readonly capabilities: () => readonly string[] | undefined;
  /** A range device's limits, or undefined while they are not known. */
  readonly range?: () => RangeLimits | undefined;
  readonly newId: () => string;
  /** Queues a valid, acknowledged update. */
  readonly queue: (update: {
    readonly messageId: string;
    readonly endpointId: unknown;
    readonly payload: unknown;
  }) => void;
}

type Message = Record<string, unknown>;

/** Deltas are sent even when they repeat. */
const DELTAS = [...DELTA_PROPERTIES];

/** Applies a command node's output; true when there is no state to send. */
function applyCommand(message: Message, deps: StateInputDependencies): boolean {
  const prefix = `${String(deps.name)} state node: `;
  const reading = commandToState(
    message.command,
    message.payload,
    deps.known(),
    deps.range?.(),
  );
  if (reading.kind === 'state') {
    message.payload = { state: reading.state };
    const from = reading.startedFrom;
    if (from !== undefined && deps.isRestored?.(from) === true) {
      // No value: readings stay out of the log.
      deps.log(
        `${prefix}${String(message.command)} starting from the service's stored ${from}: the flow has not reported it since Node-RED started.`,
      );
    }
  } else if (reading.kind === 'stateless') {
    deps.log(
      `${prefix}'stateless' command received, dropping message (expected for specific commands).`,
    );
    return true;
  } else if (reading.kind === 'not-known') {
    deps.log(
      `${prefix}${String(message.command)} not reported: the device's current ${reading.property} is not known yet. Send the device's state to this node to report it.`,
    );
    return true;
  } else if (reading.kind === 'previous-mode') {
    deps.warnOnce(
      'SetThermostatMode ON',
      `${prefix}SetThermostatMode ON is not reported. Google sends ON to restore the device's previous mode, and this node does not know which mode that is. Send the mode the device is in now, for example { "thermostatMode": "HEAT" }.`,
    );
    return true;
  } else if (reading.kind === 'unknown') {
    deps.warn(
      `${prefix}message object includes unexpected or invalid msg.command, please remove this from payload: ${String(message.command)}`,
    );
  }
  return false;
}

/** Whether the payload repeats the last one the node accepted. */
function isRepeat(
  message: Message,
  { memory }: StateInputDependencies,
): boolean {
  const isRepeatCandidate =
    !hasOwn(message, 'command') &&
    Boolean(memory.get('lastPayload')) &&
    hasOwn(message.payload, 'state');
  return (
    isRepeatCandidate &&
    memory.get('lastPayload') === JSON.stringify(message.payload) &&
    !DELTAS.some((delta) =>
      hasOwn((message.payload as { readonly state: unknown }).state, delta),
    )
  );
}

/** "ON" and "OFF" for mute are sent as true and false. */
function muteAsBoolean(state: Record<string, unknown>): void {
  if (state.mute === 'ON') state.mute = true;
  else if (state.mute === 'OFF') state.mute = false;
}

/** Checks the state; warns and returns false when it cannot be sent. */
function isSendable(
  state: Readonly<Record<string, unknown>>,
  prefix: string,
  deps: StateInputDependencies,
): boolean {
  const { problems, unknown } = checkState(state);
  const hints = unknown.map(unknownPropertyHint);
  if (problems.length > 0) {
    deps.warn(
      `${prefix}msg.payload.state not valid, not sent: ${[...problems, ...hints].join(' ')}`,
    );
    return false;
  }
  for (const name of unknown) {
    deps.warnOnce(name, `${prefix}${unknownPropertyHint(name)}`);
  }
  warnUnsupported(state, prefix, deps);
  return true;
}

/**
 * Warns about state properties the device's capabilities do not cover:
 * the service keeps them but never reports them. What is sent is not
 * changed. Nothing is checked while the capabilities are not known.
 */
function warnUnsupported(
  state: Readonly<Record<string, unknown>>,
  prefix: string,
  deps: StateInputDependencies,
): void {
  const capabilities = deps.capabilities();
  if (capabilities === undefined) return;
  // Names that are not state properties were warned about already.
  const names = Object.keys(state);
  const has =
    capabilities.length === 0 ? 'no capabilities' : capabilities.join(', ');
  for (const { property, neededOneOf } of unsupportedProperties(
    names,
    capabilities,
  )) {
    deps.warnOnce(
      property,
      `${prefix}${property} is sent, but Alexa and Google are not told about it: the device has ${has}, and ${property} needs ${neededOneOf.join(' or ')}. Add the capability to the device, or stop sending ${property}.`,
    );
  }
}

/**
 * A warnOnce for one node: the first message about each property is a
 * warning, later ones go to the debug log, so a flow that sends the same
 * state every few seconds does not fill the log.
 */
export function createWarnOnce(
  warn: (message: string) => void,
  log: (message: string) => void,
): (property: string, message: string) => void {
  const warned = new Set<string>();
  return (property, message) => {
    if (warned.has(property)) {
      log(message);
      return;
    }
    warned.add(property);
    warn(message);
  };
}

/** Checks and queues the state; true when it was queued. */
function checkAndQueue(
  message: Message,
  deps: StateInputDependencies,
): boolean {
  const prefix = `${String(deps.name)} state node: `;
  const state = (message.payload as { readonly state: Record<string, unknown> })
    .state;
  if (!isSendable(state, prefix, deps)) return false;
  muteAsBoolean(state);
  // Loose on purpose: unchanged from the original add-in.
  // eslint-disable-next-line sonarjs/no-redundant-boolean -- `== true` also accepts 1 and "1", as before
  const isAcknowledged = message.acknowledge == true;
  if (isAcknowledged) {
    deps.queue({
      messageId: deps.newId(),
      endpointId: deps.device,
      payload: message.payload,
    });
    return true;
  }
  deps.warn(`${prefix}state not sent: msg.acknowledge is not true.`);
  return false;
}

/** Queues the state; remembers the payload only when it was accepted. */
function queueAndRemember(
  message: Message,
  deps: StateInputDependencies,
): void {
  // As received: checking turns "ON" and "OFF" for mute into booleans.
  const sample = JSON.stringify(message.payload);
  if (checkAndQueue(message, deps)) deps.memory.set('lastPayload', sample);
}

/** Handles one input message. Throws where the original threw. */
export function handleStateInput(
  message: Message,
  deps: StateInputDependencies,
): void {
  const prefix = `${String(deps.name)} state node: `;
  const isStateless = applyCommand(message, deps);
  if (!hasOwn(message, 'command')) message.acknowledge = true;
  if (isStateless) return;
  const isDuplicate = isRepeat(message, deps);
  if (
    hasOwn(message, 'payload') &&
    hasOwn(message.payload, 'state') &&
    hasOwn(message, 'acknowledge') &&
    !isDuplicate
  ) {
    queueAndRemember(message, deps);
  } else if (!hasOwn(message, 'payload')) {
    deps.warn(`${prefix}msg.payload missing!`);
  } else if (!hasOwn(message.payload, 'state')) {
    deps.warn(`${prefix}msg.payload missing state element!`);
  } else if (!hasOwn(message, 'acknowledge')) {
    deps.warn(`${prefix}message missing msg.acknowledge`);
  }
  // Otherwise a repeat of the last payload: dropped without a word.
}
