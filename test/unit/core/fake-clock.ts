/**
 * A clock for tests: time moves only when the test says, and timers wait
 * in a list until the test runs them.
 */
import type { Clock } from '../../../src/core/ports.js';

export function fakeClock() {
  const time = { now: 0 };
  const timers: { at: number; run: () => void }[] = [];
  const clock: Clock = {
    now: () => time.now,
    after: (delayMs, run) => {
      const timer = { at: time.now + delayMs, run };
      timers.push(timer);
      return () => {
        timers.splice(timers.indexOf(timer), 1);
      };
    },
  };
  /** Runs the next timer, moving the time to it; returns the wait. */
  const runTimer = (): number => {
    const timer = timers.shift();
    if (!timer) throw new Error('no timer');
    const waited = timer.at - time.now;
    time.now = timer.at;
    timer.run();
    return waited;
  };
  return { time, timers, clock, runTimer };
}
