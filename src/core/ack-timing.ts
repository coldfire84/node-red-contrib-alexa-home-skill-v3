/**
 * When each command arrived, for each device it names (a Google execution
 * can name several under one ID), so the answer can say how long the
 * command took to handle, and a manual acknowledgement that comes after the
 * service has stopped waiting can be pointed out. A command still without
 * an answer when the window ends is told to `timedOut`, once, when the
 * window ends (a timer waits for the oldest), or sooner if read. Entries are
 * dropped when answered, and old ones when new commands arrive, so the
 * memory used stays small.
 */
import type { Clock } from './ports.js';

/** Entries older than this many acknowledgement windows are dropped. */
const KEEP_WINDOWS = 30;

export interface AckTiming {
  /** Notes that a command with this ID arrived now for this device. */
  readonly received: (messageId: unknown, endpointId: unknown) => void;
  /**
   * Notes the answer for the device; returns how long after the command it
   * came, in milliseconds, or undefined for a command it has no record of
   * (for example one that arrived before Node-RED restarted).
   */
  readonly answered: (
    messageId: string,
    endpointId: unknown,
  ) => number | undefined;
  /** Tells `timedOut` of the commands whose window has ended unanswered. */
  readonly settle: () => void;
  /** Stops the timer: the session ends. */
  readonly stop: () => void;
}

/** One entry per command and device. */
const keyOf = (messageId: string, endpointId: unknown): string =>
  JSON.stringify([messageId, String(endpointId)]);

/** Drops the entries, oldest first, while `isOld`; returns how many. */
function dropOld(
  entries: Map<string, number>,
  isOld: (at: number) => boolean,
): number {
  let dropped = 0;
  for (const [key, at] of entries) {
    if (!isOld(at)) break;
    entries.delete(key);
    dropped += 1;
  }
  return dropped;
}

export function createAckTiming(
  clock: Clock,
  windowMs: number,
  timedOut: (count: number) => void = () => undefined,
): AckTiming {
  const arrivals = new Map<string, number>();
  /** The arrivals not yet answered nor told to timedOut, oldest first. */
  const waiting = new Map<string, number>();
  const settle = (): void => {
    const now = clock.now();
    const count = dropOld(waiting, (at) => now - at > windowMs);
    if (count > 0) timedOut(count);
  };
  let stopTimer: (() => void) | undefined;
  /** Waits until just past the oldest waiting command's window. */
  const arm = (): void => {
    const [oldest] = waiting.values();
    if (stopTimer !== undefined || oldest === undefined) return;
    const due = Math.max(0, oldest + windowMs + 1 - clock.now());
    stopTimer = clock.after(due, () => {
      stopTimer = undefined;
      settle();
      arm();
    });
  };
  return {
    received(messageId, endpointId) {
      if (typeof messageId !== 'string') return;
      settle();
      const now = clock.now();
      dropOld(arrivals, (at) => now - at > windowMs * KEEP_WINDOWS);
      const key = keyOf(messageId, endpointId);
      arrivals.set(key, now);
      waiting.delete(key);
      waiting.set(key, now);
      arm();
    },
    answered(messageId, endpointId) {
      // A late answer still counts its command as not answered in time.
      settle();
      const key = keyOf(messageId, endpointId);
      const at = arrivals.get(key);
      arrivals.delete(key);
      waiting.delete(key);
      return at === undefined ? undefined : Math.max(0, clock.now() - at);
    },
    settle,
    stop: (): void => {
      stopTimer?.();
      stopTimer = undefined;
    },
  };
}
