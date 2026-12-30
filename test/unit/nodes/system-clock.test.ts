import { afterEach, describe, expect, it, vi } from 'vitest';

import { systemClock } from '../../../src/nodes/system-clock.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('systemClock', () => {
  it('runs a timer that does not keep the process alive, and cancels it', async () => {
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    let isRun = false;
    const cancel = systemClock.after(1, () => {
      isRun = true;
    });
    const timer = timeout.mock.results[0]?.value as NodeJS.Timeout;
    expect(timer.hasRef()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(isRun).toBe(true);
    let isCancelledRun = false;
    systemClock.after(1, () => {
      isCancelledRun = true;
    })();
    cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(isCancelledRun).toBe(false);
  });
});
