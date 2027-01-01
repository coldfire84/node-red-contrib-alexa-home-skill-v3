/**
 * The account node's status line: what each connection state shows, and
 * the board that shows the first problem of the account or its members.
 */
import type { ConnectionStatus } from '../model.js';
import type { DeviceDirectory } from '../ports.js';
import { createTakeoverWatch } from '../takeover-watch.js';
import type { SessionMember, SessionDependencies } from './types.js';
import type { Members } from './commands.js';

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

/** The broker refused the subscription for commands; asked again later. */
export const COMMANDS_REFUSED: ConnectionStatus = {
  text: 'refused: subscription for commands',
  shape: 'ring',
  fill: 'red',
};

/** The broker refused the connection; shown until it connects. */
export const refused = (reason: string): ConnectionStatus => ({
  text: `refused: ${reason}`,
  shape: 'ring',
  fill: 'red',
});

/**
 * The status shown on the account's nodes, kept for nodes that come later,
 * and the watch for a connection that keeps being taken over. "Connected"
 * is shown as SERVICE_UNAVAILABLE while the service is down, else as
 * DEVICE_NOT_FOUND on a node whose device is not on the account.
 */
export function createStatusBoard(
  members: Members,
  {
    clock,
    log,
    devices,
  }: Pick<SessionDependencies, 'clock' | 'log' | 'devices'>,
) {
  let current: ConnectionStatus | undefined;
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
    /** The service's availability, shown in place of "connected". */
    serviceDown: (isDown: boolean): void => {
      isServiceDown = isDown;
      if (current === CONNECTED) set(current);
    },
    /** The session ends. */
    clear: (): void => {
      current = undefined;
      notFound.clear();
      watch.stop();
    },
  };
}
