import { describe, expect, it, vi } from 'vitest';

import { createDeviceStates } from '../../../../src/core/state/device-state.js';
import {
  NO_WAIT,
  RECOVERY_JITTER_MS,
  RECOVERY_WAIT,
  SNAPSHOT_GAP_MS,
  createSnapshotSender,
} from '../../../../src/core/state/snapshot-sender.js';
import { fakeClock } from '../fake-clock.js';

/** A sender with devices 1, 2 and 3 known, and what it published. */
function setup(
  random = 0.5,
  gate: { maySend: boolean; replayOnly?: string; blocked?: boolean } = {
    maySend: true,
  },
) {
  const { time, timers, clock, runTimer } = fakeClock();
  const states = createDeviceStates();
  for (const id of ['1', '2', '3']) states.recordState(id, { power: 'ON' }, 1);
  const published: string[] = [];
  let ids = 0;
  const sender = createSnapshotSender({
    clock,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    newId: () => {
      ids += 1;
      return String(ids);
    },
    random: () => random,
    states,
    // With replayOnly, recovery sends only that device's values.
    replays: (endpointId) =>
      gate.replayOnly === undefined || endpointId === gate.replayOnly,
    resends: () => true,
    // With blocked, the device gate refuses every update.
    publishState: (update) => {
      if (gate.blocked === true) return false;
      published.push(update.endpointId);
      return true;
    },
    isConnected: () => true,
    maySend: () => gate.maySend,
  });
  return { sender, published, timers, time, runTimer, states };
}

describe('createSnapshotSender', () => {
  it('waits a random time before a recovery drain, then paces the devices', () => {
    const { sender, published, runTimer } = setup();
    sender.add(['1', '2', '3']);
    sender.arm(RECOVERY_WAIT);
    expect(sender.isBusy()).toBe(true);
    expect(sender.isWaiting()).toBe(true);
    expect(published).toEqual([]);
    expect(runTimer()).toBe(RECOVERY_JITTER_MS / 2);
    expect(published).toEqual(['1']);
    expect(sender.isWaiting()).toBe(false);
    expect(runTimer()).toBe(SNAPSHOT_GAP_MS);
    expect(runTimer()).toBe(SNAPSHOT_GAP_MS);
    expect(published).toEqual(['1', '2', '3']);
    expect(sender.isBusy()).toBe(false);
  });

  it('sends the first device at once with NO_WAIT, at the same pace', () => {
    const { sender, published, runTimer } = setup();
    sender.add(['1', '2']);
    sender.arm(NO_WAIT);
    expect(published).toEqual(['1']);
    expect(sender.pendingCount()).toBe(1);
    expect(runTimer()).toBe(SNAPSHOT_GAP_MS);
    expect(published).toEqual(['1', '2']);
  });

  it('starts no second drain while one waits or runs: added devices join it', () => {
    const { sender, published, timers, runTimer } = setup();
    sender.add(['1']);
    sender.arm(RECOVERY_WAIT);
    sender.add(['2']);
    sender.arm(NO_WAIT);
    expect(published).toEqual([]);
    expect(timers).toHaveLength(1);
    runTimer();
    sender.add(['3']);
    sender.arm(NO_WAIT);
    expect(timers).toHaveLength(1);
    runTimer();
    runTimer();
    expect(published).toEqual(['1', '2', '3']);
  });

  it('notes when a drain sent its first message, and keeps it when the drain is stopped', () => {
    const gate = { maySend: true };
    const { sender, published, time, runTimer } = setup(0.5, gate);
    expect(sender.firstSentAt()).toBe(Number.NEGATIVE_INFINITY);
    time.now = 1000;
    sender.add(['1', '2', '3']);
    sender.arm(NO_WAIT);
    expect(published).toStrictEqual(['1']);
    gate.maySend = false;
    runTimer();
    expect(sender.isBusy()).toBe(false);
    expect(sender.pendingCount()).toBe(2);
    expect(sender.firstSentAt()).toBe(1000);
  });

  it.each([
    ['with nothing to send', { maySend: true, replayOnly: '0' }],
    [
      'whose updates the device gate all refuses',
      { maySend: true, blocked: true },
    ],
  ])('starts no cooldown for a drain %s', (_name, gate) => {
    const { sender, published, runTimer } = setup(0.5, gate);
    sender.add(['1', '2', '3']);
    sender.arm(RECOVERY_WAIT);
    while (sender.isBusy()) runTimer();
    expect(published).toStrictEqual([]);
    expect(sender.firstSentAt()).toBe(Number.NEGATIVE_INFINITY);
  });

  it('sends what the session replays in a recovery drain, and every value for Send now', () => {
    const onlyOne = { maySend: true, replayOnly: '1' };
    const recovery = setup(0.5, onlyOne);
    recovery.sender.add(['1', '2', '3']);
    recovery.sender.arm(RECOVERY_WAIT);
    recovery.runTimer();
    expect(recovery.published).toStrictEqual(['1']);
    const manual = setup(0.5, onlyOne);
    manual.sender.add(['1', '2', '3']);
    manual.sender.arm(NO_WAIT);
    manual.runTimer();
    manual.runTimer();
    expect(manual.published).toStrictEqual(['1', '2', '3']);
  });

  it('names the pending devices a drain of each kind would send', () => {
    const { sender, states } = setup(0.5, { maySend: true, replayOnly: '1' });
    states.clear();
    states.recordState('2', { power: 'ON' }, 1);
    states.recordState('1', { power: 'ON' }, 1);
    sender.add(['1', '2', '9']);
    expect(sender.sendable(NO_WAIT)).toStrictEqual(['1', '2']);
    expect(sender.sendable(RECOVERY_WAIT)).toStrictEqual(['1']);
    expect(sender.pendingCount()).toBe(3);
  });
});
