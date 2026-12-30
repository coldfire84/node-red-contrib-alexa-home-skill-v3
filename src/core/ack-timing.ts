/**
 * When each command arrived, so a manual acknowledgement that comes after
 * the service has stopped waiting can be pointed out. Entries are dropped
 * when answered, and old ones when new commands arrive, so the memory used
 * stays small.
 */
import type { Clock } from './ports.js';

/** Entries older than this many acknowledgement windows are dropped. */
const KEEP_WINDOWS = 30;

export interface AckTiming {
  /** Notes that a command with this ID arrived now. */
  readonly received: (messageId: unknown) => void;
  /**
   * Notes the answer; returns how long after the command it came when that
   * is longer than the window, else undefined.
   */
  readonly lateBy: (messageId: string) => number | undefined;
}

export function createAckTiming(clock: Clock, windowMs: number): AckTiming {
  const arrivals = new Map<string, number>();
  return {
    received(messageId) {
      if (typeof messageId !== 'string') return;
      const now = clock.now();
      for (const [id, at] of arrivals) {
        if (now - at <= windowMs * KEEP_WINDOWS) break;
        arrivals.delete(id);
      }
      arrivals.set(messageId, now);
    },
    lateBy(messageId) {
      const at = arrivals.get(messageId);
      arrivals.delete(messageId);
      if (at === undefined) return undefined;
      const elapsed = clock.now() - at;
      return elapsed > windowMs ? elapsed : undefined;
    },
  };
}
