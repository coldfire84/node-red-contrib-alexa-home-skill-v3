import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  COMMAND_ID_KEEP_COUNT,
  COMMAND_ID_KEEP_MS,
  COMMAND_ID_MAX_KEPT,
  createSeenCommands,
} from '../../../src/core/seen-commands.js';

import { fakeClock } from './fake-clock.js';

function setup(keep?: { ms: number; count: number; max?: number }) {
  const { time, timers, clock } = fakeClock();
  const seen = createSeenCommands(
    clock,
    keep && { max: COMMAND_ID_MAX_KEPT, ...keep },
  );
  /** Moves time on, running the timers that come due. */
  const advance = (ms: number): void => {
    time.now += ms;
    for (;;) {
      const due = timers.find((timer) => timer.at <= time.now);
      if (!due) return;
      timers.splice(timers.indexOf(due), 1);
      due.run();
    }
  };
  return { seen, time, timers, advance };
}

describe('createSeenCommands', () => {
  it('keeps IDs for ten minutes or the last thousand', () => {
    expect(COMMAND_ID_KEEP_MS).toBe(600_000);
    expect(COMMAND_ID_KEEP_COUNT).toBe(1000);
  });

  it('is true the first time and false for a repeat', () => {
    const { seen } = setup();
    expect(seen.record('a')).toBe(true);
    expect(seen.record('b')).toBe(true);
    expect(seen.record('a')).toBe(false);
    expect(seen.record('a')).toBe(false);
  });

  it('keeps the last thousand, however old', () => {
    const { seen, time } = setup();
    for (let index = 0; index < COMMAND_ID_KEEP_COUNT; index += 1) {
      seen.record(String(index));
    }
    time.now = 24 * COMMAND_ID_KEEP_MS;
    expect(seen.record('0')).toBe(false);
    expect(seen.record(String(COMMAND_ID_KEEP_COUNT - 1))).toBe(false);
  });

  it('keeps every ID for ten minutes, however many', () => {
    const { seen, time } = setup();
    const many = 3 * COMMAND_ID_KEEP_COUNT;
    for (let index = 0; index < many; index += 1) seen.record(String(index));
    time.now = COMMAND_ID_KEEP_MS - 1;
    expect(seen.record('0')).toBe(false);
    expect(seen.record(String(many - 1))).toBe(false);
  });

  it('forgets an ID once it is both older than ten minutes and beyond the last thousand', () => {
    const { seen, time } = setup();
    seen.record('old');
    time.now = COMMAND_ID_KEEP_MS;
    for (let index = 0; index < COMMAND_ID_KEEP_COUNT; index += 1) {
      seen.record(String(index));
    }
    // 'old' is the 1001st newest and ten minutes old: forgotten.
    expect(seen.record('old')).toBe(true);
    // The thousand recorded now are kept.
    expect(seen.record('1')).toBe(false);
  });

  it('forgets a burst on its own once the session goes idle', () => {
    const keep = { ms: 10, count: 2 };
    const { seen, timers, advance } = setup(keep);
    for (const id of ['a', 'b', 'c', 'd']) seen.record(id);
    expect(timers).toHaveLength(1);
    advance(keep.ms);
    // The two oldest are past both limits: forgotten without a new command.
    expect(timers).toHaveLength(0);
    expect(seen.record('d')).toBe(false);
    expect(seen.record('a')).toBe(true);
  });

  it('runs no timer while every ID is within the count', () => {
    const { seen, timers } = setup({ ms: 10, count: 5 });
    seen.record('a');
    seen.record('b');
    expect(timers).toHaveLength(0);
  });

  it('stops its timer when the session ends', () => {
    const { seen, timers } = setup({ ms: 10, count: 1 });
    seen.record('a');
    seen.record('b');
    expect(timers).toHaveLength(1);
    seen.stop();
    expect(timers).toHaveLength(0);
  });

  it('records an ID of any length, so a long one is acted on once too', () => {
    const { seen } = setup();
    const long = 'x'.repeat(100_000);
    expect(seen.record(long)).toBe(true);
    expect(seen.record(long)).toBe(false);
    expect(seen.record(`${long}y`)).toBe(true);
  });

  it('keeps at most ten thousand IDs, forgetting the oldest however recent', () => {
    expect(COMMAND_ID_MAX_KEPT).toBe(10_000);
    const { seen } = setup({ ms: 10, count: 1, max: 3 });
    for (const id of ['a', 'b', 'c', 'd']) expect(seen.record(id)).toBe(true);
    // All within ten "minutes", but only three are kept: 'a' went.
    expect(seen.record('d')).toBe(false);
    expect(seen.record('b')).toBe(false);
    expect(seen.record('a')).toBe(true);
  });

  it('holds no more than the most kept under a burst', () => {
    const { seen } = setup();
    for (let index = 0; index <= COMMAND_ID_MAX_KEPT; index += 1) {
      seen.record(String(index));
    }
    expect(seen.record('0')).toBe(true);
    expect(seen.record(String(COMMAND_ID_MAX_KEPT))).toBe(false);
  });

  it('a repeat does not extend how long an ID is kept', () => {
    const { seen, time } = setup({ ms: 10, count: 1 });
    seen.record('a');
    time.now = 9;
    expect(seen.record('a')).toBe(false);
    time.now = 10;
    seen.record('b');
    expect(seen.record('a')).toBe(true);
  });

  it('never forgets an ID within both limits', () => {
    void fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 5 }), fc.nat(20)), {
          maxLength: 60,
        }),
        (steps) => {
          const keep = { ms: 10, count: 5 };
          const { seen, time } = setup(keep);
          /** The IDs recorded, oldest first, with when they were recorded. */
          const model: { id: string; at: number }[] = [];
          for (const [advance, value] of steps) {
            time.now += advance;
            const id = String(value);
            const index = model.findIndex((entry) => entry.id === id);
            const entry = model[index];
            const isRemembered =
              entry !== undefined &&
              (time.now - entry.at < keep.ms ||
                model.length - index <= keep.count);
            const isFirst = seen.record(id);
            if (isRemembered) expect(isFirst).toBe(false);
            if (isFirst) {
              if (entry) model.splice(index, 1);
              model.push({ id, at: time.now });
            }
          }
        },
      ),
    );
  });
});

describe('createSeenCommands: forgetting', () => {
  it('forgets by age since an ID was seen, not by the time of day', () => {
    const { seen, time } = setup({ ms: 100, count: 1 });
    time.now = 100;
    seen.record('a');
    time.now = 150;
    seen.record('b');
    time.now = 160;
    seen.record('c');
    time.now = 170;
    expect(seen.record('a')).toBe(false);
  });

  it('looks again later while IDs are left to forget', () => {
    const { seen, time, timers, advance } = setup({ ms: 100, count: 1 });
    seen.record('a');
    time.now = 50;
    seen.record('b');
    time.now = 60;
    seen.record('c');
    time.now = 120;
    seen.record('d');
    expect(timers.map((timer) => timer.at)).toEqual([150]);
    advance(30);
    expect(timers.map((timer) => timer.at)).toEqual([250]);
  });
});
