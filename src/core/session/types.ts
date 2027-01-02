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
import type { KeptSummary } from '../state/state-summary.js';
import type { StateWindow } from '../state/state-window.js';
import type { SessionStats, StatsReading } from './stats.js';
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

/** The account's connection in one word, for the Devices sidebar. */
export type ConnectionWord =
  | 'connected'
  | 'service-unavailable'
  | 'connecting'
  | 'disconnected'
  | 'refused'
  | 'not-set';

/** What the Devices sidebar reads of a session: names, times and counts. */
export interface SessionOverview {
  readonly connection: ConnectionWord;
  /** The device list is known to be current (DeviceDirectory.isCurrent). */
  readonly listCurrent: boolean;
  /** A drain (Send now, or a recovery) is waiting or running. */
  readonly sending: boolean;
  readonly kept: readonly KeptSummary[];
  /** Counts and times since Node-RED started (stats.ts). */
  readonly stats: StatsReading;
  /**
   * The nodes, by ID, whose own device is not on the current list, checked
   * against the whole list: the nodes that show "device not found".
   */
  readonly missing: readonly string[];
}

/** The answer to Send now. */
export type SendNowResult =
  /** `devices`: the devices it sends, or those pending when already sending. */
  | { readonly ok: true; readonly sending: boolean; readonly devices: number }
  | {
      readonly ok: false;
      readonly reason: 'not-connected' | 'service-unavailable';
    }
  /** Pressed within SEND_NOW_COOLDOWN_MS of the last drain's end. */
  | {
      readonly ok: false;
      readonly reason: 'too-soon';
      readonly retryInMs: number;
    };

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
   * Brings the known state in line with the account's device list, and
   * drops what the list made out of date from the state not yet sent: a
   * device it no longer lists, properties its capabilities no longer
   * cover, and values in a temperature scale it no longer uses.
   */
  applyDeviceList(devices: unknown): void;
  /**
   * Ends the connection in any state (the account node is closing);
   * `closed` is called once the client has disconnected, or at once when
   * there was no connection.
   */
  close(closed?: () => void): void;
  /** Closes at once any connection that `close` is still ending. */
  terminate(): void;
  /** The connection, the list's freshness and what is kept, without values. */
  overview(): SessionOverview;
  /**
   * Sends the known state of every device with a node here again, at once
   * and paced, as after a reconnect (Send now in the Devices sidebar).
   */
  sendNow(): SendNowResult;
  /**
   * Forgets the account's known state (Clear in the Devices sidebar); the
   * next device list gives back the service's values, as a baseline only.
   */
  clearKnownState(): void;
}

/** What changed, as the Devices sidebar is told (change-signal.ts). */
export type ChangeKind = 'status' | 'list';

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
   * Values it already holds were reported by an earlier session: of those,
   * only the ones still unsent, once this session sends them, are sent
   * again after a reconnect.
   */
  readonly states?: DeviceStates;
  /**
   * The account's stats, when they outlive the session (kept across
   * deploys). Without them the session keeps its own.
   */
  readonly stats?: SessionStats;
  /**
   * Told when what the Devices sidebar shows changed: the status (the
   * connection, counts, sending, kept state) or the device list.
   */
  readonly changed?: (what: ChangeKind) => void;
}
