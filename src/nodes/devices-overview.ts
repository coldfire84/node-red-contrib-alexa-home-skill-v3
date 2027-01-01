/**
 * What the Devices sidebar reads of one deployed account, when the account
 * signals a change. The status (GET status/:id) is small: the connection,
 * when the device list arrived or last failed to, counts, and the stats
 * kept since Node-RED started. The overview (GET overview/:id) adds the
 * devices on the list and their known state, values included (the flow's,
 * else the service's), at most MAX_DEVICE_ROWS of each. Of each list
 * entry only its endpoint ID, name, first display category, temperature
 * scale and whether it takes commands leave the runtime: never its
 * capabilities or cookie.
 * Times are the runtime clock's, with `now` from the same clock, so the
 * editor can say "4 min ago" without trusting the browser's clock. Pure.
 */
import type { SessionOverview } from '../core/session/types.js';
import {
  entryCapabilities,
  takesCommands,
} from '../core/state/capabilities.js';
import { readBridge } from '../core/state/restore.js';
import type { KeptSummary } from '../core/state/state-summary.js';

/** The most devices, and kept states, one overview lists. */
export const MAX_DEVICE_ROWS = 500;

/** A device on the account's list, as the sidebar shows it. */
interface OverviewDevice {
  readonly endpointId: string;
  readonly name: string;
  /** The first display category, for example LIGHT; '' when none. */
  readonly type: string;
  /** False for a device that only reports, such as a sensor. */
  readonly takesCommands: boolean;
  /** CELSIUS or FAHRENHEIT, for a device with a temperature; else null. */
  readonly temperatureScale: string | null;
}

export interface DevicesStatus extends Omit<
  SessionOverview,
  'kept' | 'missing'
> {
  readonly now: number;
  /** When the list arrived; null before the first list. */
  readonly listFetchedAt: number | null;
  /** When the last fetch of the list failed; null once one works. */
  readonly listFailedAt: number | null;
  /** The devices on the list, all of them. */
  readonly deviceCount: number;
  /** The updates waiting to be sent, for every device. */
  readonly waiting: number;
  /** The latest report from a flow, for any device; null before one. */
  readonly lastReportAt: number | null;
}

export interface DevicesOverview extends DevicesStatus {
  readonly devices: readonly OverviewDevice[];
  readonly kept: readonly KeptSummary[];
  /** The nodes whose device is not on the whole list (not only the rows). */
  readonly missing: readonly string[];
}

/** A list field as text: a string or a number as written, else ''. */
function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  return typeof value === 'number' ? String(value) : '';
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

/** The devices of a list, with the three fields the sidebar shows. */
function overviewDevices(list: unknown): OverviewDevice[] {
  if (!Array.isArray(list)) return [];
  return (list as unknown[]).filter(isRecord).flatMap((entry) => {
    const endpointId = asText(entry.endpointId);
    if (endpointId === '') return [];
    const categories = entry.displayCategories;
    const type = Array.isArray(categories) ? asText(categories[0]) : '';
    return [
      {
        endpointId,
        name: asText(entry.friendlyName),
        type,
        takesCommands: takesCommands(entryCapabilities(entry)),
        temperatureScale: readBridge(entry).temperatureScale ?? null,
      },
    ];
  });
}

/** What the routes read for an account. */
export interface AccountReading {
  readonly now: number;
  /** The list the runtime holds for the account, if any. */
  readonly list: unknown;
  readonly fetchedAt: number | undefined;
  readonly failedAt: number | undefined;
  readonly session: SessionOverview;
}

const latest = (kept: readonly KeptSummary[]): number | null =>
  kept.reduce<number | null>(
    (found, { lastReportAt }) =>
      lastReportAt !== null && (found === null || lastReportAt > found)
        ? lastReportAt
        : found,
    null,
  );

/** The status, and the devices it counted. */
function statusOf(reading: AccountReading) {
  const { now, session } = reading;
  const devices = overviewDevices(reading.list);
  const status: DevicesStatus = {
    now,
    connection: session.connection,
    listFetchedAt: reading.fetchedAt ?? null,
    listFailedAt: reading.failedAt ?? null,
    listCurrent: session.listCurrent,
    sending: session.sending,
    deviceCount: devices.length,
    waiting: session.kept.reduce((sum, { waiting }) => sum + waiting, 0),
    lastReportAt: latest(session.kept),
    stats: session.stats,
  };
  return { status, devices };
}

export const devicesStatus = (reading: AccountReading): DevicesStatus =>
  statusOf(reading).status;

const byName = (left: OverviewDevice, right: OverviewDevice): number =>
  left.name.localeCompare(right.name, undefined, {
    numeric: true,
    sensitivity: 'base',
  });

export function devicesOverview(reading: AccountReading): DevicesOverview {
  const { status, devices } = statusOf(reading);
  devices.sort(byName);
  return {
    ...status,
    devices: devices.slice(0, MAX_DEVICE_ROWS),
    kept: reading.session.kept.slice(0, MAX_DEVICE_ROWS),
    missing: reading.session.missing,
  };
}
