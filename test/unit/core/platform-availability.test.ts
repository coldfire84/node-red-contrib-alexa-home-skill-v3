import { describe, expect, it } from 'vitest';

import {
  CONFIRM_AFTER_CONNACK_MS,
  CONFIRM_AFTER_SUBACK_MS,
  createPlatformAvailability,
  isServing,
  type PlatformStatus,
} from '../../../src/core/platform-availability.js';

import { fakeClock } from './fake-clock.js';

function setup() {
  const { time, timers, clock } = fakeClock();
  const changes: [PlatformStatus, PlatformStatus][] = [];
  const platform = createPlatformAvailability({
    clock,
    changed: (previous, next) => changes.push([previous, next]),
  });
  /** Moves time on and runs the timers that are due. */
  const advance = (ms: number): void => {
    time.now += ms;
    for (const timer of timers.filter(({ at }) => at <= time.now)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.run();
    }
  };
  return { platform, changes, timers, advance };
}

describe('createPlatformAvailability', () => {
  it('serves only when unknown or online', () => {
    expect(isServing('unknown')).toBe(true);
    expect(isServing('online')).toBe(true);
    expect(isServing('confirming')).toBe(false);
    expect(isServing('offline')).toBe(false);
  });

  it('confirms with the first record', () => {
    const { platform, changes, timers } = setup();
    platform.connecting();
    platform.subscribed(true);
    platform.received('offline');
    expect(platform.status).toBe('offline');
    expect(changes).toEqual([['confirming', 'offline']]);
    expect(timers).toHaveLength(0);
  });

  it('is unknown 2 s after the grant when no record comes', () => {
    const { platform, advance } = setup();
    platform.connecting();
    advance(1000);
    platform.subscribed(true);
    advance(CONFIRM_AFTER_SUBACK_MS - 1);
    expect(platform.status).toBe('confirming');
    advance(1);
    expect(platform.status).toBe('unknown');
  });

  it('is unknown 5 s after CONNACK when the broker never answers', () => {
    const { platform, advance } = setup();
    platform.connecting();
    advance(CONFIRM_AFTER_CONNACK_MS - 1);
    expect(platform.status).toBe('confirming');
    advance(1);
    expect(platform.status).toBe('unknown');
  });

  it('is unknown at once when the subscription is refused', () => {
    const { platform, timers } = setup();
    platform.connecting();
    platform.subscribed(false);
    expect(platform.status).toBe('unknown');
    expect(timers).toHaveLength(0);
  });

  it('reads a cleared record as unknown, and reports each change once', () => {
    const { platform, changes } = setup();
    platform.connecting();
    platform.received('online');
    platform.received('online');
    platform.received(undefined);
    platform.disconnected();
    expect(changes).toEqual([
      ['confirming', 'online'],
      ['online', 'unknown'],
      ['unknown', 'confirming'],
    ]);
  });

  it('forgets the waits of a connection that went, and of a stopped session', () => {
    const { platform, timers } = setup();
    platform.connecting();
    platform.subscribed(true);
    platform.disconnected();
    expect(timers).toHaveLength(0);
    platform.connecting();
    platform.stop();
    expect(timers).toHaveLength(0);
    expect(platform.status).toBe('confirming');
  });

  it('ignores a grant once confirmed', () => {
    const { platform, timers } = setup();
    platform.connecting();
    platform.received('online');
    platform.subscribed(true);
    expect(timers).toHaveLength(0);
  });
});

describe('createPlatformAvailability: timers', () => {
  it('never cancels a timer that has already run', () => {
    let now = 0;
    const timers: { at: number; run: () => void; hasRun: boolean }[] = [];
    const cancelledAfterRun: number[] = [];
    const platform = createPlatformAvailability({
      clock: {
        now: () => now,
        after: (delayMs, run) => {
          const timer = { at: now + delayMs, run, hasRun: false };
          timers.push(timer);
          return () => {
            if (timer.hasRun) cancelledAfterRun.push(timer.at);
          };
        },
      },
      changed: () => undefined,
    });
    platform.connecting();
    platform.subscribed(true);
    const first = timers.toSorted((left, right) => left.at - right.at)[0];
    if (first === undefined) throw new Error('no timer');
    now = first.at;
    first.hasRun = true;
    first.run();
    platform.connecting();
    platform.received('online');
    expect(cancelledAfterRun).toEqual([]);
  });

  it('starts the wait afresh on a second connect', () => {
    const { platform, advance } = setup();
    platform.connecting();
    advance(CONFIRM_AFTER_CONNACK_MS - 1);
    platform.connecting();
    advance(1);
    expect(platform.status).toBe('confirming');
    advance(CONFIRM_AFTER_CONNACK_MS - 1);
    expect(platform.status).toBe('unknown');
  });
});
