/**
 * The account node's status line: what each connection state shows, and
 * the board that shows the first problem of the account or its members.
 */
import type { ConnectionStatus } from '../model.js';
import type { DeviceDirectory } from '../ports.js';
import { createTakeoverWatch } from '../takeover-watch.js';
import type {
  ConnectionWord,
  SessionMember,
  SessionDependencies,
} from './types.js';
import type { Members } from './commands.js';
import type { SessionStats } from './stats.js';

export const NO_HOST: ConnectionStatus = {
  text: 'MQTT host not set',
  shape: 'ring',
  fill: 'red',
};
export const NO_CREDENTIALS: ConnectionStatus = {
  text: 'username or password not set',
  shape: 'ring',
  fill: 'red',
};
export const CONNECTED: ConnectionStatus = {
  text: 'connected',
  shape: 'dot',
  fill: 'green',
};
export const DISCONNECTED: ConnectionStatus = {
  text: 'disconnected',
  shape: 'dot',
  fill: 'red',
};
export const RECONNECTING: ConnectionStatus = {
  text: 'reconnecting',
  shape: 'ring',
  fill: 'red',
};

/**
 * Connected, but the service says it is not available: state is held until
 * it is. Shown in place of "connected".
 */
const SERVICE_UNAVAILABLE: ConnectionStatus = {
  text: 'Service unavailable',
  shape: 'ring',
  fill: 'yellow',
};

/**
 * Connected, but the account's current device list lacks the node's
 * device. Shown in place of "connected" on that node only.
 */
const DEVICE_NOT_FOUND: ConnectionStatus = {
  text: 'device not found',
  shape: 'ring',
  fill: 'yellow',
};

/**
 * Whether a node's own device is missing from a device list known to be
 * current, an empty one included (the sidebar lists the same nodes). A
 * "Device from message" state node has no device of its own;
 * its devices (members with isListed) leave the account's nodes when they
 * leave the list.
 */
const isNotFound = (
  member: SessionMember,
  devices: DeviceDirectory | undefined,
): boolean =>
  member.isListed === undefined &&
  typeof member.device === 'string' &&
  devices?.lacks(member.device) === true;

/** The members whose own device is not on the current list, by ID. */
export const missingMembers = (
  members: Members,
  devices: DeviceDirectory | undefined,
): string[] =>
  [...members.all()]
    .filter((member) => isNotFound(member, devices))
    .map(({ id }) => id)
    .sort((left, right) => left.localeCompare(right));

/**
 * The account's status in one word: no text from the broker (a refusal's
 * reason stays in the status and the log). Undefined: not connected yet.
 */
function connectionWord(
  status: ConnectionStatus | undefined,
  isServiceDown: boolean,
): ConnectionWord {
  if (status === undefined || status === RECONNECTING) return 'connecting';
  if (status === CONNECTED) {
    return isServiceDown ? 'service-unavailable' : 'connected';
  }
  if (status === NO_HOST || status === NO_CREDENTIALS) return 'not-set';
  return status.text.startsWith(REFUSED_PREFIX) ? 'refused' : 'disconnected';
}

/** What a node is shown for the account's status. */
function shownTo(
  member: SessionMember,
  status: ConnectionStatus,
  isServiceDown: boolean,
  devices: DeviceDirectory | undefined,
): ConnectionStatus {
  if (status !== CONNECTED) return status;
  if (isServiceDown) return SERVICE_UNAVAILABLE;
  return isNotFound(member, devices) ? DEVICE_NOT_FOUND : status;
}

/** Starts the text of every refusal. */
const REFUSED_PREFIX = 'refused: ';

/** The broker refused the subscription for commands; asked again later. */
export const COMMANDS_REFUSED: ConnectionStatus = {
  text: `${REFUSED_PREFIX}subscription for commands`,
  shape: 'ring',
  fill: 'red',
};

/** The broker refused the connection; shown until it connects. */
export const refused = (reason: string): ConnectionStatus => ({
  text: `${REFUSED_PREFIX}${reason}`,
  shape: 'ring',
  fill: 'red',
});

/**
 * Tells the stats each change to or from "connected"; a connect after the
 * session's first is a reconnect.
 */
function connectionNotes(
  {
    stats,
    changed,
  }: Pick<SessionDependencies, 'changed'> & {
    readonly stats: SessionStats;
  },
  current: () => ConnectionStatus | undefined,
) {
  let hasConnected = false;
  return (next: ConnectionStatus | undefined): void => {
    changed?.('status');
    const isUp = next === CONNECTED;
    if (isUp === (current() === CONNECTED)) return;
    if (isUp) {
      stats.connected(hasConnected);
      hasConnected = true;
    } else {
      stats.disconnected();
    }
  };
}

/**
 * The status shown on the account's nodes, kept for nodes that come later,
 * and the watch for a connection that keeps being taken over. "Connected"
 * is shown as SERVICE_UNAVAILABLE while the service is down, else as
 * DEVICE_NOT_FOUND on a node whose device is not on the account. Each
 * change to or from "connected" is told to the account's stats.
 */
export function createStatusBoard(
  members: Members,
  {
    clock,
    log,
    devices,
    ...notes
  }: Pick<SessionDependencies, 'clock' | 'log' | 'devices' | 'changed'> & {
    readonly stats: SessionStats;
  },
) {
  let current: ConnectionStatus | undefined;
  const noteChange = connectionNotes(notes, () => current);
  /** While true, "connected" is shown as SERVICE_UNAVAILABLE. */
  let isServiceDown = false;
  /** The members shown DEVICE_NOT_FOUND, by ID. */
  const notFound = new Set<string>();
  const showTo = (member: SessionMember, status: ConnectionStatus): void => {
    const next = shownTo(member, status, isServiceDown, devices);
    if (next === DEVICE_NOT_FOUND) notFound.add(member.id);
    else notFound.delete(member.id);
    member.status(next);
  };
  const set = (status: ConnectionStatus): void => {
    noteChange(status);
    current = status;
    for (const member of members.all()) showTo(member, status);
  };
  const watch = createTakeoverWatch({
    clock,
    log,
    setStatus: set,
    stableStatus: CONNECTED,
  });
  return {
    set,
    watch,
    /** What the connection needs to show its status. */
    links: { setStatus: set, watch },
    show: (member: SessionMember): void => {
      if (current) showTo(member, current);
    },
    /**
     * The device list may have changed: shown again, while connected, on
     * the nodes whose device was found or lost.
     */
    listChanged: (): void => {
      if (current !== CONNECTED || isServiceDown) return;
      for (const member of members.all()) {
        if (isNotFound(member, devices) !== notFound.has(member.id)) {
          showTo(member, current);
        }
      }
    },
    connection: (): ConnectionWord => connectionWord(current, isServiceDown),
    /** The service's availability, shown in place of "connected". */
    serviceDown: (isDown: boolean): void => {
      isServiceDown = isDown;
      if (current === CONNECTED) set(current);
    },
    /** The session ends. */
    clear: (): void => {
      noteChange(undefined);
      current = undefined;
      notFound.clear();
      watch.stop();
    },
  };
}
