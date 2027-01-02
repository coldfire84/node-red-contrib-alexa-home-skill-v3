/*
 * Keeping the open sidebar current without reading on a timer. The
 * runtime tells the editors, over Node-RED's comms, that an account's
 * status or list changed (CHANGED_TOPIC, with nothing else in it); the
 * sidebar, while it is shown for that account, then reads the figures
 * through the read-protected routes. It also reads once on opening, on an
 * account switch and after the editor reconnects. One read runs at a
 * time, with at most one waiting; a failed read is tried again later,
 * longer after each failure, and not at all when it was refused.
 */

/** Which route a read uses: the status, or the overview with the rows. */
type ReadKind = 'status' | 'list';

/** How a read ended: it may be tried again after a failure. */
type ReadOutcome = 'done' | 'retry' | 'refused';

interface LiveOptions {
  readonly comms: CommsPort;
  readonly isShown: () => boolean;
  readonly accountId: () => string;
  readonly read: (kind: ReadKind, done: (outcome: ReadOutcome) => void) => void;
  /** Calls `run` once after `ms`; returns a function that cancels it. */
  readonly after: (ms: number, run: () => void) => () => void;
  /** The wait before a failed read is tried again. */
  readonly retryDelay: () => number;
  /** Once a minute while shown: the ages on the panel move on. */
  readonly tick: () => void;
}

/** A list read also reads the status, so it covers a status read. */
const mergeKind = (waiting: ReadKind | undefined, next: ReadKind): ReadKind =>
  waiting === 'list' || next === 'list' ? 'list' : 'status';

/** What a signal asks for; anything else reads the list. */
const kindOf = (data: unknown): ReadKind =>
  (data as { readonly what?: unknown } | null)?.what === 'status'
    ? 'status'
    : 'list';

/**
 * A reading with its server time moved on by the browser time since it was
 * read, never back (the browser's clock may be set back).
 */
function aged<Reading extends { readonly now: number }>(
  reading: Reading | undefined,
  elapsedMs: number,
): Reading | undefined {
  return reading === undefined
    ? undefined
    : { ...reading, now: reading.now + Math.max(0, elapsedMs) };
}

/**
 * The reads: one at a time, one waiting (a list wins over a status), and a
 * wait after a failure. `reset` drops the waiting read and the answer of
 * the one running (a generation number): the account changed.
 */
function createReadQueue(
  options: Pick<LiveOptions, 'read' | 'after' | 'retryDelay'>,
) {
  let waiting: ReadKind | undefined;
  let isBusy = false;
  let generation = 0;
  let cancelWait: (() => void) | undefined;
  const next = (): void => {
    if (isBusy || waiting === undefined) return;
    const kind = waiting;
    const mine = generation;
    waiting = undefined;
    isBusy = true;
    options.read(kind, (outcome) => {
      if (mine !== generation) return;
      if (outcome !== 'retry') {
        isBusy = false;
        next();
        return;
      }
      waiting = mergeKind(waiting, kind);
      cancelWait = options.after(options.retryDelay(), () => {
        cancelWait = undefined;
        isBusy = false;
        next();
      });
    });
  };
  return {
    ask(kind: ReadKind): void {
      waiting = mergeKind(waiting, kind);
      next();
    },
    reset(): void {
      generation += 1;
      waiting = undefined;
      isBusy = false;
      cancelWait?.();
      cancelWait = undefined;
    },
  };
}

/**
 * The signal subscription and the minute clock, both only while the
 * sidebar is shown for an account: one subscription, with one callback,
 * for the account shown.
 */
function createLive(options: LiveOptions) {
  const queue = createReadQueue(options);
  let topic: string | undefined;
  let stopClock: (() => void) | undefined;
  /** Starts the clock unless it runs. */
  const startClock = (): void => {
    if (stopClock !== undefined) return;
    stopClock = options.after(MS_PER_MINUTE, () => {
      stopClock = undefined;
      options.tick();
      sync();
      if (topic !== undefined) startClock();
    });
  };
  /** Subscribes for the account shown; unsubscribes when hidden. */
  const sync = (): void => {
    const id = options.accountId();
    const wanted =
      options.isShown() && id !== '' ? `${CHANGED_TOPIC}/${id}` : undefined;
    if (wanted === topic) return;
    if (topic !== undefined) options.comms.unsubscribe(topic, onSignal);
    stopClock?.();
    stopClock = undefined;
    topic = wanted;
    if (topic === undefined) return;
    options.comms.subscribe(topic, onSignal);
    startClock();
  };
  function onSignal(_topic: string, data: unknown): void {
    sync();
    if (topic !== undefined) queue.ask(kindOf(data));
  }
  /** The editor reconnected: signals may have been missed. */
  const onConnect = (): void => {
    if (topic !== undefined) queue.ask('list');
  };
  options.comms.on?.('connect', onConnect);
  return {
    /** The tab was shown, or the accounts changed: read once. */
    open: (): void => {
      sync();
      queue.ask('list');
    },
    /** Another account: the answers for the last one no longer count. */
    switched: (): void => {
      queue.reset();
      sync();
      queue.ask('list');
    },
    sync,
    stop: (): void => {
      queue.reset();
      if (topic !== undefined) options.comms.unsubscribe(topic, onSignal);
      topic = undefined;
      stopClock?.();
      stopClock = undefined;
      options.comms.off?.('connect', onConnect);
    },
  };
}
