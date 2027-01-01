import { describe, expect, it, vi } from 'vitest';

import type { StateUpdate } from '../../../../src/core/model.js';
import type { Clock } from '../../../../src/core/ports.js';
import {
  createStateWindow,
  mergeState,
  STATE_WINDOW_MS,
} from '../../../../src/core/state/state-window.js';

function setup() {
  let now = 0;
  const timers: { at: number; run: () => void }[] = [];
  const clock: Clock = {
    now: () => now,
    after: (delayMs, run) => {
      const timer = { at: now + delayMs, run };
      timers.push(timer);
      return () => {
        timers.splice(timers.indexOf(timer), 1);
      };
    },
  };
  /** Moves time on, running the timers that are due. */
  const advance = (ms: number): void => {
    now += ms;
    for (const timer of timers.filter(({ at }) => at <= now)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.run();
    }
  };
  const sent: { update: StateUpdate; name: unknown }[] = [];
  const log = vi.fn<(message: string) => void>();
  const reportError = vi.fn<(error: Error) => void>();
  const window = createStateWindow({
    clock,
    send: (update, name) => sent.push({ update, name }),
    log,
    reportError,
  });
  return { window, sent, advance, timers, log, reportError };
}

const update = (
  messageId: string,
  state: Record<string, unknown>,
  endpointId = '42',
): StateUpdate => ({ messageId, endpointId, state });

const states = (sent: { update: StateUpdate }[]): unknown[] =>
  sent.map(({ update: { state } }) => state);

describe('createStateWindow', () => {
  it('sends a single change at once, with its name', () => {
    const { window, sent } = setup();
    window.reportState(update('m1', { power: 'ON' }), 'Lamp');
    expect(sent).toStrictEqual([
      { update: update('m1', { power: 'ON' }), name: 'Lamp' },
    ]);
  });

  it('merges changes within the window and sends them when it closes', () => {
    const { window, sent, advance, log } = setup();
    window.reportState(update('m1', { brightness: 10 }), 'Lamp');
    advance(100);
    window.reportState(update('m2', { brightness: 20 }), 'Lamp');
    window.reportState(update('m3', { power: 'ON' }), 'Lamp');
    expect(sent).toHaveLength(1);
    advance(STATE_WINDOW_MS - 101);
    expect(sent).toHaveLength(1);
    advance(1);
    expect(sent.map(({ update: { messageId } }) => messageId)).toStrictEqual([
      'm1',
      'm3',
    ]);
    expect(states(sent)).toStrictEqual([
      { brightness: 10 },
      { brightness: 20, power: 'ON' },
    ]);
    expect(log).toHaveBeenCalledWith('State update m2 merged with m3');
  });

  it('sends at most one message per window during a burst', () => {
    const { window, sent, advance } = setup();
    for (let step = 0; step < 20; step += 1) {
      window.reportState(update(`m${String(step)}`, { volume: step }), 'TV');
      advance(100);
    }
    advance(STATE_WINDOW_MS * 2);
    expect(states(sent)).toStrictEqual([
      { volume: 0 },
      { volume: 4 },
      { volume: 9 },
      { volume: 14 },
      { volume: 19 },
    ]);
  });

  it('sends a change at once again after a quiet window', () => {
    const { window, sent, advance } = setup();
    window.reportState(update('m1', { power: 'ON' }), 'Lamp');
    advance(STATE_WINDOW_MS);
    window.reportState(update('m2', { power: 'OFF' }), 'Lamp');
    expect(states(sent)).toStrictEqual([{ power: 'ON' }, { power: 'OFF' }]);
  });

  it('keeps devices apart', () => {
    const { window, sent } = setup();
    window.reportState(update('m1', { power: 'ON' }, '1'), 'One');
    window.reportState(update('m2', { power: 'ON' }, '2'), 'Two');
    expect(sent.map(({ name }) => name)).toStrictEqual(['One', 'Two']);
  });

  it('sends at once again after being stopped', () => {
    const { window, sent } = setup();
    window.reportState(update('m1', { power: 'ON' }), 'Lamp');
    window.stopReporting();
    window.reportState(update('m2', { power: 'OFF' }), 'Lamp');
    expect(sent).toHaveLength(2);
  });

  it('drops merged changes when stopped', () => {
    const { window, sent, advance, timers } = setup();
    window.reportState(update('m1', { power: 'ON' }), 'Lamp');
    window.reportState(update('m2', { power: 'OFF' }), 'Lamp');
    window.stopReporting();
    expect(timers).toHaveLength(0);
    advance(STATE_WINDOW_MS);
    expect(sent).toHaveLength(1);
  });

  it('reports an error from a merged send and keeps the device usable', () => {
    let now = 0;
    const due: (() => void)[] = [];
    const reportError = vi.fn<(error: Error) => void>();
    const sent: string[] = [];
    const window = createStateWindow({
      clock: {
        now: () => now,
        after: (_delayMs, run) => {
          due.push(run);
          return () => undefined;
        },
      },
      send: ({ messageId }) => {
        if (messageId === 'm2') throw new Error('boom');
        sent.push(messageId);
      },
      log: () => undefined,
      reportError,
    });
    window.reportState(update('m1', { power: 'ON' }), 'Lamp');
    window.reportState(update('m2', { power: 'OFF' }), 'Lamp');
    now += STATE_WINDOW_MS;
    due.shift()?.();
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: '[state-report] boom' }),
    );
    due.shift()?.();
    window.reportState(update('m3', { power: 'ON' }), 'Lamp');
    expect(sent).toStrictEqual(['m1', 'm3']);
  });
});

describe('dropPending', () => {
  it('drops the merged changes not yet sent and names their devices', () => {
    const { window, sent, advance } = setup();
    window.reportState(update('m1', { power: 'ON' }, '1'), 'a');
    window.reportState(update('m2', { power: 'OFF' }, '1'), 'a');
    window.reportState(update('m3', { power: 'ON' }, '2'), 'b');
    expect(window.dropPending()).toEqual(['1']);
    advance(STATE_WINDOW_MS);
    expect(sent.map(({ update: { messageId } }) => messageId)).toEqual([
      'm1',
      'm3',
    ]);
    expect(window.dropPending()).toEqual([]);
  });
});

describe('dropOutdated', () => {
  it('drops the out-of-date properties of the merged changes not yet sent', () => {
    const { window, sent, advance } = setup();
    window.reportState(update('m1', { power: 'ON' }, '1'), 'a');
    window.reportState(update('m2', { power: 'OFF', brightness: 5 }, '1'), 'a');
    window.reportState(update('m3', { power: 'ON' }, '2'), 'b');
    window.reportState(update('m4', { power: 'OFF' }, '2'), 'b');
    window.dropOutdated(
      (endpointId, name) => endpointId === '2' || name === 'brightness',
    );
    advance(STATE_WINDOW_MS);
    expect(states(sent)).toStrictEqual([
      { power: 'ON' },
      { power: 'ON' },
      { power: 'OFF' },
    ]);
  });
});

describe('mergeState', () => {
  it('lets a later value replace an earlier one', () => {
    expect(
      mergeState({ volume: 10, mute: true }, { volume: 20 }),
    ).toStrictEqual({ volume: 20, mute: true });
  });

  it.each([
    ['percentageDelta'],
    ['rangeValueDelta'],
    ['targetSetpointDelta'],
    ['volumeDelta'],
  ])('sums %s', (name) => {
    expect(mergeState({ [name]: 10 }, { [name]: -3 })).toStrictEqual({
      [name]: 7,
    });
  });

  it('keeps a colour or a colour temperature when other properties change', () => {
    const colour = { colorHue: 1, colorSaturation: 1, colorBrightness: 1 };
    expect(
      mergeState({ colorTemperature: 2700 }, { power: 'ON' }),
    ).toStrictEqual({ colorTemperature: 2700, power: 'ON' });
    expect(mergeState(colour, { colorHue: 2 })).toStrictEqual({
      ...colour,
      colorHue: 2,
    });
    expect(mergeState(colour, { power: 'ON' })).toStrictEqual({
      ...colour,
      power: 'ON',
    });
  });

  it('sums only numbers', () => {
    expect(mergeState({ volumeDelta: 'x' }, { volumeDelta: 2 })).toStrictEqual({
      volumeDelta: 2,
    });
    expect(mergeState({ volumeDelta: 2 }, { volumeDelta: null })).toStrictEqual(
      {
        volumeDelta: null,
      },
    );
  });

  it('replaces a colour temperature with a colour, and the other way round', () => {
    const colour = { colorHue: 1, colorSaturation: 1, colorBrightness: 1 };
    expect(
      mergeState({ colorTemperature: 2700, power: 'ON' }, colour),
    ).toStrictEqual({
      power: 'ON',
      ...colour,
    });
    expect(
      mergeState({ ...colour, power: 'ON' }, { colorTemperature: 2700 }),
    ).toStrictEqual({
      power: 'ON',
      colorTemperature: 2700,
    });
  });
});

describe('mergeState: colour', () => {
  it('drops the colour temperature when a later state has any colour property', () => {
    expect(
      mergeState({ colorTemperature: 2700 }, { colorHue: 10, power: 'ON' }),
    ).toEqual({ colorHue: 10, power: 'ON' });
  });
});
