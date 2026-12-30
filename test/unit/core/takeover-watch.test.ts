import { describe, expect, it, vi } from 'vitest';

import type { ConnectionStatus } from '../../../src/core/model.js';
import {
  STABLE_CONNECTION_MS,
  TAKEN_OVER,
  TAKEN_OVER_ERROR,
  TAKEOVERS_TO_WARN,
  TAKEOVER_WINDOW_MS,
  createTakeoverWatch,
} from '../../../src/core/takeover-watch.js';

import { fakeClock } from './fake-clock.js';

const STABLE: ConnectionStatus = {
  text: 'connected',
  shape: 'dot',
  fill: 'green',
};

function setup() {
  const { time, timers, clock } = fakeClock();
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const statuses: ConnectionStatus[] = [];
  const watch = createTakeoverWatch({
    clock,
    log,
    setStatus: (status) => statuses.push(status),
    stableStatus: STABLE,
  });
  /** A connection that lasts `ms`, then ends. */
  const session = (ms: number): ConnectionStatus | undefined => {
    const status = watch.connected();
    time.now += ms;
    watch.lost();
    return status;
  };
  return { watch, time, timers, log, statuses, session };
}

describe('createTakeoverWatch', () => {
  it('suspects a takeover after three short connections in five minutes, and says how to recover', () => {
    const { watch, log, session } = setup();
    session(5000);
    session(5000);
    expect(watch.isSuspected).toBe(false);
    session(5000);
    expect(watch.isSuspected).toBe(true);
    expect(log.error).toHaveBeenCalledExactlyOnceWith(TAKEN_OVER_ERROR);
    expect(TAKEN_OVER_ERROR).toContain('same install ID');
    // The fix is to stop the unwanted copy; a new install ID for a running
    // copy would leave both connected, both acting on every command.
    expect(TAKEN_OVER_ERROR).toContain(
      'Stop or disable the copy you do not want.',
    );
    expect(TAKEN_OVER_ERROR).toContain(
      'Do not delete the install ID file of a running copy',
    );
    expect(TAKEN_OVER_ERROR).toMatch(
      /Only if you want two separate installs.*\.alexa-smart-home-installs\.json.*both installs will then receive every command\./,
    );
    // Told once, not on every takeover.
    session(5000);
    expect(log.error).toHaveBeenCalledOnce();
  });

  it('shows the takeover on the next connection until one lasts', () => {
    const { watch, timers, statuses, log, session } = setup();
    for (let index = 0; index < TAKEOVERS_TO_WARN; index += 1) session(1000);
    expect(watch.connected()).toBe(TAKEN_OVER);
    expect(timers).toHaveLength(1);
    expect(timers[0]?.at).toBe(3000 + STABLE_CONNECTION_MS);
    timers.shift()?.run();
    expect(watch.isSuspected).toBe(false);
    expect(statuses).toEqual([STABLE]);
    expect(log.info).toHaveBeenCalledWith(
      'The connection to the service is stable again.',
    );
  });

  it('does not count short connections spread over more than the window', () => {
    const { watch, time, session } = setup();
    session(1000);
    time.now += TAKEOVER_WINDOW_MS;
    session(1000);
    session(1000);
    expect(watch.isSuspected).toBe(false);
  });

  it('starts counting again after a connection that lasted', () => {
    const { watch, session } = setup();
    session(1000);
    session(1000);
    session(STABLE_CONNECTION_MS);
    session(1000);
    session(1000);
    expect(watch.isSuspected).toBe(false);
  });

  it('runs no timer unless a takeover is suspected, and stops it on request', () => {
    const { watch, timers, session } = setup();
    watch.connected();
    expect(timers).toHaveLength(0);
    watch.lost();
    for (let index = 0; index < TAKEOVERS_TO_WARN; index += 1) session(1000);
    watch.connected();
    expect(timers).toHaveLength(1);
    watch.stop();
    expect(timers).toHaveLength(0);
  });

  it('ignores an end with no connection', () => {
    const { watch } = setup();
    watch.lost();
    expect(watch.isSuspected).toBe(false);
  });

  it('keeps counting takeovers at the backoff cap, and keeps the warning until a connection outlasts it', () => {
    const { watch, timers, time, session } = setup();
    // The other copy takes the connection back after the longest wait (60 s).
    for (let index = 0; index < TAKEOVERS_TO_WARN; index += 1) session(60_000);
    expect(watch.isSuspected).toBe(true);
    expect(STABLE_CONNECTION_MS).toBeGreaterThan(60_000);
    watch.connected();
    // At the cap the other copy is back before the warning could clear.
    time.now += 60_000;
    expect(timers[0]?.at).toBeGreaterThan(time.now);
    watch.lost();
    expect(watch.isSuspected).toBe(true);
    // A connection that lasts 90 s clears it.
    watch.connected();
    time.now += STABLE_CONNECTION_MS;
    timers.shift()?.run();
    expect(watch.isSuspected).toBe(false);
  });
});

describe('createTakeoverWatch: edge cases', () => {
  it('logs nothing when a connection lasts and nothing was suspected', () => {
    const { session, log, statuses } = setup();
    session(STABLE_CONNECTION_MS);
    expect(log.info).not.toHaveBeenCalled();
    expect(statuses).toEqual([]);
  });

  it('keeps one timer for a suspected takeover however often it connects', () => {
    const { watch, session, timers } = setup();
    for (let count = 0; count < TAKEOVERS_TO_WARN; count += 1) session(1000);
    watch.connected();
    watch.connected();
    expect(timers).toHaveLength(1);
    watch.lost();
    expect(timers).toEqual([]);
  });

  it('counts an end only once, and only after a connection', () => {
    const { watch, session, log } = setup();
    watch.lost();
    session(1000);
    watch.lost();
    watch.lost();
    session(1000);
    expect(watch.isSuspected).toBe(false);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('forgets a short connection exactly one window after it ended', () => {
    const { session, time, watch } = setup();
    session(0);
    time.now = TAKEOVER_WINDOW_MS / 2;
    session(0);
    time.now = TAKEOVER_WINDOW_MS;
    session(0);
    expect(watch.isSuspected).toBe(false);
  });

  it('names the window in minutes', () => {
    expect(TAKEN_OVER_ERROR).toContain('(3 times within 5 minutes)');
    expect(TAKEN_OVER.fill).toBe('red');
  });
});
