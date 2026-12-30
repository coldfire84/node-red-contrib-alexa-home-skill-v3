/**
 * When each command arrived, for each device it names (a Google execution
 * can name several under one ID), so the answer can say how long the
 * command took to handle, and a manual acknowledgement that comes after the
 * service has stopped waiting can be pointed out. Entries are dropped when
 * answered, and old ones when new commands arrive, so the memory used
 * stays small.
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
}

/** One entry per command and device. */
const keyOf = (messageId: string, endpointId: unknown): string =>
  JSON.stringify([messageId, String(endpointId)]);

export function createAckTiming(clock: Clock, windowMs: number): AckTiming {
  const arrivals = new Map<string, number>();
  return {
    received(messageId, endpointId) {
      if (typeof messageId !== 'string') return;
      const now = clock.now();
      for (const [key, at] of arrivals) {
        if (now - at <= windowMs * KEEP_WINDOWS) break;
        arrivals.delete(key);
      }
      arrivals.set(keyOf(messageId, endpointId), now);
    },
    answered(messageId, endpointId) {
      const key = keyOf(messageId, endpointId);
      const at = arrivals.get(key);
      arrivals.delete(key);
      return at === undefined ? undefined : Math.max(0, clock.now() - at);
    },
  };
}
