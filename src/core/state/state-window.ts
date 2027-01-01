/**
 * Sends each device's state changes with a leading edge and a merged
 * window: the first change goes at once and opens a window; changes that
 * arrive while it is open are merged and sent together when it closes,
 * which opens the next window. So a single change is never delayed, and a
 * burst becomes at most one message per window. Merging: a later value
 * replaces an earlier one, changes (the *Delta properties) are summed, and
 * a colour replaces a colour temperature and the other way round.
 * Runs on the injected clock, in memory.
 */
import { guard } from '../errors.js';
import type { StateProperties, StateUpdate } from '../model.js';
import type { Clock } from '../ports.js';

import { DELTA_PROPERTIES, type IsOutdated } from './device-state.js';

/** How long changes are gathered after a send. */
export const STATE_WINDOW_MS = 500;

const COLOUR = ['colorHue', 'colorSaturation', 'colorBrightness'];
const COLOUR_TEMPERATURE = 'colorTemperature';

export interface StateWindowDependencies {
  readonly clock: Clock;
  readonly send: (update: StateUpdate, deviceName: unknown) => void;
  readonly log: (message: string) => void;
  /** Where an error while sending goes. */
  readonly reportError: (error: Error) => void;
}

export interface StateWindow {
  /** Sends the update now, or merges it into the device's open window. */
  readonly reportState: (update: StateUpdate, deviceName: unknown) => void;
  /** Closes every window; merged changes not yet sent are dropped. */
  readonly stopReporting: () => void;
  /**
   * Drops the merged changes not yet sent (the windows stay open) and
   * returns the devices they were for.
   */
  readonly dropPending: () => string[];
  /**
   * Drops from the merged changes not yet sent the properties a new device
   * list made out of date (the windows stay open).
   */
  readonly dropOutdated: (isOutdated: IsOutdated) => void;
}

interface Pending {
  readonly messageId: string;
  readonly state: StateProperties;
  readonly deviceName: unknown;
}

interface OpenWindow {
  readonly cancel: () => void;
  pending?: Pending;
}

/** Merges a later state into an earlier one. */
export function mergeState(
  earlier: StateProperties,
  later: StateProperties,
): StateProperties {
  const names = Object.keys(later);
  const isColour = names.some((name) => COLOUR.includes(name));
  const isTemperature = names.includes(COLOUR_TEMPERATURE);
  const replaced = (name: string): boolean =>
    (isColour && name === COLOUR_TEMPERATURE) ||
    (isTemperature && COLOUR.includes(name));
  const merged: Record<string, unknown> = Object.fromEntries(
    Object.entries(earlier).filter(([name]) => !replaced(name)),
  );
  for (const [name, value] of Object.entries(later)) {
    const before = merged[name];
    merged[name] =
      DELTA_PROPERTIES.has(name) &&
      typeof before === 'number' &&
      typeof value === 'number'
        ? before + value
        : value;
  }
  return merged;
}

/** Drops the merged changes of open windows; returns their devices. */
function dropPending(windows: ReadonlyMap<string, OpenWindow>): string[] {
  const dropped: string[] = [];
  for (const [endpointId, window] of windows) {
    if (window.pending === undefined) continue;
    window.pending = undefined;
    dropped.push(endpointId);
  }
  return dropped;
}

/** Drops the out-of-date properties from the open windows' merged changes. */
function dropOutdated(
  windows: ReadonlyMap<string, OpenWindow>,
  isOutdated: IsOutdated,
): void {
  for (const [endpointId, window] of windows) {
    const { pending } = window;
    if (pending === undefined) continue;
    const state = Object.fromEntries(
      Object.entries(pending.state).filter(
        ([name]) => !isOutdated(endpointId, name),
      ),
    );
    window.pending =
      Object.keys(state).length > 0 ? { ...pending, state } : undefined;
  }
}

export function createStateWindow({
  clock,
  send,
  log,
  reportError,
}: StateWindowDependencies): StateWindow {
  const windows = new Map<string, OpenWindow>();

  function open(endpointId: string): void {
    const cancel = clock.after(
      STATE_WINDOW_MS,
      guard('state-report', reportError, () => {
        close(endpointId);
      }),
    );
    windows.set(endpointId, { cancel });
  }

  /** At the end of a window: send what was merged and open the next one. */
  function close(endpointId: string): void {
    const pending = windows.get(endpointId)?.pending;
    windows.delete(endpointId);
    if (!pending) return;
    open(endpointId);
    send(
      { endpointId, messageId: pending.messageId, state: pending.state },
      pending.deviceName,
    );
  }

  return {
    reportState(update, deviceName) {
      const { endpointId, messageId, state } = update;
      const window = windows.get(endpointId);
      if (!window) {
        open(endpointId);
        send(update, deviceName);
        return;
      }
      const earlier = window.pending?.state ?? {};
      if (window.pending) {
        log(
          `State update ${window.pending.messageId} merged with ${messageId}`,
        );
      }
      window.pending = {
        messageId,
        state: mergeState(earlier, state),
        deviceName,
      };
    },
    stopReporting() {
      for (const window of windows.values()) window.cancel();
      windows.clear();
    },
    dropPending: () => dropPending(windows),
    dropOutdated: (isOutdated) => {
      dropOutdated(windows, isOutdated);
    },
  };
}
