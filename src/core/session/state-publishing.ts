/**
 * Sending state: the per-device window, the gates that hold state back (an
 * unlisted device, the service being unavailable) and the snapshot after
 * each connect.
 */
import {
  UNSUPPORTED_REASON,
  type CommandAck,
  type ConnectPlan,
  type Outbound,
  type PlatformReport,
  type StateUpdate,
} from '../model.js';
import { createAckTiming } from '../ack-timing.js';
import { canonicalEndpointId } from '../device-list-sync.js';
import {
  createDeviceStates,
  type DeviceStates,
  type SampledValue,
} from '../state/device-state.js';
import {
  NO_WAIT,
  RECOVERY_WAIT,
  SEND_NOW_COOLDOWN_MS,
  createSnapshotSender,
  type SnapshotSender,
} from '../state/snapshot-sender.js';
import {
  createStateWindow,
  type StateWindow,
  type StateWindowDependencies,
} from '../state/state-window.js';
import {
  createPlatformAvailability,
  isServing,
  type PlatformStatus,
} from '../platform-availability.js';
import { createSeenCommands } from '../seen-commands.js';
import type { Logger, Transport } from '../ports.js';
import type { SessionStats } from './stats.js';
import type { SendNowResult, SessionDependencies } from './types.js';
import type {
  Members,
  CommandInbound,
  Responder,
  PlatformLink,
} from './commands.js';
import { createAvailabilityReporter } from './availability.js';

/**
 * Encodes and publishes if connected; a dropped message leaves a debug
 * line. A message whose topic cannot be built (a username or device ID
 * that is not one topic level) is logged as an error and not sent.
 * Returns true when the message was published.
 */
function createPublisher(log: Logger, transport: () => Transport | undefined) {
  return (
    encode: () => Outbound,
    what: string,
    trace?: (message: Outbound) => void,
  ): boolean => {
    let message: Outbound;
    try {
      message = encode();
    } catch (error) {
      if (transport()?.connected === true) log.error(error);
      else log.debug(`Not connected: ${what} was not sent`);
      return false;
    }
    trace?.(message);
    const current = transport();
    if (current?.connected) {
      current.publish(message);
      return true;
    }
    log.debug(`Not connected: ${what} on ${message.topic} was not sent`);
    return false;
  };
}

/** The answer to a command that no node supports. */
const unsupportedAck = (
  messageId: string,
  endpointId: unknown,
): CommandAck => ({
  messageId,
  endpointId: String(endpointId),
  success: false,
  reason: UNSUPPORTED_REASON,
});

/**
 * When commands arrived and how long their answers took, told to the
 * account's stats: each answer time, each command routed here, and each
 * left without an answer past the service's wait.
 */
function timingWithStats({
  clock,
  adapter,
  stats,
}: Pick<SessionDependencies, 'clock' | 'adapter'> & {
  readonly stats: SessionStats;
}) {
  const timing = createAckTiming(clock, adapter.ackTimeoutMs, (count) => {
    stats.timedOut(count);
  });
  return {
    answered: (messageId: string, endpointId: unknown): number | undefined => {
      const handledMs = timing.answered(messageId, endpointId);
      if (handledMs !== undefined) stats.answered(handledMs);
      return handledMs;
    },
    received: (messageId: unknown, endpointId: unknown): void => {
      timing.received(messageId, endpointId);
      stats.routed();
    },
    settle: timing.settle,
    stop: timing.stop,
  };
}

/** What the outbox is made with. */
type OutboxOptions = Pick<
  SessionDependencies,
  'adapter' | 'account' | 'log' | 'clock'
> & {
  readonly transport: () => Transport | undefined;
  readonly stats: SessionStats;
};

/** Publishing for a session: only while connected, with a debug trace. */
function createOutbox(options: OutboxOptions) {
  const { adapter, account, log, clock, transport } = options;
  const { answered, received, settle, stop } = timingWithStats(options);
  const publish = createPublisher(log, transport);
  /** Answers a command that no node supports as failed. */
  const fail = ({ messageId, endpointId }: CommandInbound): void => {
    if (typeof messageId !== 'string') return;
    const handledMs = answered(messageId, endpointId);
    publish(
      () =>
        adapter.encodeAck(
          account.username,
          unsupportedAck(messageId, endpointId),
          account.installId,
          handledMs,
        ),
      'the failure response',
    );
  };
  return {
    responder: {
      fail,
      received,
      // Kept across reconnects, for as long as the session.
      seen: createSeenCommands(clock),
    } satisfies Responder,
    /** Returns how late the answer is, when it is later than the service waits. */
    acknowledge: (ack: CommandAck): number | undefined => {
      const handledMs = answered(ack.messageId, ack.endpointId);
      publish(
        () =>
          adapter.encodeAck(
            account.username,
            ack,
            account.installId,
            handledMs,
          ),
        'the response',
      );
      return handledMs !== undefined && handledMs > adapter.ackTimeoutMs
        ? handledMs
        : undefined;
    },
    /** Counts the commands whose answer is overdue (for the sidebar). */
    settleTimeouts: settle,
    /** The session ends: no timer is left running. */
    stopTimers: stop,
    /** Returns true when the update was published. */
    publishState: (update: StateUpdate, deviceName: unknown): boolean =>
      publish(
        () => adapter.encodeState(account.username, update, account.installId),
        'the state update',
        ({ topic, payload }) => {
          log.debug(
            `${String(deviceName)} : sending state update, topic:${topic} message:${payload}`,
          );
        },
      ),
  };
}

/** The session's state window, logging to the account's log. */
function stateWindowFor(
  { clock, log }: Pick<SessionDependencies, 'clock' | 'log'>,
  send: StateWindowDependencies['send'],
): StateWindow {
  return createStateWindow({
    clock,
    send,
    log: (message) => {
      log.debug(message);
    },
    reportError: (error) => {
      log.error(error);
    },
  });
}

/** How often the warning for one held-back device is logged: once a day. */
export const UNLISTED_WARNING_INTERVAL_MS = 86_400_000;
/** The most devices whose last warning is remembered. */
const UNLISTED_WARNINGS_KEPT = 1000;
/** The most such warnings an account logs an hour; the rest go to debug. */
export const UNLISTED_WARNINGS_PER_HOUR = 20;
const MS_PER_HOUR = 3_600_000;

/**
 * Holds back state for a device that the account's current device list
 * lacks (DeviceDirectory.isMissing), with a warning once a day per device
 * (in any spelling of its ID), at most UNLISTED_WARNINGS_PER_HOUR an hour
 * for the account, and a debug line otherwise. Returns true when the
 * update may be sent.
 */
function createStateGate({
  devices,
  clock,
  log,
}: Pick<SessionDependencies, 'devices' | 'clock' | 'log'>) {
  const warnedAt = new Map<string, number>();
  /** The warnings logged in the hour that started at hourStart. */
  let hourStart = Number.NEGATIVE_INFINITY;
  let warnings = 0;
  return (update: StateUpdate, deviceName: unknown): boolean => {
    if (devices?.isMissing(update.endpointId) !== true) return true;
    const message = `State for ${String(deviceName)} (device ${update.endpointId}) was not sent. The device is not on this account. If you have just added it on the service website, open its node and press Refresh device list. Otherwise add the device on the website, or change or delete the node.`;
    const now = clock.now();
    const key = canonicalEndpointId(update.endpointId) ?? update.endpointId;
    const last = warnedAt.get(key);
    if (now - hourStart >= MS_PER_HOUR) {
      hourStart = now;
      warnings = 0;
    }
    if (
      (last !== undefined && now - last < UNLISTED_WARNING_INTERVAL_MS) ||
      warnings >= UNLISTED_WARNINGS_PER_HOUR
    ) {
      log.debug(message);
      return false;
    }
    warnings += 1;
    warnedAt.delete(key);
    warnedAt.set(key, now);
    if (warnedAt.size > UNLISTED_WARNINGS_KEPT) {
      const [oldest] = warnedAt.keys();
      if (oldest !== undefined) warnedAt.delete(oldest);
    }
    log.warn(message);
    return false;
  };
}

/** Logged once when the service goes, and once when it is back. */
const SERVICE_DOWN_WARNING =
  "The service says it is not available, so state updates are held here: each device's latest state is sent once it is back. Commands, if any arrive, are answered as usual.";
const SERVICE_BACK_INFO =
  'The service is available again: the latest state of the devices that changed meanwhile is sent after a short random wait, one device at a time.';

/**
 * Logs the service going and coming back, once each (a reconnect that
 * finds it still down logs nothing new), and tells the nodes' status: down
 * from the first "offline" until the service is known to serve again, also
 * across a reconnect.
 */
function createServiceNotice(
  log: Logger,
  serviceDown: (isDown: boolean) => void,
) {
  let isDown = false;
  return (next: PlatformStatus): void => {
    if (next === 'offline' && !isDown) {
      isDown = true;
      log.warn(SERVICE_DOWN_WARNING);
      serviceDown(true);
    } else if (isServing(next) && isDown) {
      isDown = false;
      log.info(SERVICE_BACK_INFO);
      serviceDown(false);
    }
  };
}

/**
 * What the service's availability does to state. One gate holds live,
 * windowed and recovered state while confirming or offline. The devices
 * whose state changed since the service last said "online" are noted
 * (while unknown or offline), and join the recovery drain whenever the
 * service starts serving again: from confirming or offline to unknown or
 * online, or from unknown to online. A confirmed "online" also resets the
 * live mask, so what was sent while the service's state was unknown does
 * not keep its newer value out of the drain. Going offline stops the drain;
 * its pending devices stay.
 */
function createServiceGate(
  dependencies: Pick<SessionDependencies, 'clock' | 'log'>,
  links: {
    readonly snapshot: SnapshotSender;
    /** Whether the connection's command subscription is granted. */
    readonly isAnnounced: () => boolean;
    readonly serviceDown: (isDown: boolean) => void;
    /**
     * Drops the changes still merging in the state window; returns their
     * devices. Called when the service stops serving (confirming or
     * offline): flushed after it returns, a change could be older than a
     * value held meanwhile, so the drain sends those devices instead.
     */
    readonly dropQueued: () => Iterable<string>;
  },
) {
  const { clock, log } = dependencies;
  const { snapshot } = links;
  const changed = new Set<string>();
  const notice = createServiceNotice(log, links.serviceDown);
  const platform = createPlatformAvailability({
    clock,
    changed: (previous, next) => {
      // Going offline also starts a fresh live mask: a property sent before
      // the outage and changed during it must be recovered, whichever way
      // the service comes back (an "online", or a cleared record).
      if (next === 'offline') {
        snapshot.cancel();
        snapshot.resetLive();
      }
      const isConfirmed = next === 'online' && previous !== 'online';
      if (isConfirmed || (isServing(next) && !isServing(previous))) {
        snapshot.add(changed);
        if (isConfirmed) {
          changed.clear();
          snapshot.resetLive();
        }
        if (links.isAnnounced()) snapshot.arm(RECOVERY_WAIT);
      }
      if (isServing(previous) && !isServing(next)) {
        snapshot.add(links.dropQueued());
      }
      notice(next);
    },
  });
  return {
    platform,
    isHeld: (): boolean => !isServing(platform.status),
    /** A device's state changed: noted unless the service is online. */
    changed: (endpointId: string): void => {
      if (platform.status !== 'online') changed.add(endpointId);
    },
    link: {
      subscribed: (isGranted: boolean): void => {
        if (!isGranted) {
          log.debug(
            "The service's availability cannot be read (no subscription for it): it counts as available, and state is sent as usual",
          );
        }
        platform.subscribed(isGranted);
      },
      reported: (report: PlatformReport): void => {
        platform.received(report);
      },
    } satisfies PlatformLink,
  };
}

/**
 * Live state: held while the service is not known to serve; the drain
 * leaves out the properties sent live, once they pass the device list.
 */
function livePublisher({
  log,
  service,
  mayPublish,
  snapshot,
  outbox,
  markSent,
}: {
  readonly log: Logger;
  readonly service: ReturnType<typeof createServiceGate>;
  readonly mayPublish: ReturnType<typeof createStateGate>;
  readonly snapshot: SnapshotSender;
  readonly outbox: ReturnType<typeof createOutbox>;
  readonly markSent: (update: StateUpdate) => void;
}) {
  return (update: StateUpdate, deviceName: unknown): void => {
    service.changed(update.endpointId);
    if (service.isHeld()) {
      log.debug(
        `${String(deviceName)} : the service is not available, so the state update is held`,
      );
      return;
    }
    if (!mayPublish(update, deviceName)) return;
    const properties = Object.keys(update.state);
    snapshot.liveSent(update.endpointId, properties);
    if (outbox.publishState(update, deviceName)) markSent(update);
  };
}

/**
 * Holds an update before it enters the state window while the service is
 * not known to serve: its absolute values are kept as known state and the
 * device is noted for the recovery drain, but nothing is queued to send. A
 * window flushing after the service returns would otherwise send a change
 * (a *Delta) made while held, or absolute state ahead of the drain's wait.
 * Returns true when the update was held.
 */
function entryHold({
  clock,
  log,
  service,
  states,
}: Pick<SessionDependencies, 'clock' | 'log'> & {
  readonly service: ReturnType<typeof createServiceGate>;
  readonly states: DeviceStates;
}) {
  return (update: StateUpdate, deviceName: unknown): boolean => {
    if (!service.isHeld()) return false;
    service.changed(update.endpointId);
    states.recordState(update.endpointId, update.state, clock.now());
    log.debug(
      `${String(deviceName)} : the service is not available, so the state update is held`,
    );
    return true;
  };
}

/** Recovered state, unless the device list says it is gone; noted as sent. */
function recoveredPublisher({
  mayPublish,
  outbox,
  markSent,
}: {
  readonly mayPublish: ReturnType<typeof createStateGate>;
  readonly outbox: ReturnType<typeof createOutbox>;
  readonly markSent: (update: StateUpdate) => void;
}) {
  return (update: StateUpdate, name: unknown): boolean => {
    const isSent =
      mayPublish(update, name) && outbox.publishState(update, name);
    if (isSent) markSent(update);
    return isSent;
  };
}

/**
 * Which known values the snapshot sends: those recorded by this session,
 * and of those carried over from a deploy, the ones still unsent or first
 * sent by this session. What the session before a deploy sent is never
 * sent again, on any connect, so it cannot overwrite a newer report from
 * elsewhere.
 */
function createReplayRule(states: DeviceStates) {
  /** The values recorded before this session: carried over from a deploy. */
  const carriedOver = states.recordings();
  /** The carried-over values this session sent, by device and property. */
  const sentHere = new Set<string>();
  const keyOf = (endpointId: string, property: string, recorded: number) =>
    JSON.stringify([
      canonicalEndpointId(endpointId) ?? endpointId,
      property,
      recorded,
    ]);
  return {
    /** The update went to the service: its values are marked sent. */
    markSent: (update: StateUpdate): void => {
      const { endpointId } = update;
      for (const name of states.markSent(endpointId, update.state)) {
        const sample = states.deviceState(endpointId)?.[name];
        if (sample !== undefined && sample.recorded <= carriedOver) {
          sentHere.add(keyOf(endpointId, name, sample.recorded));
        }
      }
    },
    replays: (
      endpointId: string,
      property: string,
      sample: SampledValue,
    ): boolean =>
      sample.isUnsent ||
      sample.recorded > carriedOver ||
      sentHere.has(keyOf(endpointId, property, sample.recorded)),
    /** Send now: every value a flow reported, never a restored one. */
    resends: (
      _endpointId: string,
      _property: string,
      sample: SampledValue,
    ): boolean => sample.source === 'flow',
  };
}

const NOT_CONNECTED: SendNowResult = { ok: false, reason: 'not-connected' };
const SERVICE_HELD: SendNowResult = {
  ok: false,
  reason: 'service-unavailable',
};

/**
 * Send now: a drain for every device with a node here, without the random
 * wait, of every value a flow reported (carried over from a deploy or not;
 * never one restored from the service). While a drain runs, nothing
 * changes; a recovery drain still in its random wait is started at once,
 * as a Send now. Within SEND_NOW_COOLDOWN_MS of the first message of the
 * last drain that sent anything it is too soon, even if that drain was
 * stopped. Devices the current list lacks do not count.
 */
function createSendNow(
  { clock, devices }: Pick<SessionDependencies, 'clock' | 'devices'>,
  members: Members,
  sending: {
    readonly snapshot: SnapshotSender;
    /** Connected, with the command subscription granted. */
    readonly isReady: () => boolean;
    readonly service: { readonly isHeld: () => boolean };
  },
) {
  const { snapshot } = sending;
  return (): SendNowResult => {
    if (!sending.isReady()) return NOT_CONNECTED;
    if (sending.service.isHeld()) return SERVICE_HELD;
    if (snapshot.isBusy() && !snapshot.isWaiting()) {
      return { ok: true, sending: true, devices: snapshot.pendingCount() };
    }
    const retryInMs =
      snapshot.firstSentAt() + SEND_NOW_COOLDOWN_MS - clock.now();
    if (retryInMs > 0) return { ok: false, reason: 'too-soon', retryInMs };
    snapshot.cancel();
    snapshot.resetLive();
    snapshot.add(members.allDevices());
    const count = snapshot
      .sendable(NO_WAIT)
      .filter((endpointId) => devices?.isMissing(endpointId) !== true).length;
    if (count === 0) return { ok: true, sending: false, devices: 0 };
    snapshot.arm(NO_WAIT);
    return { ok: true, sending: true, devices: count };
  };
}

/**
 * State to the service: live and windowed state through the service gate
 * and the device list, and the recovery drain after a connect or the
 * service's return.
 */
function createStateSending(
  dependencies: SessionDependencies,
  link: {
    readonly members: Members;
    readonly transport: () => Transport | undefined;
    readonly outbox: ReturnType<typeof createOutbox>;
    /** Whether the status shows the service as unavailable. */
    readonly serviceDown: (isDown: boolean) => void;
    readonly dropQueued: () => Iterable<string>;
  },
) {
  const { outbox } = link;
  const states = dependencies.states ?? createDeviceStates();
  const { markSent, replays, resends } = createReplayRule(states);
  const mayPublish = createStateGate(dependencies);
  const isConnected = (): boolean => link.transport()?.connected === true;
  /** Whether this connection's command subscription is granted. */
  let isAnnounced = false;
  const snapshot = createSnapshotSender({
    ...dependencies,
    states,
    replays,
    resends,
    publishState: recoveredPublisher({ mayPublish, outbox, markSent }),
    isConnected,
    maySend: () => isConnected() && !service.isHeld(),
  });
  const service = createServiceGate(dependencies, {
    snapshot,
    isAnnounced: () => isAnnounced,
    serviceDown: link.serviceDown,
    dropQueued: link.dropQueued,
  });
  const parts = { service, mayPublish, snapshot, outbox, states, markSent };
  return {
    states,
    service,
    holds: entryHold({ ...dependencies, ...parts }),
    publishState: livePublisher({ ...dependencies, ...parts }),
    /** A CONNACK: nothing is recovered until the service is confirmed. */
    connecting: (): void => {
      isAnnounced = false;
      snapshot.cancel();
      service.platform.connecting();
    },
    /**
     * The command subscription is granted: every device with a node here
     * joins the drain, which starts once the service is known to serve.
     */
    announced: (): void => {
      isAnnounced = true;
      snapshot.add(link.members.allDevices());
      if (!service.isHeld()) snapshot.arm(RECOVERY_WAIT);
    },
    disconnected: (): void => {
      isAnnounced = false;
      snapshot.disconnected();
      service.platform.disconnected();
    },
    finish: (): void => {
      snapshot.clear();
      service.platform.stop();
    },
    snapshot,
    /** Connected, with the command subscription granted. */
    isReady: (): boolean => isConnected() && isAnnounced,
  };
}

/** What publishing needs of the rest of the session. */
interface PublishingLink {
  readonly plan: ConnectPlan;
  readonly members: Members;
  readonly transport: () => Transport | undefined;
  readonly serviceDown: (isDown: boolean) => void;
  /** A device list arrived: the nodes' status is shown again. */
  readonly listChanged: () => void;
  readonly stats: SessionStats;
}

/** Everything the session publishes: acknowledgements, state, availability. */
export function createPublishing(
  dependencies: SessionDependencies,
  link: PublishingLink,
) {
  const outbox = createOutbox({ ...dependencies, ...link });
  const sending = createStateSending(dependencies, {
    ...link,
    outbox,
    dropQueued: () => window.dropPending(),
  });
  const window = stateWindowFor(dependencies, sending.publishState);
  const availability = createAvailabilityReporter({ ...dependencies, ...link });
  /** The session ends: drops pending state and clears availability. */
  const finish = (current: Transport | undefined): void => {
    window.stopReporting();
    outbox.stopTimers();
    sending.finish();
    outbox.responder.seen.stop();
    availability.end(current);
  };
  /**
   * A new connection: nothing is sent until it is announced, the device
   * list counts as current only once the service confirms it, and the
   * service's availability is confirmed again.
   */
  const announcing = (): void => {
    availability.announcing();
    dependencies.devices?.disconnected();
    sending.connecting();
  };
  /**
   * A connection's command subscriptions are granted: availability first,
   * then the full known state of every device with a node here.
   */
  const announce = (): void => {
    availability.connected();
    sending.announced();
  };
  return {
    ...outbox,
    ...window,
    reportState: (update: StateUpdate, deviceName: unknown): void => {
      if (!sending.holds(update, deviceName)) {
        window.reportState(update, deviceName);
      }
    },
    publishState: sending.publishState,
    /**
     * A device list arrived: the known state follows it, and the changes
     * still merging in the state window lose what it made out of date.
     */
    applyDeviceList: (devices: unknown): void => {
      window.dropOutdated(sending.states.applyList(devices));
      link.listChanged();
    },
    availability,
    states: sending.states,
    sendNow: createSendNow(dependencies, link.members, sending),
    isSending: (): boolean => sending.snapshot.isBusy(),
    finish,
    announcing,
    announce,
    platform: sending.service.link,
    disconnected: (): void => {
      sending.disconnected();
      dependencies.devices?.disconnected();
    },
  };
}
