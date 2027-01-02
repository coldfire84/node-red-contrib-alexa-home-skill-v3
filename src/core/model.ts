/**
 * What the add-in works with, independent of Node-RED and of the MQTT
 * protocol: the protocol adapters translate their messages to and from
 * these types.
 */

/**
 * Why the add-in answered a command as failed by itself: it could not read
 * the command. The add-in's own word, not an assistant's error code; the
 * service picks the answer it gives Alexa or Google.
 */
export const UNSUPPORTED_REASON = 'unsupported';

/** The reasons a failure can carry (see UNSUPPORTED_REASON). */
export type AckReason = typeof UNSUPPORTED_REASON;

/** The answer to one command: did the device carry it out? */
export interface CommandAck {
  /** The command's ID (Alexa messageId, Google requestId). */
  readonly messageId: string;
  readonly endpointId: string;
  readonly success: boolean;
  /**
   * Set only when the command node answered by itself (Auto Acknowledge):
   * the command was received, not yet carried out, so the service can tell
   * Google it is pending.
   */
  readonly auto?: true;
  /**
   * Set only on a failure the add-in answered by itself, never on one the
   * flow reported.
   */
  readonly reason?: AckReason;
}

/**
 * State properties as a flow sends them, by their names on the wire. Values
 * are whatever the flow sent: the state node checks them, not this type.
 */
export type StateProperties = Readonly<Record<string, unknown>>;

/** A device's new state, to report to the service. */
export interface StateUpdate {
  /** A new ID for this report. */
  readonly messageId: string;
  readonly endpointId: string;
  readonly state: StateProperties;
}

/** A message from the service for the user (shown on the account node). */
interface Notice {
  readonly severity: 'warn' | 'error';
  /** Plain text, safe to log: control characters removed, length capped. */
  readonly message: string;
}

/** An account (one config node), as the add-in connects with it. */
export interface AccountConfig {
  /** Undefined when the account node has none; connects without it. */
  readonly username: string | undefined;
  readonly password: string | undefined;
  /** The MQTT broker's host name; always reached over TLS, on port 8883. */
  readonly host: unknown;
  /**
   * The install ID (a lower-case UUID): one per account node, kept across
   * restarts and upgrades. It is the identifying part of the MQTT client ID
   * (one live session per install), names the availability topic and marks
   * state and response messages.
   */
  readonly installId: string;
  /** The add-in's version, as reported in its availability message. */
  readonly addInVersion: string;
  /**
   * The run ID (a lower-case UUID) made once each time the Node-RED process
   * starts and never stored, reported in availability: two copies with the same
   * install ID taking the connection from each other report different run
   * IDs. Without it the availability message has none.
   */
  readonly runId?: string;
}

/**
 * How a client tells the service it is connected: a retained message that
 * the client, or the broker on its behalf (the Last Will), clears again.
 */
export interface Availability {
  /**
   * The online message, listing the devices with a deployed command node
   * (sorted, without repeats). Published on every connect, and again when
   * the list changes.
   */
  online(devices: readonly string[]): Outbound;
  /**
   * Why the online message for `devices` cannot list them all, or
   * undefined when it can. The message then carries no list, never a part.
   */
  listProblem(devices: readonly string[]): string | undefined;
  /** Published before a clean close; also the Last Will (at QoS 1). */
  readonly offline: Outbound;
}

/** A topic filter to subscribe to, and the QoS to ask for. */
export interface Subscription {
  readonly filter: string;
  readonly qos: 0 | 1;
}

/** How to connect for an account: what a protocol adapter asks for. */
export interface ConnectPlan {
  /** Reached over TLS on port 8883, with its certificate and name checked. */
  readonly host: unknown;
  readonly username: string | undefined;
  readonly password: string | undefined;
  readonly clientId: string;
  /**
   * Topic filters, each with its QoS, to subscribe to on every connect, in order. The first
   * carries the commands: the install is shown as connected and reported
   * online once it is granted, and it is asked for again while refused.
   * A refusal of any other (the notifications) is only logged.
   */
  readonly subscriptions: readonly Subscription[];
  /**
   * The service's availability record, subscribed to with the others. The
   * platform's status counts as unknown (sent to as usual) when the plan has
   * none, or the broker refuses it.
   */
  readonly platform?: Subscription;
  /** Undefined when the account cannot report availability (no username). */
  readonly availability?: Availability;
}

/** What the service's availability record says; undefined: cleared. */
export type PlatformReport = 'online' | 'offline' | undefined;

/** A message for the transport to publish. */
export interface Outbound {
  readonly topic: string;
  readonly payload: string;
  /** Kept by the broker for later subscribers (default false). */
  readonly retain?: boolean;
  /** Delivery guarantee (default 0, at most once). */
  readonly qos?: 0 | 1;
}

/**
 * What an inbound MQTT message means. One message can mean more than one
 * thing.
 */
export type Inbound =
  /** Not usable; the warning says why. */
  | { readonly kind: 'invalid'; readonly warning: string }
  /**
   * Not for this version (a notification it does not read): logged at
   * debug level only, so a later service can add notifications freely.
   */
  | { readonly kind: 'ignored'; readonly detail: string }
  | { readonly kind: 'notice'; readonly notice: Notice }
  /**
   * The service's device list is at this revision (a safe integer from 0),
   * or its retained revision was cleared (undefined).
   */
  | { readonly kind: 'devices-changed'; readonly revision: number | undefined }
  /**
   * The service says whether it is available: "online" or "offline", or
   * undefined when its record was cleared (unknown).
   */
  | { readonly kind: 'platform'; readonly status: PlatformReport }
  | {
      readonly kind: 'command';
      /** The device the command is for, as the message names it. */
      readonly endpointId: unknown;
      /** The ID to answer with (Alexa messageId, Google requestId). */
      readonly messageId: unknown;
      /**
       * What tells this command from every other, to ignore a repeat;
       * undefined when the message has no usable ID (it is then never
       * taken for a repeat).
       */
      readonly commandId: string | undefined;
      /** The decoded message, for the command nodes. */
      readonly message: Readonly<Record<string, unknown>>;
    };

/**
 * A command for one device, as the command node passes it on. Mirrors the
 * node's output message, which is the user's contract.
 */
interface DeviceCommand {
  /** The ID to acknowledge (msg._messageId). */
  readonly messageId: unknown;
  /** msg._endpointId */
  readonly endpointId: unknown;
  /**
   * The rest of the message after msg._confId, in order: `command`, the
   * protocol's details (`extraInfo` or `params`) and the mapped fields
   * (`payload`, `temperatureScale`, …).
   */
  readonly fields: Readonly<Record<string, unknown>>;
}

/** A command message, read for one command node. */
export type CommandReading =
  | { readonly kind: 'command'; readonly command: DeviceCommand }
  /** Not supported; the warning is shown on the command node. */
  | { readonly kind: 'unsupported'; readonly warning: string };

/** The status shown under every node that uses an account. */
export interface ConnectionStatus {
  readonly text: string;
  readonly shape: 'dot' | 'ring';
  readonly fill: 'green' | 'yellow' | 'red';
}
