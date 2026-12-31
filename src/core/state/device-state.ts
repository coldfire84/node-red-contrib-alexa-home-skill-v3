/**
 * The last known state of each device on an account: every property the
 * flow reported, with the time it was sampled (when the state node received
 * it). Relative commands and a full snapshot on reconnect start from here.
 * Changes (the *Delta properties) are not state, so they are not kept.
 */
import type { StateProperties } from '../model.js';

/** A property's value and when it was sampled (clock milliseconds). */
interface SampledValue {
  readonly value: unknown;
  readonly sampledAt: number;
  /**
   * When it was recorded, as a count across the account: tells apart two
   * samples taken in the same millisecond, which the clock cannot.
   */
  readonly recorded: number;
}

/** A device's known properties, by name. */
export type DeviceState = Readonly<Record<string, SampledValue>>;

export interface DeviceStates {
  /** Merges a reported state into the device's known state. */
  readonly recordState: (
    endpointId: string,
    state: StateProperties,
    sampledAt: number,
  ) => void;
  /** The device's known state; undefined when nothing was reported. */
  readonly deviceState: (endpointId: string) => DeviceState | undefined;
  /** Drops what is known about a device (it left the account). */
  readonly forgetState: (endpointId: string) => void;
}

/** Changes to a value rather than values: never part of a device's state. */
export const DELTA_PROPERTIES: ReadonlySet<string> = new Set([
  'percentageDelta',
  'rangeValueDelta',
  'targetSetpointDelta',
  'volumeDelta',
]);

export function createDeviceStates(): DeviceStates {
  const devices = new Map<string, Record<string, SampledValue>>();
  let recordings = 0;
  return {
    recordState(endpointId, state, sampledAt) {
      recordings += 1;
      const recorded = recordings;
      const known = devices.get(endpointId) ?? {};
      for (const [name, value] of Object.entries(state)) {
        if (DELTA_PROPERTIES.has(name)) continue;
        const previous = known[name];
        // An older sample never replaces a newer one.
        if (previous && previous.sampledAt > sampledAt) continue;
        known[name] = { value, sampledAt, recorded };
      }
      devices.set(endpointId, known);
    },
    deviceState(endpointId) {
      const known = devices.get(endpointId);
      return known && { ...known };
    },
    forgetState(endpointId) {
      devices.delete(endpointId);
    },
  };
}
