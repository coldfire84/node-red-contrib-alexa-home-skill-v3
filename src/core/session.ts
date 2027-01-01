/**
 * One account's MQTT session: the connection, the nodes that use it, and
 * the routing of commands to the command nodes for each device. Pure: the
 * transport, the protocol and the log come in through ports.
 */
import type { ConnectPlan } from './model.js';
import type { DeviceDirectory, Transport } from './ports.js';
import type {
  AccountSession,
  SessionDependencies,
  SessionOverview,
} from './session/types.js';
import type { DeviceStates } from './state/device-state.js';
import { summariseStates } from './state/state-summary.js';
import { createMembers, type Members } from './session/commands.js';
import {
  createRefusalNote,
  startTransport,
  createClosing,
} from './session/connection.js';
import { createStatusBoard, missingMembers } from './session/status.js';
import { createPublishing } from './session/state-publishing.js';
import {
  createSessionStats,
  watchStats,
  type SessionStats,
} from './session/stats.js';

export type {
  AccountSession,
  SessionDependencies,
  SessionMember,
} from './session/types.js';
export { AVAILABILITY_SETTLE_MS } from './session/availability.js';
export {
  SHUTDOWN_WAIT_MS,
  SUBSCRIBE_RETRY_MAX_MS,
  SUBSCRIBE_RETRY_MS,
} from './session/connection.js';
export {
  UNLISTED_WARNING_INTERVAL_MS,
  UNLISTED_WARNINGS_PER_HOUR,
} from './session/state-publishing.js';

/**
 * The session's one live transport: opened once no retired client is
 * still closing, and retired when the session ends. A retired transport's
 * events are ignored (`isLive`).
 */
function createLifecycle(
  closing: ReturnType<typeof createClosing>,
  openWith: (isLive: () => boolean) => Transport | undefined,
) {
  let transport: Transport | undefined;
  /** Marks the live transport. */
  let live: object | undefined;
  /** Cancels a start still waiting for a retired client to close. */
  let cancelStart: (() => void) | undefined;
  /** Set while the session is open, connected or not. */
  let isStarted = false;
  return {
    current: (): Transport | undefined => transport,
    isStarted: (): boolean => isStarted,
    start(): void {
      isStarted = true;
      cancelStart = closing.whenIdle(() => {
        cancelStart = undefined;
        const token = {};
        live = token;
        transport = openWith(() => live === token);
      });
    },
    /** Ends the session's use of its transport; returns it to close. */
    retire(): Transport | undefined {
      cancelStart?.();
      cancelStart = undefined;
      const current = transport;
      transport = undefined;
      live = undefined;
      isStarted = false;
      return current;
    },
  };
}

/**
 * The account's device list, telling `changed` after each announcement or
 * lost connection, either of which can change what it says is missing.
 */
function watchDirectory(
  devices: DeviceDirectory,
  changed: () => void,
): DeviceDirectory {
  return {
    announced(revision) {
      devices.announced(revision);
      changed();
    },
    disconnected() {
      devices.disconnected();
      changed();
    },
    isMissing: (endpointId) => devices.isMissing(endpointId),
    isCurrent: () => devices.isCurrent(),
    lacks: (endpointId) => devices.lacks(endpointId),
  };
}

/** The dependencies, with the device list (if any) watched for changes. */
const withWatchedDirectory = (
  given: SessionDependencies,
  changed: () => void,
): SessionDependencies =>
  given.devices === undefined
    ? given
    : { ...given, devices: watchDirectory(given.devices, changed) };

/** What the session's nodes may do with the account's known state. */
const knownState = (
  { recordState, deviceState, forgetState }: DeviceStates,
  applyDeviceList: (devices: unknown) => void,
) => ({
  recordState,
  deviceState,
  forgetState,
  applyDeviceList,
});

/** The session's connection: opened once, retired and closed at the end. */
function createConnection(
  dependencies: SessionDependencies,
  {
    plan,
    members,
    status,
    publishing,
  }: {
    readonly plan: ConnectPlan;
    readonly members: Members;
    readonly status: ReturnType<typeof createStatusBoard>;
    readonly publishing: ReturnType<typeof createPublishing>;
  },
) {
  const closing = createClosing(publishing.finish, dependencies.clock);
  // Kept for the session: a refusal on every reconnect is logged once.
  const othersRefused = createRefusalNote(dependencies.log);
  const lifecycle = createLifecycle(closing, (isLive) =>
    startTransport({
      ...dependencies,
      plan,
      members,
      ...status.links,
      ...publishing.responder,
      reportAvailability: publishing.announce,
      announcing: publishing.announcing,
      disconnected: publishing.disconnected,
      othersRefused,
      platform: publishing.platform,
      isLive,
    }),
  );
  return {
    lifecycle,
    terminate: closing.terminate,
    end: (closed?: () => void): void => {
      const current = lifecycle.retire();
      status.clear();
      closing.end(current, closed);
    },
  };
}

/** What the Devices sidebar reads of the session. */
function overviewOf(
  { lifecycle }: ReturnType<typeof createConnection>,
  status: ReturnType<typeof createStatusBoard>,
  publishing: ReturnType<typeof createPublishing>,
  {
    devices,
    stats,
    members,
  }: {
    readonly devices: DeviceDirectory | undefined;
    readonly stats: SessionStats;
    readonly members: Members;
  },
): SessionOverview {
  publishing.settleTimeouts();
  return {
    // Before a node registers, the session has not started to connect.
    connection: lifecycle.isStarted() ? status.connection() : 'disconnected',
    listCurrent: devices?.isCurrent() ?? false,
    sending: publishing.isSending(),
    kept: summariseStates(publishing.states),
    stats: stats.read(),
    missing: missingMembers(members, devices),
  };
}

/**
 * The session, telling `changed` after each call that can change what the
 * Devices sidebar shows. The change signal gathers them (change-signal.ts).
 */
function signalling(
  session: AccountSession,
  changed: () => void,
): AccountSession {
  type Call<K extends keyof AccountSession> = Parameters<AccountSession[K]>;
  return {
    ...session,
    register: (...args: Call<'register'>) => {
      session.register(...args);
      changed();
    },
    deregister: (...args: Call<'deregister'>) => {
      session.deregister(...args);
      changed();
    },
    recordState: (...args: Call<'recordState'>) => {
      session.recordState(...args);
      changed();
    },
    forgetState: (...args: Call<'forgetState'>) => {
      session.forgetState(...args);
      changed();
    },
    reportState: (...args: Call<'reportState'>) => {
      session.reportState(...args);
      changed();
    },
    publishState: (...args: Call<'publishState'>) => {
      session.publishState(...args);
      changed();
    },
    clearKnownState: () => {
      session.clearKnownState();
      changed();
    },
  };
}

/** What the session is made with once its stats and signal are set. */
type SignalledDependencies = SessionDependencies & {
  readonly stats: SessionStats;
  readonly changed: NonNullable<SessionDependencies['changed']>;
};

/** A device list arrived: the nodes' status, then the Devices sidebar. */
const listSignal =
  (
    status: ReturnType<typeof createStatusBoard>,
    changed: SignalledDependencies['changed'],
  ) =>
  (): void => {
    status.listChanged();
    changed('list');
  };

export function createAccountSession(
  given: SessionDependencies,
): AccountSession {
  const changed = given.changed ?? ((): void => undefined);
  const session = createSession({
    ...given,
    changed,
    stats: watchStats(given.stats ?? createSessionStats(given.clock), () => {
      changed('status');
    }),
  });
  return given.changed === undefined
    ? session
    : signalling(session, () => {
        changed('status');
      });
}

function createSession(given: SignalledDependencies): AccountSession {
  const { stats, changed } = given;
  const members = createMembers();
  const plan = given.adapter.connectPlan(given.account);
  const status = createStatusBoard(members, given);
  const listChanged = listSignal(status, changed);
  const dependencies = withWatchedDirectory(given, listChanged);
  const publishing = createPublishing(dependencies, {
    plan,
    members,
    transport: () => connection.lifecycle.current(),
    serviceDown: status.serviceDown,
    listChanged,
    stats,
  });
  const { availability, states } = publishing;
  const connection = createConnection(dependencies, {
    plan,
    members,
    status,
    publishing,
  });
  const { lifecycle, end } = connection;

  return {
    ...knownState(states, publishing.applyDeviceList),
    register(member) {
      members.add(member);
      // A node that registers again (same ID) must not open a second client.
      if (lifecycle.isStarted()) {
        status.show(member);
        availability.changed();
      } else {
        lifecycle.start();
      }
    },
    deregister(id) {
      if (!members.remove(id)) return;
      if (members.size === 0) end();
      else availability.changed();
    },
    acknowledge: publishing.acknowledge,
    publishState: publishing.publishState,
    reportState: publishing.reportState,
    close(closed) {
      // Connected, connecting or reconnecting: no client keeps running.
      end(closed);
    },
    terminate: connection.terminate,
    overview: () =>
      overviewOf(connection, status, publishing, {
        devices: dependencies.devices,
        stats,
        members,
      }),
    sendNow: publishing.sendNow,
    clearKnownState: states.clear,
  };
}
