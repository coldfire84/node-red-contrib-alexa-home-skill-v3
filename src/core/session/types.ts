/**
 * The session's public shapes: the nodes that use an account, the session
 * itself and what it depends on.
 */
import type {
  AccountConfig,
  CommandAck,
  CommandReading,
  ConnectionStatus,
  StateUpdate,
} from '../model.js';
import type { DeviceStates } from '../state/device-state.js';
import type { StateWindow } from '../state/state-window.js';
import type {
  Clock,
  ConnectTransport,
  DeviceDirectory,
  Logger,
  ProtocolAdapter,
} from '../ports.js';

/** A node that uses the account. */
export interface SessionMember {
  readonly id: string;
  /** The device a command node is for (its endpoint ID). */
  readonly device: unknown;
  status(status: ConnectionStatus): void;
  /** Only command nodes take commands. */
  readonly command?: (reading: CommandReading) => void;
  /** Where an error handling this node's command is reported. */
  readonly reportError?: (error: Error) => void;
  /**
   * False when the node knows its device has left the account's device
   * list: its known state is then not sent again after a reconnect.
   */
  readonly isListed?: () => boolean;
}

export interface AccountSession
  extends
    Pick<DeviceStates, 'recordState' | 'deviceState' | 'forgetState'>,
    Pick<StateWindow, 'reportState'> {
  /** Adds a node; the first one opens the connection. */
  register(member: SessionMember): void;
  /** Removes a node; when none is left the connection is ended. */
  deregister(id: string): void;
  /**
   * Publishes a command's outcome, if connected. Returns how long after the
   * command it came when the service had stopped waiting, else undefined.
   */
  acknowledge(ack: CommandAck): number | undefined;
  /**
   * Publishes a device's state now, if connected and the service is known
   * to serve (reportState merges); held otherwise, and recovered later.
   */
  publishState(update: StateUpdate, deviceName: unknown): void;
  /**
   * Ends the connection in any state (the account node is closing);
   * `closed` is called once the client has disconnected, or at once when
   * there was no connection.
   */
  close(closed?: () => void): void;
  /** Closes at once any connection that `close` is still ending. */
  terminate(): void;
}

export interface SessionDependencies {
  readonly account: AccountConfig;
  readonly adapter: ProtocolAdapter;
  readonly connectTransport: ConnectTransport;
  readonly log: Logger;
  /** Times the state window. */
  readonly clock: Clock;
  /** The add-in's version, logged on connect. */
  readonly version: string;
  /** A new message ID (a version 4 UUID), for the state snapshot. */
  readonly newId: () => string;
  /**
   * A random number from 0 up to 1, as Math.random gives: the wait before
   * state is recovered after a connect or the service's return.
   */
  readonly random: () => number;
  /**
   * The account's device list, told of the service's announcements. When
   * it says a device is missing, state for it is not sent. Without it,
   * state is sent for every device.
   */
  readonly devices?: DeviceDirectory;
  /**
   * The account's known device state, when it outlives the session (kept
   * across deploys, through a lease). Without it the session keeps its own.
   * Values it already holds were reported by an earlier session: only those
   * still unsent are sent again on the first connect.
   */
  readonly states?: DeviceStates;
}
