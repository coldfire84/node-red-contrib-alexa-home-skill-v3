/**
 * The command IDs a session has taken, so a command delivered twice is
 * acted on once. An ID is recorded before the command reaches any node; a
 * repeat is ignored silently. IDs are kept for at least ten minutes, and
 * the last thousand are kept whatever their age: whichever keeps more, up
 * to COMMAND_ID_MAX_KEPT in all. Older ones are forgotten on a timer, so an
 * idle session does not hold a burst's IDs for ever. Each ID is kept as its
 * SHA-256 digest, so however long an ID is, it is recorded in a fixed size. Memory only: the service sends a command to one
 * session, never again after it ends, so nothing needs to outlive it.
 */
import { createHash } from 'node:crypto';

import type { Clock } from './ports.js';

/** How long an ID is kept at least: ten minutes. */
export const COMMAND_ID_KEEP_MS = 600_000;

/** How many of the latest IDs are kept, however old. */
export const COMMAND_ID_KEEP_COUNT = 1000;

/**
 * The most IDs kept at once, whatever their age: past it, the oldest is
 * forgotten, so a burst of commands cannot grow the record without bound
 * (ten thousand digests: a megabyte or two).
 */
export const COMMAND_ID_MAX_KEPT = 10_000;

/** The fixed-size key an ID is kept under. */
const keyOf = (commandId: string): string =>
  createHash('sha256').update(commandId).digest('base64');

export interface SeenCommands {
  /**
   * Records a command ID: true the first time, false for a repeat (which
   * changes nothing, so a repeat never extends how long the ID is kept).
   */
  record(commandId: string): boolean;
  /** Stops the timer that forgets old IDs (the session has ended). */
  stop(): void;
}

export function createSeenCommands(
  clock: Clock,
  keep: {
    readonly ms: number;
    readonly count: number;
    readonly max: number;
  } = {
    ms: COMMAND_ID_KEEP_MS,
    count: COMMAND_ID_KEEP_COUNT,
    max: COMMAND_ID_MAX_KEPT,
  },
): SeenCommands {
  /** When each ID (by its key) was first seen, oldest first. */
  const seen = new Map<string, number>();
  let cancel: (() => void) | undefined;

  /** Forgets the oldest IDs beyond the count that are older than the time. */
  function forget(): void {
    const now = clock.now();
    for (const [commandId, at] of seen) {
      if (seen.size <= keep.count || now - at < keep.ms) return;
      seen.delete(commandId);
    }
  }

  /** Looks again later while some IDs may still be forgotten. */
  function schedule(): void {
    if (cancel || seen.size <= keep.count) return;
    cancel = clock.after(keep.ms, () => {
      cancel = undefined;
      forget();
      schedule();
    });
  }

  return {
    record(commandId) {
      const key = keyOf(commandId);
      forget();
      if (seen.has(key)) return false;
      seen.set(key, clock.now());
      // Past the most kept: the oldest goes, however recent.
      if (seen.size > keep.max) {
        const [oldest] = seen.keys();
        if (oldest !== undefined) seen.delete(oldest);
      }
      schedule();
      return true;
    },
    stop() {
      cancel?.();
      cancel = undefined;
    },
  };
}
