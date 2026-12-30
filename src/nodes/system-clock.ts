/**
 * The real clock for the core's Clock port. Its timers never keep the
 * process alive on their own: Node-RED's runtime does that, and a timer
 * left after everything else has stopped must not hold up the exit.
 */
import type { Clock } from '../core/ports.js';

export const systemClock: Clock = {
  now: () => Date.now(),
  after(delayMs, run) {
    const timer = setTimeout(run, delayMs);
    timer.unref();
    return () => {
      clearTimeout(timer);
    };
  },
};
