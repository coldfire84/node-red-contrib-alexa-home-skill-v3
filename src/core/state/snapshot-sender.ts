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
 * the session replays (see SnapshotDependencies.replays).
 */
import type { StateUpdate } from '../model.js';
import type { Clock, Logger } from '../ports.js';

import type { DeviceStates, SampledValue } from './device-state.js';
import { snapshotState } from './snapshot.js';

/** The gap between two snapshot messages: at most 20 a second. */
export const SNAPSHOT_GAP_MS = 50;

/** The longest random wait before a drain starts. */
export const RECOVERY_JITTER_MS = 30_000;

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
   * Starts the drain after one random wait, unless it is waiting or
   * running already (it then takes the added devices in turn).
   */
  arm(): void;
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
 * snapshot started, or undefined when nothing is left.
 */
function snapshotOf(
  { states, newId, replays }: SnapshotDependencies,
  live: Pick<ReturnType<typeof createLiveLog>, 'since'>,
  endpointId: string,
): StateUpdate | undefined {
  const known = Object.entries(states.deviceState(endpointId) ?? {}).filter(
    ([name, sample]) => replays(endpointId, name, sample),
  );
  const stale = staleAfter(live.since(endpointId));
  const state = Object.fromEntries(
    Object.entries(snapshotState(Object.fromEntries(known))).filter(
      ([name]) => !stale.has(name),
    ),
  );
  if (Object.keys(state).length === 0) return undefined;
  return { messageId: newId(), endpointId, state };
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

/** What the snapshot sender needs. */
interface SnapshotDependencies {
  readonly clock: Clock;
  readonly log: Logger;
  readonly newId: () => string;
  /** A random number from 0 up to 1, as Math.random gives. */
  readonly random: () => number;
  readonly states: DeviceStates;
  /**
   * Whether a device's known value is sent: a session that took over the
   * store of an earlier one never sends again what that one sent.
   */
  readonly replays: (
    endpointId: string,
    property: string,
    value: SampledValue,
  ) => boolean;
  readonly publishState: (update: StateUpdate, deviceName: unknown) => void;
  readonly isConnected: () => boolean;
  /** Whether state may be sent now: connected, and the service available. */
  readonly maySend: () => boolean;
}

export function createSnapshotSender(
  dependencies: SnapshotDependencies,
): SnapshotSender {
  const { clock, log, random, publishState, isConnected, maySend } =
    dependencies;
  /** In the order added: a Set keeps it, and each device once. */
  const pending = new Set<string>();
  const live = createLiveLog();
  let sent = 0;
  let stopTimer: (() => void) | undefined;

  function cancel(): void {
    stopTimer?.();
    stopTimer = undefined;
  }

  /** Sends the next pending device with a known state, then waits the gap. */
  function next(): void {
    stopTimer = undefined;
    if (!maySend()) return;
    const update = takeNext(pending, (endpointId) =>
      snapshotOf(dependencies, live, endpointId),
    );
    if (update) {
      publishState(update, update.endpointId);
      sent += 1;
    }
    if (pending.size > 0) {
      stopTimer = clock.after(SNAPSHOT_GAP_MS, next);
    } else if (sent > 0) {
      log.debug(`Sent the known state of ${String(sent)} device(s)`);
    }
  }

  return {
    disconnected() {
      cancel();
      live.reset();
    },
    add(devices) {
      for (const device of devices) pending.add(device);
    },
    arm() {
      if (stopTimer !== undefined || pending.size === 0) return;
      sent = 0;
      const wait = Math.round(random() * RECOVERY_JITTER_MS);
      if (wait === 0) next();
      else stopTimer = clock.after(wait, next);
    },
    cancel,
    resetLive: live.reset,
    clear() {
      cancel();
      pending.clear();
    },
    liveSent(endpointId, properties) {
      if (isConnected()) live.add(endpointId, properties);
    },
  };
}
