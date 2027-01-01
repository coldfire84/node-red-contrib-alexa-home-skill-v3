import { describe, expect, it } from 'vitest';

import {
  SIGNAL_GAP_MS,
  createChangeSignal,
} from '../../../../src/core/session/change-signal.js';
import type { ChangeKind } from '../../../../src/core/session/types.js';
import { fakeClock } from '../fake-clock.js';

function setup() {
  const fake = fakeClock();
  const sent: ChangeKind[] = [];
  const signal = createChangeSignal(fake.clock, (what) => sent.push(what));
  return { ...fake, sent, signal };
}

describe('createChangeSignal', () => {
  it('tells many changes once, at the end of the gap', () => {
    const { signal, sent, runTimer } = setup();
    for (let change = 0; change < 100; change += 1) signal.changed('status');
    expect(sent).toStrictEqual([]);
    expect(runTimer()).toBe(SIGNAL_GAP_MS);
    expect(sent).toStrictEqual(['status']);
  });

  it('tells a list change over a status change in the same gap', () => {
    const { signal, sent, runTimer } = setup();
    signal.changed('status');
    signal.changed('list');
    signal.changed('status');
    runTimer();
    expect(sent).toStrictEqual(['list']);
  });

  it('tells a change after the gap in the next one, and nothing when idle', () => {
    const { signal, sent, runTimer, timers } = setup();
    signal.changed('status');
    runTimer();
    expect(timers).toHaveLength(0);
    signal.changed('status');
    runTimer();
    expect(sent).toStrictEqual(['status', 'status']);
  });

  it('tells a close once, at once, dropping what waits, and nothing after', () => {
    const { signal, sent, timers } = setup();
    signal.changed('status');
    signal.close();
    expect(timers).toHaveLength(0);
    expect(sent).toStrictEqual(['list']);
    signal.changed('status');
    signal.close();
    expect(timers).toHaveLength(0);
    expect(sent).toStrictEqual(['list']);
  });
});
