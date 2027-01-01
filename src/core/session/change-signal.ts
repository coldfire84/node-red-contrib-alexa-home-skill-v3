/**
 * A change signal for the editor's Devices sidebar: says that an account's
 * status or device list changed, and nothing else (no counts, names or
 * times), so an open sidebar reads the figures through its
 * read-protected routes. Changes are gathered and told at most once per
 * SIGNAL_GAP_MS, on the trailing edge, so the last change always lands;
 * a list change wins over a status change in the same gap. Closing stops
 * the timer, tells one list change (the account went or changed) and
 * ignores every later change. Pure: the clock and `publish` are given.
 */
import type { Clock } from '../ports.js';
import type { ChangeKind } from './types.js';

/** The least time between two signals for one account. */
export const SIGNAL_GAP_MS = 2000;

export interface ChangeSignal {
  readonly changed: (what: ChangeKind) => void;
  readonly close: () => void;
}

export function createChangeSignal(
  clock: Clock,
  publish: (what: ChangeKind) => void,
): ChangeSignal {
  let pending: ChangeKind | undefined;
  let stop: (() => void) | undefined;
  let isClosed = false;
  const flush = (): void => {
    stop = undefined;
    const what = pending;
    pending = undefined;
    if (what !== undefined) publish(what);
  };
  return {
    changed(what) {
      if (isClosed) return;
      pending = pending === 'list' ? 'list' : what;
      stop ??= clock.after(SIGNAL_GAP_MS, flush);
    },
    close() {
      if (isClosed) return;
      isClosed = true;
      stop?.();
      stop = undefined;
      pending = undefined;
      publish('list');
    },
  };
}
