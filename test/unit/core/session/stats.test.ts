import { describe, expect, it } from 'vitest';

import {
  RECENT_ANSWERS,
  createSessionStats,
} from '../../../../src/core/session/stats.js';

function setup() {
  const time = { now: 1000 };
  const stats = createSessionStats({
    now: () => time.now,
    after: () => () => undefined,
  });
  return { stats, time };
}

describe('createSessionStats', () => {
  it('starts with nothing counted, from when it was made', () => {
    const { stats } = setup();
    expect(stats.read()).toStrictEqual({
      since: 1000,
      connectedAt: null,
      disconnectedAt: null,
      reconnects: 0,
      commands: 0,
      unanswered: 0,
      answers: null,
    });
  });

  it('notes when it connected and went, counting a connect again as a reconnect', () => {
    const { stats, time } = setup();
    time.now = 2000;
    stats.connected(false);
    expect(stats.read()).toMatchObject({ connectedAt: 2000, reconnects: 0 });
    time.now = 3000;
    stats.disconnected();
    expect(stats.read()).toMatchObject({
      connectedAt: null,
      disconnectedAt: 3000,
    });
    // Going twice notes the first time only.
    time.now = 3500;
    stats.disconnected();
    expect(stats.read().disconnectedAt).toBe(3000);
    time.now = 4000;
    stats.connected(true);
    expect(stats.read()).toMatchObject({ connectedAt: 4000, reconnects: 1 });
  });

  it('counts commands routed and those not answered in time', () => {
    const { stats } = setup();
    stats.routed();
    stats.routed();
    stats.timedOut(1);
    stats.timedOut(2);
    expect(stats.read()).toMatchObject({ commands: 2, unanswered: 3 });
  });

  it('gives the median and the slowest answer time', () => {
    const { stats } = setup();
    for (const ms of [30, 10, 20]) stats.answered(ms);
    expect(stats.read().answers).toStrictEqual({
      count: 3,
      kept: RECENT_ANSWERS,
      medianMs: 20,
      slowestMs: 30,
    });
    stats.answered(41);
    expect(stats.read().answers).toStrictEqual({
      count: 4,
      kept: RECENT_ANSWERS,
      medianMs: 25,
      slowestMs: 41,
    });
  });

  it(`keeps the last ${String(RECENT_ANSWERS)} answer times only`, () => {
    const { stats } = setup();
    stats.answered(9000);
    for (let index = 0; index < RECENT_ANSWERS; index += 1) stats.answered(5);
    expect(stats.read().answers).toStrictEqual({
      count: RECENT_ANSWERS,
      kept: RECENT_ANSWERS,
      medianMs: 5,
      slowestMs: 5,
    });
  });
});
