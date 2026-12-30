/**
 * Notices when the connection keeps being taken over: connections that end
 * soon after they start, several times in a few minutes. The usual
 * cause is another running copy of this Node-RED (a
 * restored backup, a cloned container) with the same install ID, and so
 * the same MQTT client ID: the broker keeps one connection per client ID,
 * and each copy's reconnect takes it from the other. The user is told once
 * what to do, and the nodes say so until a connection lasts. Nothing
 * depends on anyone reading Node-RED: each copy still reports availability on
 * every connect, so the service sees the takeovers too.
 */
import type { ConnectionStatus } from './model.js';
import type { Clock, Logger } from './ports.js';

const MINUTE_MS = 60_000;

/**
 * How long a connection must last to count as stable (90 s): the same
 * threshold the transport uses to stop backing off. It is longer than the
 * longest wait between attempts (60 s, 72 s with the transport's random
 * jitter), so a copy that takes the connection
 * back after the longest wait still ends a connection that counts as short.
 */
export const STABLE_CONNECTION_MS = 90_000;

/** The span in which short connections are counted (five minutes). */
export const TAKEOVER_WINDOW_MS = 300_000;

/** How many short connections in the span make it a takeover. */
export const TAKEOVERS_TO_WARN = 3;

export const TAKEN_OVER: ConnectionStatus = {
  text: 'taken over: stop the other copy with this install ID',
  shape: 'ring',
  fill: 'red',
};

/** What the account node logs, with how to recover. */
export const TAKEN_OVER_ERROR = `The connection to the service keeps ending soon after it starts (${String(TAKEOVERS_TO_WARN)} times within ${String(TAKEOVER_WINDOW_MS / MINUTE_MS)} minutes). This usually means another Node-RED with the same install ID is connected to this account: a copy of this Node-RED's user directory, such as a restored backup or a cloned container. The MQTT server allows one connection per install ID, so the two keep taking it from each other. Stop or disable the copy you do not want. Do not delete the install ID file of a running copy to fix this: that copy would get a new install ID, both would then stay connected, and both would act on every command. Only if you want two separate installs on this account: stop the copy, delete the file .alexa-smart-home-installs.json in its user directory (~/.node-red by default), and start it again; both installs will then receive every command.`;

export interface TakeoverWatch {
  /** A connection started: the status to show for it. */
  connected(): ConnectionStatus | undefined;
  /** The connection ended. */
  lost(): void;
  /** Whether a takeover is suspected (the nodes show TAKEN_OVER). */
  readonly isSuspected: boolean;
  /** Stops the timer of a connection still running (the session ends). */
  stop(): void;
}

export function createTakeoverWatch({
  clock,
  log,
  setStatus,
  stableStatus,
}: {
  readonly clock: Clock;
  readonly log: Logger;
  readonly setStatus: (status: ConnectionStatus) => void;
  /** Shown when a suspected takeover clears on a connection that lasts. */
  readonly stableStatus: ConnectionStatus;
}): TakeoverWatch {
  let connectedAt: number | undefined;
  let shortEnds: number[] = [];
  let isSuspected = false;
  let cancelStable: (() => void) | undefined;

  const stop = (): void => {
    cancelStable?.();
    cancelStable = undefined;
  };

  /** The connection lasted: whatever happened before is over. */
  const settle = (): void => {
    shortEnds = [];
    if (!isSuspected) return;
    isSuspected = false;
    log.info('The connection to the service is stable again.');
    setStatus(stableStatus);
  };

  return {
    connected() {
      stop();
      connectedAt = clock.now();
      if (!isSuspected) return undefined;
      // Only a suspected takeover needs to know the moment a connection
      // has lasted, to clear the nodes' status.
      cancelStable = clock.after(STABLE_CONNECTION_MS, () => {
        cancelStable = undefined;
        settle();
      });
      return TAKEN_OVER;
    },
    lost() {
      stop();
      if (connectedAt === undefined) return;
      const now = clock.now();
      const lasted = now - connectedAt;
      connectedAt = undefined;
      if (lasted >= STABLE_CONNECTION_MS) {
        settle();
        return;
      }
      shortEnds = [...shortEnds, now].filter(
        (at) => now - at < TAKEOVER_WINDOW_MS,
      );
      if (shortEnds.length < TAKEOVERS_TO_WARN || isSuspected) return;
      isSuspected = true;
      log.error(TAKEN_OVER_ERROR);
    },
    get isSuspected() {
      return isSuspected;
    },
    stop,
  };
}
