/*
 * What the runtime answers (nodes/devices-overview.ts) and what the
 * sidebar derives from it.
 */

/** The stats kept since Node-RED started (core/session/stats.ts). */
interface Stats {
  readonly since: number;
  readonly connectedAt: number | null;
  readonly disconnectedAt: number | null;
  readonly reconnects: number;
  readonly commands: number;
  readonly unanswered: number;
  readonly answers: {
    readonly count: number;
    /** How many answer times the runtime keeps. */
    readonly kept: number;
    readonly medianMs: number;
    readonly slowestMs: number;
  } | null;
}

/** What GET status/<id> answers (devices-overview.ts). */
interface Status {
  readonly now: number;
  readonly connection: string;
  readonly listFetchedAt: number | null;
  readonly listFailedAt: number | null;
  readonly listCurrent: boolean;
  readonly sending: boolean;
  readonly deviceCount: number;
  readonly waiting: number;
  readonly lastReportAt: number | null;
  readonly stats: Stats;
}

/** What GET overview/<id> answers: the status, the devices, the state. */
interface Overview extends Status {
  readonly devices: readonly ListedDevice[];
  readonly kept: readonly Kept[];
  /** The nodes, by ID, whose device the runtime found missing. */
  readonly missing: readonly string[];
}

interface ListedDevice {
  readonly endpointId: string;
  readonly name: string;
  readonly type: string;
  /** False for a device that only reports: it needs no command node. */
  readonly takesCommands: boolean;
  /** CELSIUS or FAHRENHEIT, for a device with a temperature. */
  readonly temperatureScale: string | null;
}

interface Kept {
  readonly endpointId: string;
  readonly properties: readonly string[];
  readonly lastReportAt: number | null;
  readonly waiting: number;
  readonly fromServiceOnly: boolean;
  /** The flow's values, else the service's. */
  readonly values: Readonly<Record<string, string | number | boolean>>;
}

/** A node as the editor holds it, saved or not. */
interface EditorNode {
  readonly id: string;
  readonly type: string;
  readonly name?: unknown;
  readonly conf?: unknown;
  readonly device?: unknown;
  readonly deviceFromMessage?: unknown;
}

/** A node to show on the canvas. */
interface NodeRef {
  readonly id: string;
  readonly name: string;
}

/** The nodes of one account, by the device they are for. */
interface Usage {
  readonly commands: ReadonlyMap<string, readonly NodeRef[]>;
  readonly states: ReadonlyMap<string, readonly NodeRef[]>;
  /** A state node on the account takes its device from each message. */
  readonly hasMessageDevice: boolean;
}

/** A text to show: a locale key and its options. */
interface Phrase {
  readonly key: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

/**
 * How a device is doing, one meaning per mark: ok (working: a node here
 * and a recent report, nothing waiting), warn (a problem, said in
 * `reason`), none (nothing wrong, nothing yet: `reason` says what).
 */
type Mark = 'ok' | 'warn' | 'none';

/** A device on the list, as a row. */
interface Row {
  readonly device: ListedDevice;
  readonly id: string;
  readonly mark: Mark;
  readonly reason: Phrase | undefined;
  readonly kept: Kept | undefined;
  /** It has a node here, or a flow reported it. */
  readonly isOnBridge: boolean;
}
