/**
 * A session's hold on an account's known device state, which outlives the
 * session when the account node is redeployed. Once released, the lease
 * reads on but writes nothing, so a late callback of a retired session (an
 * MQTT event, a device list that arrives after close) cannot change the
 * state the next session uses. Pure.
 */
import { NOTHING_OUTDATED, type DeviceStates } from './device-state.js';

export interface StateLease {
  /** The store, through this lease. */
  readonly states: DeviceStates;
  /** Ends the lease: every later write through it does nothing. */
  release(): void;
}

export function leaseStates(store: DeviceStates): StateLease {
  let isReleased = false;
  /** Runs a write only while the lease is held; else answers `released`. */
  const whileHeld =
    <Arguments extends unknown[], Result>(
      write: (...parameters: Arguments) => Result,
      released: Result,
    ): ((...parameters: Arguments) => Result) =>
    (...parameters) =>
      isReleased ? released : write(...parameters);
  return {
    states: {
      recordState: whileHeld(store.recordState, undefined),
      deviceState: store.deviceState,
      forgetState: whileHeld(store.forgetState, undefined),
      markSent: whileHeld(store.markSent, []),
      recordings: store.recordings,
      knownDevices: store.knownDevices,
      clear: whileHeld(store.clear, undefined),
      applyList: whileHeld(store.applyList, NOTHING_OUTDATED),
    },
    release() {
      isReleased = true;
    },
  };
}
