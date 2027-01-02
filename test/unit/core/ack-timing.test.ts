import { describe, expect, it } from 'vitest';

import { createAckTiming } from '../../../src/core/ack-timing.js';
import { fakeClock } from './fake-clock.js';

const WINDOW_MS = 1000;

function setup() {
  let now = 0;
  const timedOut: number[] = [];
  const timing = createAckTiming(
    { now: () => now, after: () => () => undefined },
    WINDOW_MS,
    (count) => timedOut.push(count),
  );
  return {
    timing,
    timedOut,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('createAckTiming', () => {
  it('says how long after the command the answer came', () => {
    const { timing, advance } = setup();
    advance(5000);
    timing.received('m1', '42');
    advance(WINDOW_MS + 1);
    expect(timing.answered('m1', '42')).toBe(WINDOW_MS + 1);
  });

  it('says 0 for an answer at once', () => {
    const { timing } = setup();
    timing.received('m1', '42');
    expect(timing.answered('m1', '42')).toBe(0);
  });

  it('forgets a command once it is answered', () => {
    const { timing, advance } = setup();
    timing.received('m1', '42');
    advance(WINDOW_MS * 2);
    timing.answered('m1', '42');
    expect(timing.answered('m1', '42')).toBeUndefined();
  });

  it('knows nothing of commands it did not see, or without a string ID', () => {
    const { timing, advance } = setup();
    timing.received(42, '42');
    advance(WINDOW_MS * 2);
    expect(timing.answered('42', '42')).toBeUndefined();
    expect(timing.answered('other', '42')).toBeUndefined();
  });

  it('keeps an unanswered command for 30 windows', () => {
    const { timing, advance } = setup();
    timing.received('old', '42');
    advance(WINDOW_MS * 30);
    timing.received('kept', '42');
    expect(timing.answered('old', '42')).toBe(WINDOW_MS * 30);
  });

  it('drops a command over 30 windows old when another arrives', () => {
    const { timing, advance } = setup();
    timing.received('old', '42');
    advance(WINDOW_MS * 30 + 1);
    timing.received('new', '42');
    expect(timing.answered('old', '42')).toBeUndefined();
  });

  it('times each device of a command on its own', () => {
    const { timing, advance } = setup();
    timing.received('m1', '42');
    timing.received('m1', '43');
    advance(100);
    expect(timing.answered('m1', '42')).toBe(100);
    advance(50);
    expect(timing.answered('m1', '43')).toBe(150);
    expect(timing.answered('m1', '42')).toBeUndefined();
  });

  it('keeps a recent arrival when a later command comes in', () => {
    const { timing, advance } = setup();
    advance(WINDOW_MS * 20);
    timing.received('m1', '42');
    advance(1);
    timing.received('m2', '42');
    advance(WINDOW_MS);
    expect(timing.answered('m1', '42')).toBe(WINDOW_MS + 1);
  });

  it('tells of each command not answered within the window, once', () => {
    const { timing, timedOut, advance } = setup();
    timing.received('m1', '42');
    timing.received('m2', '42');
    advance(WINDOW_MS / 2);
    timing.received('m3', '42');
    timing.answered('m2', '42');
    timing.settle();
    expect(timedOut).toStrictEqual([]);
    advance(WINDOW_MS / 2 + 1);
    timing.settle();
    expect(timedOut).toStrictEqual([1]);
    advance(WINDOW_MS);
    timing.received('m4', '42');
    timing.settle();
    expect(timedOut).toStrictEqual([1, 1]);
    // A late answer still says how long it took.
    expect(timing.answered('m1', '42')).toBe(WINDOW_MS * 2 + 1);
  });

  it('counts a late answer as not answered in time, once', () => {
    const { timing, timedOut, advance } = setup();
    timing.received('m1', '42');
    advance(WINDOW_MS + 1);
    expect(timing.answered('m1', '42')).toBe(WINDOW_MS + 1);
    expect(timedOut).toStrictEqual([1]);
    timing.settle();
    expect(timedOut).toStrictEqual([1]);
  });

  it('counts a repeated command once, from its last arrival', () => {
    const { timing, timedOut, advance } = setup();
    timing.received('m1', '42');
    advance(WINDOW_MS);
    timing.received('m1', '42');
    advance(WINDOW_MS);
    timing.settle();
    expect(timedOut).toStrictEqual([]);
    advance(1);
    timing.settle();
    expect(timedOut).toStrictEqual([1]);
  });
});

describe('the end of the answer window', () => {
  function timed() {
    const fake = fakeClock();
    const timedOut: number[] = [];
    const timing = createAckTiming(fake.clock, WINDOW_MS, (count) =>
      timedOut.push(count),
    );
    return { ...fake, timing, timedOut };
  }

  it('counts a command not answered in time when its window ends, with nothing else happening', () => {
    const { timing, timedOut, runTimer, time, timers } = timed();
    timing.received('m1', '42');
    time.now = WINDOW_MS - 100;
    timing.received('m2', '42');
    expect(runTimer()).toBe(101);
    expect(timedOut).toStrictEqual([1]);
    runTimer();
    expect(timedOut).toStrictEqual([1, 1]);
    expect(timers).toHaveLength(0);
  });

  it('counts nothing for a command answered in time', () => {
    const { timing, timedOut, runTimer, timers } = timed();
    timing.received('m1', '42');
    timing.answered('m1', '42');
    runTimer();
    expect(timedOut).toStrictEqual([]);
    expect(timers).toHaveLength(0);
  });

  it('leaves no timer once stopped', () => {
    const { timing, timers } = timed();
    timing.received('m1', '42');
    timing.stop();
    expect(timers).toHaveLength(0);
  });
});
