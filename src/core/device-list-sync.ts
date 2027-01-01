/**
 * Keeps one account's device list current, for the editor's device picker
 * and for holding back state for devices the account no longer has.
 *
 * It knows two revisions: the last one the service announced (the retained
 * `notification/<username>/system/devices`, in either direction) and the
 * one of the list it holds (from a valid X-Devices-Revision header on a
 * valid response). One rule follows from them:
 *
 * - Whenever a revision is announced and the list held is not at it, or
 *   the last fetch failed, the list is fetched at once, one fetch at a
 *   time: a revision announced during a fetch is fetched as soon as that
 *   one ends. Only the first fetch after a start waits (see below). A
 *   failed fetch,
 *   or one that still differs, is tried again after a back-off with jitter
 *   that doubles up to RETRY_MAX_MS and then stays there, except one the
 *   service refused (HTTP 401 or 403): that is fetched again only for a
 *   new announced revision, a Refresh press or a redeploy. A new announced
 *   revision starts the back-off afresh, and fetches at once, whatever
 *   back-off was waiting. One that differs from the previous announcement
 *   also stops trusting the list held, even when it equals the held
 *   revision (the service may have been restored and moved on again), as
 *   does a list from a fetch it arrived during; the same revision again
 *   does nothing, also when a reconnect delivers it again: a reconnect
 *   never fetches by itself, and keeps any back-off as it is.
 * - A valid fetch is authoritative: when its revision is above the one
 *   announced (an announcement was lost), it becomes the one announced, so
 *   the list is current and no fetch follows. One that is below is tried
 *   again as above. A list from a fetch that an announcement arrived
 *   during is not trusted, whatever its revision.
 * - The list counts as current (state may be held back) only when the last
 *   fetch gave a valid, non-empty list with a valid revision, and that
 *   revision equals the one announced. A valid empty list at the announced
 *   revision becomes the editor's list and ends the retries, but holds
 *   nothing back. Anything else fails open: nothing is
 *   held back. A clear of the retained message, or a lost connection,
 *   forgets the announced revision until it is announced again.
 *
 * At start the list is fetched once, after a random wait of up to
 * START_JITTER_MS, so installs that start together do not all ask at once;
 * a revision announced during that wait (the retained one, as the bridge
 * connects) is fetched when it ends. The editor can ask for it sooner when
 * it has none (fetchNow), unless a retry is due or a fetch started less
 * than REFRESH_GAP_MS ago. The
 * editor's Refresh button fetches it at once (refreshNow), whatever wait
 * is pending, at most once per REFRESH_GAP_MS; its list is held like any
 * other, so a list that drifted is put right. Nothing else fetches: there
 * is no periodic refresh. Stopping aborts a fetch still running and
 * ignores its result. Pure: the fetch, clock and randomness come in.
 */
import type { Clock, DeviceDirectory, Logger } from './ports.js';

/** The longest random wait before the first fetch. */
export const START_JITTER_MS = 30_000;
/**
 * The shortest time between two fetches for the editor's Refresh button,
 * and from a fetch to one the editor asks for (fetchNow).
 */
export const REFRESH_GAP_MS = 5000;
/** The wait after the first failed or differing fetch; it doubles after each. */
export const RETRY_FIRST_MS = 15_000;
/** The longest wait between failed or differing fetches. */
export const RETRY_MAX_MS = 600_000;

/** A revision is a safe non-negative integer (the protocol checks it too). */
const isRevision = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= 0;

/** The longest endpoint ID compared. */
const MAX_ENDPOINT_ID_LENGTH = 256;
const ALL_DIGITS = /^\d+$/u;
const LEADING_ZEROS = /^0+(?=\d)/u;

/**
 * An endpoint ID as text the same for every spelling of one device: 7, "7"
 * and "007" are one device, as the service reads them. Undefined for a
 * value that is no endpoint ID.
 */
export function canonicalEndpointId(id: unknown): string | undefined {
  if (typeof id === 'number') {
    return Number.isSafeInteger(id) && id >= 0 ? String(id) : undefined;
  }
  if (
    typeof id !== 'string' ||
    id === '' ||
    id.length > MAX_ENDPOINT_ID_LENGTH
  ) {
    return undefined;
  }
  return ALL_DIGITS.test(id) ? id.replace(LEADING_ZEROS, '') : id;
}

/**
 * The endpoint IDs of a device list, or undefined unless it is a list of
 * devices that each have a valid endpoint ID (anything else is in doubt).
 */
export function listedEndpointIds(
  devices: unknown,
): ReadonlySet<string> | undefined {
  if (!Array.isArray(devices)) return undefined;
  const ids = new Set<string>();
  for (const device of devices as unknown[]) {
    if (typeof device !== 'object' || device === null) return undefined;
    const id = canonicalEndpointId(
      (device as { readonly endpointId?: unknown }).endpointId,
    );
    if (id === undefined) return undefined;
    ids.add(id);
  }
  return ids;
}

/** A fetch's outcome, as the sync needs it. */
export type ListFetchResult =
  | {
      readonly ok: true;
      readonly devices: unknown;
      readonly revision: number | undefined;
    }
  | {
      readonly ok: false;
      readonly message: string;
      /**
       * The service refused the credentials (HTTP 401 or 403): not tried
       * again on a timer, only for a new revision, Refresh or a redeploy.
       */
      readonly isRefused?: boolean;
    };

export interface DeviceListSyncDependencies {
  readonly clock: Clock;
  /** A random number from 0 up to 1, as Math.random gives. */
  readonly random: () => number;
  /** Fetches the list; the signal aborts it. Never rejects. */
  readonly fetch: (signal: AbortSignal) => Promise<ListFetchResult>;
  readonly log: Logger;
  /** Names the account in the log, for example "for account alice". */
  readonly account: string;
  /**
   * A valid list was fetched, non-empty or at the announced revision: it
   * becomes the editor's list.
   */
  readonly received: (devices: unknown) => void;
}

export interface DeviceListSync extends DeviceDirectory {
  /** Fetches the list after a random wait of up to START_JITTER_MS. */
  start(): void;
  /**
   * Fetches now (the editor needs the list), unless a retry is due or a
   * fetch started less than REFRESH_GAP_MS ago; joins a fetch running.
   * Resolves once it ends.
   */
  fetchNow(): Promise<void>;
  /**
   * Fetches now (the user pressed Refresh), whatever wait is pending,
   * unless the last press fetched less than REFRESH_GAP_MS ago; joins a
   * fetch running. Resolves once it ends.
   */
  refreshNow(): Promise<void>;
  /** Stops: no more fetches; a fetch still running is aborted and ignored. */
  stop(): void;
}

const MS_PER_SECOND = 1000;
const seconds = (ms: number): string => String(Math.round(ms / MS_PER_SECOND));

/** The part of a retry wait that is always waited: from half to all of it. */
const RETRY_FIXED_SHARE = 0.5;

/** The wait before retry `count`: doubling, capped, from half to all of it. */
function backoff(count: number, random: () => number): number {
  const full = Math.min(RETRY_FIRST_MS * 2 ** (count - 1), RETRY_MAX_MS);
  return Math.round(
    full * (RETRY_FIXED_SHARE + random() * (1 - RETRY_FIXED_SHARE)),
  );
}

const jitter = (maxMs: number, random: () => number): number =>
  Math.floor(random() * maxMs);

/** A fetch read: a usable outcome, or why it is not one. */
type Reading =
  | {
      readonly ok: true;
      readonly revision: number | undefined;
      /** The endpoint IDs, unless the list is empty. */
      readonly listed: ReadonlySet<string> | undefined;
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly isRefused?: boolean;
    };

function read(result: ListFetchResult): Reading {
  if (!result.ok) return result;
  const ids = listedEndpointIds(result.devices);
  if (ids === undefined) {
    return { ok: false, message: 'the web API did not return a device list' };
  }
  const { revision } = result;
  return {
    ok: true,
    revision:
      revision !== undefined && isRevision(revision) ? revision : undefined,
    listed: ids.size > 0 ? ids : undefined,
  };
}

/** The service refused the credentials: no timer tries again. */
const isRefusal = (reading: Reading): boolean =>
  !reading.ok && reading.isRefused === true;

/** What a sync knows about its list. */
interface ListState {
  /** The last revision announced on this connection. */
  announced: number | undefined;
  /** The revision of the list held; undefined after a failed fetch. */
  held: number | undefined;
  /** The endpoint IDs of the list held, when it is valid and not empty. */
  listed: ReadonlySet<string> | undefined;
  /** The last revision announced, kept when it is cleared or disconnected. */
  previous: number | undefined;
  /** A different revision was announced during the fetch running. */
  isStale: boolean;
  /** A new revision was announced during the fetch running: fetch again. */
  isAnnouncedDuring: boolean;
  /** Fetches in a row that failed or still differed (for the back-off). */
  retries: number;
  /** The last fetch failed (the first failure is a warning). */
  isFailing: boolean;
  /** The last fetch failed or gave no device list (tried again). */
  hasFailed: boolean;
  /**
   * The service refused the credentials on the last fetch: no retry, and
   * a reconnect announcing the same revision does not fetch.
   */
  isRefused: boolean;
}

/**
 * Whether to fetch again: the last fetch failed, or the list held may not
 * be the one announced. A list without a revision, with none announced,
 * is not fetched again: there is nothing to compare it with.
 */
const differs = ({ held, announced, hasFailed }: ListState): boolean =>
  hasFailed || (announced !== undefined && held !== announced);

/** Fetches one at a time, at once or after a wait. */
interface FetchLoop {
  /**
   * Fetches after waitMs; keeps an earlier wait, and does nothing while a
   * fetch runs. Returns the wait.
   */
  schedule(delayMs: number, why: string): number | undefined;
  /** Fetches now, or joins the fetch running. */
  run(): Promise<void>;
  cancelWait(): void;
  /** Stops for good, aborting a fetch still running. */
  stop(): void;
  isRunning(): boolean;
  isWaiting(): boolean;
  /** Since the last fetch started; Infinity before the first. */
  sinceLastFetch(): number;
}

/** Fetches, turning a rejection (there should be none) into a failure. */
const fetchSafely = (
  { fetch }: DeviceListSyncDependencies,
  signal: AbortSignal,
): Promise<ListFetchResult> =>
  fetch(signal).catch((error: unknown): ListFetchResult => ({
    ok: false,
    message: error instanceof Error ? error.message : String(error),
  }));

function createFetchLoop(
  dependencies: DeviceListSyncDependencies,
  handle: (result: ListFetchResult) => void,
): FetchLoop {
  const { clock, log } = dependencies;
  let lastFetchAt = Number.NEGATIVE_INFINITY;
  let wait: { readonly at: number; readonly cancel: () => void } | undefined;
  let running: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let isStopped = false;

  const loop: FetchLoop = {
    schedule(waitMs, why) {
      if (isStopped || running !== undefined) return undefined;
      const now = clock.now();
      if (wait !== undefined && wait.at <= now + waitMs) return wait.at - now;
      loop.cancelWait();
      log.debug(`Fetching the device list in ${seconds(waitMs)} s: ${why}`);
      wait = {
        at: now + waitMs,
        cancel: clock.after(waitMs, () => {
          wait = undefined;
          void loop.run();
        }),
      };
      return waitMs;
    },
    run() {
      if (isStopped) return Promise.resolve();
      if (running !== undefined) return running;
      loop.cancelWait();
      lastFetchAt = clock.now();
      const current = new AbortController();
      controller = current;
      running = fetchSafely(dependencies, current.signal).then((result) => {
        if (current.signal.aborted) return;
        running = undefined;
        controller = undefined;
        handle(result);
      });
      return running;
    },
    cancelWait() {
      wait?.cancel();
      wait = undefined;
    },
    stop() {
      isStopped = true;
      loop.cancelWait();
      controller?.abort();
      controller = undefined;
      running = undefined;
    },
    isRunning: () => running !== undefined,
    isWaiting: () => wait !== undefined,
    sinceLastFetch: () => clock.now() - lastFetchAt,
  };
  return loop;
}

/** Records a fetch; returns why it failed, if it did. */
function record(
  state: ListState,
  result: ListFetchResult,
  received: (devices: unknown) => void,
): string | undefined {
  const isStale = state.isStale;
  state.isStale = false;
  const reading = read(result);
  state.hasFailed = !reading.ok;
  state.isRefused = isRefusal(reading);
  if (!reading.ok) {
    state.held = undefined;
    return reading.message;
  }
  // A list fetched while a different revision was announced is not trusted.
  state.held = isStale ? undefined : reading.revision;
  state.listed = reading.listed;
  // A valid fetch is authoritative: a revision above the one announced
  // means an announcement was lost, so it becomes the one announced.
  if (
    state.held !== undefined &&
    state.announced !== undefined &&
    state.held > state.announced
  ) {
    state.announced = state.held;
    state.previous = state.held;
  }
  const isAnnounced =
    state.held !== undefined && state.held === state.announced;
  if ((reading.listed !== undefined || isAnnounced) && result.ok) {
    received(result.devices);
  }
  return undefined;
}

/** After a fetch: tries again while the list differs, warning once. */
function settle(
  state: ListState,
  failure: string | undefined,
  loop: FetchLoop,
  { random, log, account }: DeviceListSyncDependencies,
): void {
  const { isAnnouncedDuring } = state;
  state.isAnnouncedDuring = false;
  if (failure === undefined) state.isFailing = false;
  if (!differs(state)) {
    state.retries = 0;
    return;
  }
  // Announced during a fetch that worked: the newer list is fetched now.
  if (isAnnouncedDuring && failure === undefined) {
    void loop.run();
    return;
  }
  if (state.isRefused) {
    const message = `Could not fetch the device list ${account}: ${String(failure)}. It is not fetched again until the service announces a change, Refresh device list is pressed in a node's editor, or the flow is deployed again; until then state is sent for every device.`;
    if (state.isFailing) log.debug(message);
    else log.warn(message);
    state.isFailing = true;
    return;
  }
  state.retries += 1;
  const retryIn =
    loop.schedule(backoff(state.retries, random), 'trying again') ?? 0;
  if (failure === undefined) return;
  const message = `Could not fetch the device list ${account}: ${failure}. Trying again in ${seconds(retryIn)} s; until then state is sent for every device.`;
  if (state.isFailing) log.debug(message);
  else log.warn(message);
  state.isFailing = true;
}

/**
 * Records a revision announced: one that differs from the previous
 * announcement means the list held is no longer trusted, even at this
 * revision, nor the list of a fetch running.
 */
function noteChange(state: ListState, revision: number, loop: FetchLoop): void {
  if (state.previous !== undefined && state.previous !== revision) {
    state.held = undefined;
    state.isStale = loop.isRunning();
  }
  state.previous = revision;
}

/** A wait is set already, or the service refused the credentials. */
const isHeldOff = (state: ListState, loop: FetchLoop): boolean =>
  loop.isWaiting() || state.isRefused;

/** The random wait at start is set: the first fetch has not started yet. */
const isStarting = (loop: FetchLoop): boolean =>
  loop.isWaiting() && loop.sinceLastFetch() === Number.POSITIVE_INFINITY;

/** Records an announced (or cleared) revision and applies the rule. */
function noteAnnounced(
  state: ListState,
  revision: number | undefined,
  loop: FetchLoop,
): void {
  if (revision !== undefined && !isRevision(revision)) return;
  if (revision === state.announced) return;
  state.announced = revision;
  // The same revision again, after a reconnect or a clear: nothing changed.
  const isRepeat = revision === state.previous;
  // A new revision starts the back-off afresh. During a fetch, the rule is
  // applied once it ends.
  if (!isRepeat) state.retries = 0;
  // A clear means the account was deleted: fail open, with nothing fetched.
  if (revision === undefined) return;
  noteChange(state, revision, loop);
  fetchFor(state, isRepeat, loop);
}

/** Fetches for an announced revision when the rule says so. */
function fetchFor(state: ListState, isRepeat: boolean, loop: FetchLoop): void {
  if (loop.isRunning()) {
    if (!isRepeat) state.isAnnouncedDuring = true;
    return;
  }
  if (!differs(state)) {
    loop.cancelWait();
    return;
  }
  // The same revision again keeps a wait already set (a back-off, or the
  // start); after refused credentials, only a new revision fetches. The
  // wait at start is kept for any revision, so bridges that start
  // together still spread out.
  if ((isRepeat && isHeldOff(state, loop)) || isStarting(loop)) return;
  void loop.run();
}

/** What a sync knows before its first fetch and announcement. */
const initialState = (): ListState => ({
  announced: undefined,
  held: undefined,
  listed: undefined,
  previous: undefined,
  isStale: false,
  isAnnouncedDuring: false,
  retries: 0,
  isFailing: false,
  hasFailed: false,
  isRefused: false,
});

export function createDeviceListSync(
  dependencies: DeviceListSyncDependencies,
): DeviceListSync {
  const { random, clock } = dependencies;
  let lastRefreshAt = Number.NEGATIVE_INFINITY;
  const state = initialState();
  const loop = createFetchLoop(dependencies, (result) => {
    settle(
      state,
      record(state, result, dependencies.received),
      loop,
      dependencies,
    );
  });
  return {
    start() {
      loop.schedule(jitter(START_JITTER_MS, random), 'starting');
    },
    fetchNow() {
      if (loop.isRunning()) return loop.run();
      const isRetryDue = state.retries > 0 && loop.isWaiting();
      const isTooSoon = loop.sinceLastFetch() < REFRESH_GAP_MS;
      return isRetryDue || isTooSoon ? Promise.resolve() : loop.run();
    },
    refreshNow() {
      if (loop.isRunning()) return loop.run();
      const now = clock.now();
      if (now - lastRefreshAt < REFRESH_GAP_MS) return Promise.resolve();
      lastRefreshAt = now;
      // run() cancels any wait; the back-off count is kept, so presses on
      // a failing service do not make the retries come sooner.
      return loop.run();
    },
    stop() {
      loop.stop();
    },
    announced(revision) {
      noteAnnounced(state, revision, loop);
    },
    disconnected() {
      state.announced = undefined;
    },
    isCurrent() {
      const { held, announced } = state;
      return held !== undefined && held === announced;
    },
    lacks(endpointId) {
      const { listed, held, announced } = state;
      if (held === undefined || held !== announced) return false;
      const id = canonicalEndpointId(endpointId);
      return id !== undefined && listed?.has(id) !== true;
    },
    isMissing(endpointId) {
      const { listed, held, announced } = state;
      if (listed === undefined || held === undefined || held !== announced) {
        return false;
      }
      const id = canonicalEndpointId(endpointId);
      return id !== undefined && !listed.has(id);
    },
  };
}
