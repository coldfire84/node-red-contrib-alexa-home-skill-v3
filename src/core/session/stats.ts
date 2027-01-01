/**
 * What the Devices sidebar says of an account's use since Node-RED
 * started: when it connected or went offline, how often it reconnected,
 * how many commands reached a node here, how quickly the last
 * RECENT_ANSWERS of them were answered, and how many were not answered in
 * time. Counters and one fixed ring, in memory only: a restart starts
 * again, and nothing of it is sent anywhere but the editor. Each write is
 * constant time; the median and the slowest are worked out when read.
 * Pure.
 */
import type { Clock } from '../ports.js';

/** The answer times kept: the last this many answered commands. */
export const RECENT_ANSWERS = 50;

/** The answer times of the last RECENT_ANSWERS answered commands. */
interface AnswerTimes {
  /** How many answers the figures cover: up to RECENT_ANSWERS. */
  readonly count: number;
  /** RECENT_ANSWERS, so the editor need not keep its own copy. */
  readonly kept: number;
  readonly medianMs: number;
  readonly slowestMs: number;
}

/** The figures, as the sidebar reads them. */
export interface StatsReading {
  /** When counting started: the account node's first deploy since start. */
  readonly since: number;
  /** When the current connection was made; null while not connected. */
  readonly connectedAt: number | null;
  /** When the last connection went; null before any went. */
  readonly disconnectedAt: number | null;
  /** Connections made again after one was lost. */
  readonly reconnects: number;
  /** Commands that reached a command node here, each once. */
  readonly commands: number;
  /** Commands the flows did not answer before the service stopped waiting. */
  readonly unanswered: number;
  /** Null until a command is answered. */
  readonly answers: AnswerTimes | null;
}

export interface SessionStats {
  /** A connection is made; `isAgain` after one was lost. */
  connected(isAgain: boolean): void;
  disconnected(): void;
  /** A command reached a command node here. */
  routed(): void;
  /** A command was answered, handledMs after it arrived. */
  answered(handledMs: number): void;
  /** Commands not answered in time. */
  timedOut(count: number): void;
  read(): StatsReading;
}

const ascending = (left: number, right: number): number => left - right;

/** The median and the slowest of the times kept. */
function answerTimes(times: readonly number[]): AnswerTimes | null {
  if (times.length === 0) return null;
  const sorted = [...times].sort(ascending);
  const middle = Math.floor(sorted.length / 2);
  const medianMs =
    sorted.length % 2 === 1
      ? (sorted[middle] ?? 0)
      : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  return {
    count: sorted.length,
    kept: RECENT_ANSWERS,
    medianMs: Math.round(medianMs),
    slowestMs: sorted.at(-1) ?? 0,
  };
}

/** The stats, telling `changed` after each change. */
export const watchStats = (
  stats: SessionStats,
  changed: () => void,
): SessionStats => {
  return {
    connected: (isAgain) => {
      stats.connected(isAgain);
      changed();
    },
    disconnected: () => {
      stats.disconnected();
      changed();
    },
    routed: () => {
      stats.routed();
      changed();
    },
    answered: (handledMs) => {
      stats.answered(handledMs);
      changed();
    },
    timedOut: (count) => {
      stats.timedOut(count);
      changed();
    },
    read: () => stats.read(),
  };
};

export function createSessionStats(clock: Clock): SessionStats {
  const since = clock.now();
  /** The last RECENT_ANSWERS times; `next` is where the next one goes. */
  const times: number[] = [];
  let next = 0;
  let connectedAt: number | null = null;
  let disconnectedAt: number | null = null;
  let reconnects = 0;
  let commands = 0;
  let unanswered = 0;
  return {
    connected(isAgain) {
      connectedAt = clock.now();
      if (isAgain) reconnects += 1;
    },
    disconnected() {
      if (connectedAt === null) return;
      connectedAt = null;
      disconnectedAt = clock.now();
    },
    routed() {
      commands += 1;
    },
    answered(handledMs) {
      times[next] = handledMs;
      next = (next + 1) % RECENT_ANSWERS;
    },
    timedOut(count) {
      unanswered += count;
    },
    read: () => ({
      since,
      connectedAt,
      disconnectedAt,
      reconnects,
      commands,
      unanswered,
      answers: answerTimes(times),
    }),
  };
}
