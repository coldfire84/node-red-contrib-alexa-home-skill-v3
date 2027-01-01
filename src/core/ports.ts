/**
 * What the core and the protocols need from the outside world, as
 * interfaces. The Node-RED shells and the transports implement them, so
 * the code behind the ports runs in tests without Node-RED or a network.
 */
import type {
  AccountConfig,
  CommandAck,
  CommandReading,
  ConnectPlan,
  Inbound,
  Outbound,
  StateUpdate,
  Subscription,
} from './model.js';

/** The outcome of an HTTP request: a response, or why there is none. */
export type HttpResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly body: string;
      /** The response headers, by lower-case name. */
      readonly headers?: Readonly<Record<string, string>>;
    }
  | {
      readonly ok: false;
      readonly error: 'timeout' | 'network' | 'too-large';
      /** What went wrong, for the log. */
      readonly detail: string;
    };

/** HTTP GET with a time limit. Never rejects. */
export interface HttpClient {
  get(
    url: string,
    options: {
      readonly headers: Readonly<Record<string, string>>;
      readonly timeoutMs: number;
      /** Aborts the request (as a network error). */
      readonly signal?: AbortSignal;
      /** The largest response body read, in bytes; a larger one fails. */
      readonly maxBytes: number;
    },
  ): Promise<HttpResult>;
}

/** Time, injected so timing can be tested without waiting. */
export interface Clock {
  now(): number;
  /** Calls `run` once after `delayMs`; returns a function that cancels it. */
  after(delayMs: number, run: () => void): () => void;
}

/** Where the core logs: the account node's log in Node-RED. */
export interface Logger {
  /** Per-message detail: shown only when Node-RED logs at debug level. */
  debug(message: string): void;
  /** Connection changes. */
  info(message: string): void;
  warn(message: unknown): void;
  error(error: unknown): void;
}

/** What a transport reports about its connection. */
export interface TransportEvents {
  onConnect(): void;
  onOffline(): void;
  onReconnect(): void;
  onError(error: Error): void;
  /** The broker refused the connection (before onError); retried. */
  onRefused(reason: string): void;
  /**
   * Only after the first connect, like the add-in always has. `isRetained`
   * is true when the broker delivered a message it had kept (the retain
   * flag), rather than one published now.
   */
  onMessage(topic: string, payload: Uint8Array, isRetained?: boolean): void;
}

/** One MQTT connection, reconnecting by itself until ended. */
export interface Transport {
  readonly connected: boolean;
  /**
   * Subscribes at the subscription's QoS; `granted` is called once the
   * broker has answered: true when it accepted the subscription (at any
   * QoS), false when it refused it or the request failed.
   */
  subscribe(
    subscription: Subscription,
    granted?: (isGranted: boolean) => void,
  ): void;
  publish(message: Outbound): void;
  /** Ends the connection; `ended` is called once it is closed. */
  end(ended?: () => void): void;
  /** Closes the connection at once, also while `end` is still waiting. */
  terminate(): void;
}

/** Opens a transport for a connect plan. */
export type ConnectTransport = (
  plan: ConnectPlan,
  events: TransportEvents,
) => Transport;

/** One MQTT protocol, mapped to the core model. */
export interface ProtocolAdapter {
  /** How long the service waits for a command's acknowledgement. */
  readonly ackTimeoutMs: number;
  connectPlan(account: AccountConfig): ConnectPlan;
  /**
   * `delivery.username`: the account's, which the topic must name;
   * `delivery.isRetained`: see TransportEvents.onMessage.
   */
  decode(
    topic: string,
    payload: Uint8Array,
    delivery: {
      readonly username: string | undefined;
      readonly isRetained: boolean;
    },
  ): readonly Inbound[];
  /** Reads a decoded command message for a command node. */
  readCommand(message: Readonly<Record<string, unknown>>): CommandReading;
  /**
   * `installId` marks the message as coming from this install;
   * `handledMs` is how long after the command arrived it was answered.
   */
  encodeAck(
    username: string | undefined,
    ack: CommandAck,
    installId?: string,
    handledMs?: number,
  ): Outbound;
  encodeState(
    username: string | undefined,
    update: StateUpdate,
    installId?: string,
  ): Outbound;
}

/**
 * The account's device list as the service announces it on the
 * notification topic: what the session tells it, and what it says about a
 * device before state for it is sent.
 */
export interface DeviceDirectory {
  /**
   * The service announced its device list's revision (a safe integer from
   * 0), or cleared it (undefined).
   */
  announced(revision: number | undefined): void;
  /** The connection was lost or is new: announcements may have been missed. */
  disconnected(): void;
  /**
   * True only when a list known to be current lacks the device. Whenever
   * the list may be stale, failing or in doubt, false: nothing is held back.
   */
  isMissing(endpointId: string): boolean;
  /**
   * True when the list held is known to be current: the last fetch worked
   * and is at the revision announced on this connection. An empty list can
   * be current; isMissing still says false for it.
   */
  isCurrent(): boolean;
  /**
   * True when a list known to be current lacks the device, an empty list
   * included: what the editor shows as "device not found". Nothing is held
   * back for it; sending asks isMissing.
   */
  lacks(endpointId: string): boolean;
}

/** An account's device list, or why it could not be fetched. */
type DeviceListResult =
  | {
      readonly ok: true;
      readonly devices: unknown;
      /**
       * The revision the service read the list at (its X-Devices-Revision
       * header), or undefined when it sent none or not a valid one.
       */
      readonly revision?: number;
    }
  | {
      readonly ok: false;
      /** Completes "Could not fetch the device list: …". */
      readonly message: string;
      /** Why, for the editor: see protocol/devices-api.ts. */
      readonly error?:
        'invalid-host' | 'timeout' | 'network' | 'status' | 'malformed';
      /** The service's HTTP status, for the 'status' error. */
      readonly status?: number;
    };

/** Fetches an account's device list from the service. Never rejects. */
export type FetchDeviceList = (
  account: {
    readonly webApiHost: string;
    readonly username: string;
    readonly password: string;
  },
  signal?: AbortSignal,
) => Promise<DeviceListResult>;
