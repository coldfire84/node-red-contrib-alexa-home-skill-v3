/**
 * Sends devices' known state to the service, paced: one device's message
 * at a time, SNAPSHOT_GAP_MS apart, after one random wait of up to
 * RECOVERY_JITTER_MS. It is the one way state is recovered: the full
 * snapshot after each connect (the service may have missed changes, or
 * restarted) and the catch-up once the service is available again are the
 * same drain of one pending set of devices. A new reason to send adds
 * devices to the set rather than starting over, and a device leaves the
 * set only when the drain reaches it, so a drain that is stopped (the
 * connection or the service went) goes on from the same set next time.
 * The wait spreads every add-in's recovery after a broker restart or a
 * service deploy; the pacing keeps one add-in from flooding the service.
 * A property whose live value was sent since the mask was last reset is
 * left out (the device's other properties are still sent): the drain never
 * sends an older value after a newer one. Only known values are sent: the
 * *Delta changes are not state (device-state.ts), and of those only the ones
 * the session replays (see SnapshotDependencies.replays), or for a Send
 * now, every value a flow reported (SnapshotDependencies.resends).
 */
import type { StateUpdate } from '../model.js';
import type { Clock, Logger } from '../ports.js';

import type { DeviceStates, SampledValue } from './device-state.js';
import { snapshotState } from './snapshot.js';

/** The gap between two snapshot messages: at most 20 a second. */
export const SNAPSHOT_GAP_MS = 50;

/** The longest random wait before a drain starts. */
export const RECOVERY_JITTER_MS = 30_000;

/**
 * The shortest time from a drain's first message to a drain the user asks
 * for (Send now): no more often than reconnects can already send, so the
 * same as RECOVERY_JITTER_MS. A drain that sends nothing starts none.
 */
export const SEND_NOW_COOLDOWN_MS = 30_000;

/**
 * How long a drain waits before it starts: RECOVERY_WAIT, a random time of
 * up to RECOVERY_JITTER_MS, spreads the add-ins that recover together and
 * sends what the session replays; NO_WAIT is for one user's click (Send
 * now) and sends every value a flow reported.
 */
export const RECOVERY_WAIT = 'recovery';
export const NO_WAIT = 'none';
type DrainWait = typeof RECOVERY_WAIT | typeof NO_WAIT;

export interface SnapshotSender {
  /**
   * The connection went: stops the drain and forgets what was sent live on
   * it. Tracking starts again here, not at the next CONNACK: mqtt reports
   * itself connected, and sends what it held, before it emits connect, so a
   * live message can go out on the new connection before the session hears
   * of it.
   */
  disconnected(): void;
  /** Adds devices to the pending set; each is in it once. */
  add(devices: Iterable<string>): void;
  /**
   * Starts the drain after the wait, unless it is waiting or running
   * already (it then takes the added devices in turn).
   */
  arm(wait: DrainWait): void;
  /** Whether a drain is waiting or running. */
  isBusy(): boolean;
  /** Whether a drain waits to start (the random wait): nothing sent yet. */
  isWaiting(): boolean;
  /** How many devices are pending. */
  pendingCount(): number;
  /** The pending devices a drain of this kind would send, in order. */
  sendable(wait: DrainWait): string[];
  /**
   * When the last drain that sent anything sent its first message (clock
   * milliseconds), kept when the drain is stopped; -Infinity before any.
   */
  firstSentAt(): number;
  /** Stops the wait or the drain; the pending devices stay pending. */
  cancel(): void;
  /** Forgets what was sent live, so the drain sends it too. */
  resetLive(): void;
  /** Stops and forgets the pending devices (the session ends). */
  clear(): void;
  /**
   * A live state message with these properties is sent for the device.
   * Noted only while connected: one dropped while disconnected never went
   * out, so the drain still sends its newer value.
   */
  liveSent(endpointId: string, properties: readonly string[]): void;
}

const COLOUR_MODE = [
  'colorHue',
  'colorSaturation',
  'colorBrightness',
  'colorTemperature',
];

/** The property a change (a *Delta property) changes. */
const CHANGED_BY: Readonly<Record<string, string>> = {
  percentageDelta: 'percentage',
  rangeValueDelta: 'rangeValue',
  targetSetpointDelta: 'thermostatSetPoint',
  volumeDelta: 'volume',
};

/**
 * The snapshot properties a live message makes stale: the ones it sent,
 * the property a change changes, and the whole colour mode (a colour or a
 * colour temperature) when it sent either.
 */
function staleAfter(properties: Iterable<string>): Set<string> {
  const stale = new Set<string>();
  for (const name of properties) {
    stale.add(CHANGED_BY[name] ?? name);
    if (COLOUR_MODE.includes(name)) {
      for (const colour of COLOUR_MODE) stale.add(colour);
    }
  }
  return stale;
}

/**
 * The device's known state without what live messages have sent since the
 * snapshot started; empty when nothing is left.
 */
function sendableState(
  { states }: SnapshotDependencies,
  live: Pick<ReturnType<typeof createLiveLog>, 'since'>,
  endpointId: string,
  isSent: ValueRule,
): Record<string, unknown> {
  const known = Object.entries(states.deviceState(endpointId) ?? {}).filter(
    ([name, sample]) => isSent(endpointId, name, sample),
  );
  const stale = staleAfter(live.since(endpointId));
  return Object.fromEntries(
    Object.entries(snapshotState(Object.fromEntries(known))).filter(
      ([name]) => !stale.has(name),
    ),
  );
}

/** The device's snapshot message, or undefined when nothing is left. */
function snapshotOf(
  dependencies: SnapshotDependencies,
  live: Pick<ReturnType<typeof createLiveLog>, 'since'>,
  endpointId: string,
  isSent: ValueRule,
): StateUpdate | undefined {
  const state = sendableState(dependencies, live, endpointId, isSent);
  if (Object.keys(state).length === 0) return undefined;
  return { messageId: dependencies.newId(), endpointId, state };
}

/** The properties sent live for each device since the mask was reset. */
function createLiveLog() {
  let live = new Map<string, Set<string>>();
  return {
    reset: (): void => {
      live = new Map();
    },
    add: (endpointId: string, properties: readonly string[]): void => {
      const names = live.get(endpointId) ?? new Set<string>();
      for (const name of properties) names.add(name);
      live.set(endpointId, names);
    },
    since: (endpointId: string): ReadonlySet<string> =>
      live.get(endpointId) ?? new Set<string>(),
  };
}

/**
 * Takes pending devices, in order, until one has something to send: its
 * update, or undefined when none is left. A device leaves the set here.
 */
function takeNext(
  pending: Set<string>,
  next: (endpointId: string) => StateUpdate | undefined,
): StateUpdate | undefined {
  for (const endpointId of pending) {
    pending.delete(endpointId);
    const update = next(endpointId);
    if (update) return update;
  }
  return undefined;
}

/** Whether a device's known value is sent. */
type ValueRule = (
  endpointId: string,
  property: string,
  value: SampledValue,
) => boolean;

/** What the snapshot sender needs. */
interface SnapshotDependencies {
  readonly clock: Clock;
  /** Told when a drain starts, sends and ends (change-signal.ts). */
  readonly changed?: (what: 'status') => void;
  readonly log: Logger;
  readonly newId: () => string;
  /** A random number from 0 up to 1, as Math.random gives. */
  readonly random: () => number;
  readonly states: DeviceStates;
  /**
   * Whether a device's known value is sent: a session that took over the
   * store of an earlier one never sends again what that one sent.
   */
  readonly replays: ValueRule;
  /**
   * Whether a Send now sends a known value: every value a flow reported,
   * carried over from a deploy or not, never one restored from the service.
   */
  readonly resends: ValueRule;
  /** Publishes; false when the update was not sent (the device gate). */
  readonly publishState: (update: StateUpdate, deviceName: unknown) => boolean;
  readonly isConnected: () => boolean;
  /** Whether state may be sent now: connected, and the service available. */
  readonly maySend: () => boolean;
}

/** Counts what a drain sends, and notes when it sent its first message. */
function createDrainRecord({
  clock,
  log,
  changed,
}: Pick<SnapshotDependencies, 'clock' | 'log' | 'changed'>) {
  let sent = 0;
  let firstSentAt = Number.NEGATIVE_INFINITY;
  return {
    started: (): void => {
      sent = 0;
      changed?.('status');
    },
    sentOne: (): void => {
      if (sent === 0) firstSentAt = clock.now();
      sent += 1;
      changed?.('status');
    },
    ended: (): void => {
      if (sent > 0)
        log.debug(`Sent the known state of ${String(sent)} device(s)`);
      changed?.('status');
    },
    firstSentAt: (): number => firstSentAt,
  };
}

/** The wait before a drain starts. */
const delayBefore = (wait: DrainWait, random: () => number): number =>
  wait === NO_WAIT ? 0 : Math.round(random() * RECOVERY_JITTER_MS);

/** Whether a device has known state for the drain to send. */
const hasSendable =
  (
    dependencies: SnapshotDependencies,
    live: Pick<ReturnType<typeof createLiveLog>, 'since'>,
    wait: DrainWait,
  ) =>
  (endpointId: string): boolean => {
    const isSent = ruleFor(dependencies, wait);
    return (
      Object.keys(sendableState(dependencies, live, endpointId, isSent))
        .length > 0
    );
  };

/** The values a drain of this kind sends. */
const ruleFor = (
  { replays, resends }: SnapshotDependencies,
  wait: DrainWait,
): ValueRule => (wait === NO_WAIT ? resends : replays);

/** The drain's timer: its random wait, then the gap between messages. */
function createDrainTimer(clock: Clock) {
  let stop: (() => void) | undefined;
  let isWaiting = false;
  return {
    /** Runs `run` after delayMs; isWait marks the wait before a drain. */
    set(delayMs: number, run: () => void, isWait = false): void {
      isWaiting = isWait;
      stop = clock.after(delayMs, () => {
        stop = undefined;
        isWaiting = false;
        run();
      });
    },
    stop(): void {
      stop?.();
      stop = undefined;
      isWaiting = false;
    },
    isBusy: (): boolean => stop !== undefined,
    isWaiting: (): boolean => isWaiting,
  };
}

export function createSnapshotSender(
  dependencies: SnapshotDependencies,
): SnapshotSender {
  const { clock, random, publishState, isConnected, maySend } = dependencies;
  /** In the order added: a Set keeps it, and each device once. */
  const pending = new Set<string>();
  const live = createLiveLog();
  const record = createDrainRecord(dependencies);
  const timer = createDrainTimer(clock);
  let isSent = dependencies.replays; // the rule of the drain waiting or running

  /** Sends the next pending device with a known state, then waits the gap. */
  function next(): void {
    if (!maySend()) return;
    const update = takeNext(pending, (endpointId) =>
      snapshotOf(dependencies, live, endpointId, isSent),
    );
    if (update && publishState(update, update.endpointId)) record.sentOne();
    if (pending.size > 0) timer.set(SNAPSHOT_GAP_MS, next);
    else record.ended();
  }

  return {
    disconnected() {
      timer.stop();
      live.reset();
    },
    add(devices) {
      for (const device of devices) pending.add(device);
    },
    arm(wait) {
      if (timer.isBusy() || pending.size === 0) return;
      isSent = ruleFor(dependencies, wait);
      record.started();
      const delay = delayBefore(wait, random);
      if (delay === 0) next();
      else timer.set(delay, next, true);
    },
    isBusy: timer.isBusy,
    isWaiting: timer.isWaiting,
    pendingCount: () => pending.size,
    sendable: (wait) =>
      [...pending].filter(hasSendable(dependencies, live, wait)),
    firstSentAt: record.firstSentAt,
    cancel: () => {
      timer.stop();
    },
    resetLive: live.reset,
    clear() {
      timer.stop();
      pending.clear();
    },
    liveSent(endpointId, properties) {
      if (isConnected()) live.add(endpointId, properties);
    },
  };
}
