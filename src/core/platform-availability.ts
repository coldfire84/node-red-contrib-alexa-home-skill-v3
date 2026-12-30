/**
 * What the add-in believes about the service's availability, from its
 * retained record on `availability/platform` (see protocol/platform.ts).
 *
 * - confirming: from each CONNACK until the record has been read, or there
 *   is clearly none: the first record, or CONFIRM_AFTER_SUBACK_MS after the
 *   broker granted the subscription, or CONFIRM_AFTER_CONNACK_MS after the
 *   CONNACK (an answer that never comes), whichever is first. The broker
 *   sends a retained record straight after the grant, so a short wait
 *   covers it. While confirming, state is held: a reconnect while the
 *   service is down must not send it state it cannot take.
 * - unknown: no record, a cleared one, or a refused subscription. Treated
 *   as online: services before 0.60 never publish one, and the broker keeps
 *   nothing across a restart.
 * - online, offline: what the service last said.
 *
 * A record that cannot be read never reaches here (the adapter ignores
 * it), so it changes nothing. Pure: the clock comes in.
 */
import type { PlatformReport } from './model.js';
import type { Clock } from './ports.js';

/** How long to wait for a retained record after the subscription is granted. */
export const CONFIRM_AFTER_SUBACK_MS = 2000;
/** The longest a connection stays confirming, whatever the broker answers. */
export const CONFIRM_AFTER_CONNACK_MS = 5000;

export type PlatformStatus = 'confirming' | 'unknown' | 'online' | 'offline';

/** Whether state may be sent: unknown counts as online. */
export const isServing = (status: PlatformStatus): boolean =>
  status === 'unknown' || status === 'online';

export interface PlatformAvailability {
  readonly status: PlatformStatus;
  /** A CONNACK: confirming again, until the record is read. */
  connecting(): void;
  /** The broker answered the subscription for the record. */
  subscribed(isGranted: boolean): void;
  /** The record arrived. */
  received(report: PlatformReport): void;
  /** The connection went: nothing is known until the next CONNACK. */
  disconnected(): void;
  /** The session ends. */
  stop(): void;
}

export function createPlatformAvailability({
  clock,
  changed,
}: {
  readonly clock: Clock;
  /** Called on every change of status, with the one before it. */
  readonly changed: (previous: PlatformStatus, next: PlatformStatus) => void;
}): PlatformAvailability {
  let status: PlatformStatus = 'confirming';
  let timers: (() => void)[] = [];

  const stopTimers = (): void => {
    for (const cancel of timers) cancel();
    timers = [];
  };
  const become = (next: PlatformStatus): void => {
    if (next !== 'confirming') stopTimers();
    if (next === status) return;
    const previous = status;
    status = next;
    changed(previous, next);
  };
  /** Ends confirming as unknown, if it is still confirming. */
  const settleUnknown = (): void => {
    if (status === 'confirming') become('unknown');
  };
  const wait = (delayMs: number): void => {
    const cancel = clock.after(delayMs, () => {
      // A timer that has run is not cancelled again.
      timers = timers.filter((other) => other !== cancel);
      settleUnknown();
    });
    timers.push(cancel);
  };

  return {
    get status() {
      return status;
    },
    connecting() {
      stopTimers();
      become('confirming');
      wait(CONFIRM_AFTER_CONNACK_MS);
    },
    subscribed(isGranted) {
      if (status !== 'confirming') return;
      if (isGranted) wait(CONFIRM_AFTER_SUBACK_MS);
      else settleUnknown();
    },
    received(report) {
      become(report ?? 'unknown');
    },
    disconnected() {
      stopTimers();
      become('confirming');
    },
    stop: stopTimers,
  };
}
