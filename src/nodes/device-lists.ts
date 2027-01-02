/**
 * The device lists of the deployed accounts, one per account (config node
 * ID): what the editor's device picker shows, and what each deployed
 * account keeps current (core/device-list-sync.ts) to hold back state for
 * devices it no longer has. A deployed account fetches its list after a
 * random wait at start and again when the service announces a change. The
 * editor's Refresh button (an account check with the deployed settings)
 * fetches a deployed account's list through its sync, so the list it gets
 * is the one held. A list is kept only for the settings that fetched it:
 * deploying an account with other settings, or removing it, drops it. The
 * editor's account check for any other settings fetches once and keeps
 * nothing: the list goes back to the editor and is dropped. A failed fetch
 * keeps the previous list; credentials never reach the log.
 */
import { createHash } from 'node:crypto';

import {
  createDeviceListSync,
  type DeviceListSync,
  type ListFetchResult,
} from '../core/device-list-sync.js';
import type { Clock, FetchDeviceList, Logger } from '../core/ports.js';

import type { NodeAPI } from './red-ports.js';
import { systemClock } from './system-clock.js';

/** The outcome of a refresh: the devices, or why there are none. */
type RefreshResult = Awaited<ReturnType<FetchDeviceList>>;

/** An account's settings, as the account node or the editor has them. */
interface AccountSettings {
  readonly id: unknown;
  readonly webApiHost: unknown;
  readonly username: unknown;
  readonly password: unknown;
}

export interface DeviceLists {
  /**
   * Fetches the list for an account once (the editor's account check).
   * For a deployed account checked with its stored password
   * (`usesStoredPassword`) and the same settings, the account's sync
   * fetches it (the Refresh button: at most once per 5 s) and keeps it;
   * the answer is that fetch's outcome. Resolves when the fetch ends; never
   * rejects. Fetches nothing unless the
   * host, username and password are all set. A failure is logged as a
   * warning unless `quiet` (the editor's account check shows it to the
   * user instead).
   */
  refresh(
    account: AccountSettings,
    options?: {
      readonly quiet?: boolean;
      readonly usesStoredPassword?: boolean;
    },
  ): Promise<RefreshResult>;
  /** The list a deployed account keeps current, if it has one. */
  get(id: string): unknown;
  /** When that list arrived (clock milliseconds), if there is one. */
  fetchedAt(id: string): number | undefined;
  /** When a deployed account's last fetch failed, unless one worked since. */
  failedAt(id: string): number | undefined;
  /**
   * Keeps a deployed account's list current from now on, logging to the
   * account node's log, and hands each list it keeps to `received`;
   * undefined (nothing fetched) unless the host, username and password are
   * all set and not too long. `failed` is told of each fetch that fails.
   */
  track(
    account: AccountSettings,
    log: Logger,
    received?: (devices: unknown) => void,
    failed?: () => void,
  ): DeviceListSync | undefined;
  /**
   * Stops keeping an account's list current, if `sync` still does it, and
   * drops the list when the account node was removed.
   */
  untrack(id: string, sync: DeviceListSync, isRemoved?: boolean): void;
  /**
   * The list for the editor: the one held, else, for a deployed account,
   * one fetched now. Undefined when there is none. Never rejects.
   */
  load(id: string): Promise<unknown>;
}

const NOT_SET =
  'the account needs a Web API Hostname, a username and a password';

/**
 * The longest username, password or host sent, in characters: the
 * editor's account check accepts no longer ones either.
 */
export const MAX_CREDENTIAL_LENGTH = 1024;

const TOO_LONG = `the Web API Hostname, username or password is longer than ${String(MAX_CREDENTIAL_LENGTH)} characters`;

const isSet = (value: unknown): value is string =>
  typeof value === 'string' && value !== '';

/** The settings to fetch with, or why there are none. */
function credentialsOf({ webApiHost, username, password }: AccountSettings):
  | {
      readonly webApiHost: string;
      readonly username: string;
      readonly password: string;
    }
  | { readonly problem: string; readonly isQuietByDefault: boolean } {
  if (!isSet(webApiHost) || !isSet(username) || !isSet(password)) {
    return { problem: NOT_SET, isQuietByDefault: true };
  }
  if (
    [webApiHost, username, password].some(
      (value) => value.length > MAX_CREDENTIAL_LENGTH,
    )
  ) {
    return { problem: TOO_LONG, isQuietByDefault: false };
  }
  return { webApiHost, username, password };
}

/** A one-way digest of the settings a list was fetched with. */
const digest = ({
  webApiHost,
  username,
  password,
}: Omit<AccountSettings, 'id'>): string =>
  createHash('sha256')
    .update(JSON.stringify([webApiHost, username, password]))
    .digest('hex');

/** The clock and randomness the account lists wait with. */
interface Timing {
  readonly clock: Clock;
  readonly random: () => number;
}

const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;

/** A fetch's outcome, as a device list sync reads it. */
const toListResult = (result: RefreshResult): ListFetchResult =>
  result.ok
    ? { ok: true, devices: result.devices, revision: result.revision }
    : {
        ok: false,
        message: result.message,
        isRefused:
          result.error === 'status' &&
          (result.status === HTTP_UNAUTHORIZED ||
            result.status === HTTP_FORBIDDEN),
      };

/** Fetches a device list once, warning unless quiet. */
async function fetchOnce(
  log: NodeAPI['log'],
  fetchDeviceList: FetchDeviceList,
  account: Parameters<DeviceLists['refresh']>[0],
  options: NonNullable<Parameters<DeviceLists['refresh']>[1]>,
): Promise<RefreshResult> {
  const credentials = credentialsOf(account);
  if ('problem' in credentials) {
    if (!credentials.isQuietByDefault && options.quiet !== true) {
      log.warn(`Could not fetch the device list: ${credentials.problem}`);
    }
    return { ok: false, message: credentials.problem };
  }
  const result = await fetchDeviceList(credentials);
  if (!result.ok && options.quiet !== true) {
    log.warn(
      `Could not fetch the device list for account ${credentials.username}: ${result.message}`,
    );
  }
  return result;
}

/** Each deployed account's list, with the settings that fetched it. */
function createListStore() {
  const lists = new Map<
    string,
    {
      readonly settings: string;
      readonly devices: unknown;
      readonly fetchedAt: number;
    }
  >();
  return {
    lists,
    /** Deployed (with these settings) or removed: drops any other list. */
    changed: (id: string, settings?: string): void => {
      if (lists.get(id)?.settings !== settings) lists.delete(id);
    },
  };
}

/** A deployed account's sync, its settings and its latest outcome. */
interface Tracked {
  readonly sync: DeviceListSync;
  readonly settings: string;
  latest?: RefreshResult;
  /** When the latest fetch failed; undefined once one works. */
  failedAt?: number;
}

/**
 * Starts keeping a deployed account's list current; undefined (nothing
 * fetched) when its settings cannot be fetched with, warning when they
 * are too long.
 */
function startTracking({
  timing,
  fetchDeviceList,
  account,
  accountLog,
  received,
  failed,
}: {
  readonly timing: Timing;
  readonly fetchDeviceList: FetchDeviceList;
  readonly account: AccountSettings;
  readonly accountLog: Logger;
  readonly received: (devices: unknown) => void;
  readonly failed?: () => void;
}): Tracked | undefined {
  const credentials = credentialsOf(account);
  if ('problem' in credentials) {
    if (!credentials.isQuietByDefault) {
      accountLog.warn(
        `Could not fetch the device list: ${credentials.problem}`,
      );
    }
    return undefined;
  }
  const tracked: { -readonly [K in keyof Tracked]: Tracked[K] } = {
    settings: digest(account),
    sync: createDeviceListSync({
      ...timing,
      log: accountLog,
      account: `for account ${credentials.username}`,
      fetch: async (signal) => {
        const result = await fetchDeviceList(credentials, signal);
        if (!signal.aborted) {
          tracked.latest = result;
          tracked.failedAt = result.ok ? undefined : timing.clock.now();
          if (!result.ok) failed?.();
        }
        return toListResult(result);
      },
      received,
    }),
  };
  tracked.sync.start();
  return tracked;
}

export function createDeviceLists(
  log: NodeAPI['log'],
  fetchDeviceList: FetchDeviceList,
  timing: Timing = { clock: systemClock, random: Math.random },
): DeviceLists {
  const { lists, changed } = createListStore();
  const syncs = new Map<string, Tracked>();
  return {
    async refresh(account, options = {}) {
      const id = String(account.id);
      const tracked = syncs.get(id);
      // Only with the stored password: a typed one, even the same, is
      // fetched on its own, so its answer cannot tell it was the same.
      if (
        options.usesStoredPassword === true &&
        tracked?.settings === digest(account)
      ) {
        await tracked.sync.refreshNow();
        if (tracked.latest !== undefined) return tracked.latest;
      }
      // Any other settings: fetched for the editor's answer, kept nowhere.
      return fetchOnce(log, fetchDeviceList, account, options);
    },
    get: (id) => lists.get(id)?.devices,
    fetchedAt: (id) => lists.get(id)?.fetchedAt,
    failedAt: (id) => syncs.get(id)?.failedAt,
    track(account, accountLog, listReceived, failed) {
      const id = String(account.id);
      const settings = digest(account);
      changed(id, settings);
      const tracked = startTracking({
        timing,
        fetchDeviceList,
        account,
        accountLog,
        failed,
        received: (devices) => {
          lists.set(id, {
            settings,
            devices,
            fetchedAt: timing.clock.now(),
          });
          listReceived?.(devices);
        },
      });
      if (tracked === undefined) return undefined;
      syncs.get(id)?.sync.stop();
      syncs.set(id, tracked);
      return tracked.sync;
    },
    untrack(id, sync, isRemoved = false) {
      sync.stop();
      if (syncs.get(id)?.sync !== sync) return;
      syncs.delete(id);
      if (isRemoved) changed(id);
    },
    async load(id) {
      if (!lists.has(id)) await syncs.get(id)?.sync.fetchNow();
      return lists.get(id)?.devices;
    },
  };
}
