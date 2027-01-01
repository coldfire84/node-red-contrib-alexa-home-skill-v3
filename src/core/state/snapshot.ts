/**
 * A device's full known state as one state message, for the snapshot sent
 * after availability on every connect: the service may have missed changes
 * while the connection was down, or restarted. Values restored from the
 * service's device list are left out: the service has them already. Pure.
 */
import type { StateProperties } from '../model.js';

import type { DeviceState } from './device-state.js';
import { mergeState } from './state-window.js';

/**
 * Every known property of the device, merged oldest sample first, so a
 * colour and a colour temperature are never sent together: the newer
 * sample wins, and of two sampled in the same millisecond the one recorded
 * last.
 */
export function snapshotState(known: DeviceState): StateProperties {
  return Object.entries(known)
    .filter(([, sample]) => sample.source === 'flow')
    .sort(
      ([, left], [, right]) =>
        left.sampledAt - right.sampledAt || left.recorded - right.recorded,
    )
    .reduce<StateProperties>(
      (state, [name, { value }]) => mergeState(state, { [name]: value }),
      {},
    );
}
