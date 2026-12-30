import { describe, expect, it } from 'vitest';

import { createAckTiming } from '../../../src/core/ack-timing.js';

const WINDOW_MS = 1000;

function setup() {
  let now = 0;
  const timing = createAckTiming(
    { now: () => now, after: () => () => undefined },
    WINDOW_MS,
  );
  return {
    timing,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('createAckTiming', () => {
  it('says how late an answer after the window is', () => {
    const { timing, advance } = setup();
    timing.received('m1');
    advance(WINDOW_MS + 1);
    expect(timing.lateBy('m1')).toBe(WINDOW_MS + 1);
  });

  it('says nothing for an answer within the window', () => {
    const { timing, advance } = setup();
    timing.received('m1');
    advance(WINDOW_MS);
    expect(timing.lateBy('m1')).toBeUndefined();
  });

  it('forgets a command once it is answered', () => {
    const { timing, advance } = setup();
    timing.received('m1');
    advance(WINDOW_MS * 2);
    timing.lateBy('m1');
    expect(timing.lateBy('m1')).toBeUndefined();
  });

  it('knows nothing of commands it did not see, or without a string ID', () => {
    const { timing, advance } = setup();
    timing.received(42);
    advance(WINDOW_MS * 2);
    expect(timing.lateBy('42')).toBeUndefined();
    expect(timing.lateBy('other')).toBeUndefined();
  });

  it('keeps an unanswered command for 30 windows', () => {
    const { timing, advance } = setup();
    timing.received('old');
    advance(WINDOW_MS * 30);
    timing.received('kept');
    expect(timing.lateBy('old')).toBe(WINDOW_MS * 30);
  });

  it('drops a command over 30 windows old when another arrives', () => {
    const { timing, advance } = setup();
    timing.received('old');
    advance(WINDOW_MS * 30 + 1);
    timing.received('new');
    expect(timing.lateBy('old')).toBeUndefined();
  });
});

describe('createAckTiming: times', () => {
  it('measures from when the command arrived', () => {
    const { timing, advance } = setup();
    advance(5000);
    timing.received('m1');
    advance(WINDOW_MS * 2);
    expect(timing.lateBy('m1')).toBe(WINDOW_MS * 2);
  });

  it('keeps a recent arrival when a later command comes in', () => {
    const { timing, advance } = setup();
    advance(WINDOW_MS * 20);
    timing.received('m1');
    advance(1);
    timing.received('m2');
    advance(WINDOW_MS);
    expect(timing.lateBy('m1')).toBe(WINDOW_MS + 1);
  });
});
