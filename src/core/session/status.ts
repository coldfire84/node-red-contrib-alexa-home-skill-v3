/**
 * The account node's status line: what each connection state shows, and
 * the board that shows the first problem of the account or its members.
 */
import type { ConnectionStatus } from '../model.js';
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
 * and the watch for a connection that keeps being taken over.
 */
export function createStatusBoard(
  members: Members,
  { clock, log }: Pick<SessionDependencies, 'clock' | 'log'>,
) {
  let current: ConnectionStatus | undefined;
  /** While true, "connected" is shown as SERVICE_UNAVAILABLE. */
  let isServiceDown = false;
  const shown = (status: ConnectionStatus): ConnectionStatus =>
    status === CONNECTED && isServiceDown ? SERVICE_UNAVAILABLE : status;
  const set = (status: ConnectionStatus): void => {
    current = status;
    for (const member of members.all()) member.status(shown(status));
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
      if (current) member.status(shown(current));
    },
    /** The service's availability, shown in place of "connected". */
    serviceDown: (isDown: boolean): void => {
      isServiceDown = isDown;
      if (current === CONNECTED) set(current);
    },
    /** The session ends. */
    clear: (): void => {
      current = undefined;
      watch.stop();
    },
  };
}
