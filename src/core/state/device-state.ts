/**
 * The last known state of each device on an account: every property the
 * flow reported, with the time it was sampled (when the state node received
 * it). Relative commands and a full snapshot on reconnect start from here.
 * Changes (the *Delta properties) are not state, so they are not kept.
 * Devices are kept by canonical endpoint ID (7, "7" and "007" are one
 * device), at most STORE_MAX_DEVICES of them, and text values only up to
 * STORED_TEXT_MAX_LENGTH characters, so a long-running Node-RED keeps a
 * bounded amount.
 */
import type { StateProperties } from '../model.js';
import { canonicalEndpointId } from '../device-list-sync.js';

/**
 * The most devices kept: as many as one availability message can list,
 * several times what one account may have.
 */
export const STORE_MAX_DEVICES = 1000;

/**
 * The longest text value kept (inputs and modes are names). A longer one
 * is still reported, but not kept.
 */
export const STORED_TEXT_MAX_LENGTH = 256;

/** A property's value and when it was sampled (clock milliseconds). */
export interface SampledValue {
  readonly value: unknown;
  readonly sampledAt: number;
  /**
   * When it was recorded, as a count across the account: tells apart two
   * samples taken in the same millisecond, which the clock cannot.
   */
  readonly recorded: number;
  /**
   * True until the value has gone to the service. A session that takes over
   * the store after a deploy sends only these again on its first connect.
   */
  readonly isUnsent: boolean;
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
  /** These properties of the device were sent to the service. */
  readonly markSent: (
    endpointId: string,
    properties: readonly string[],
  ) => void;
  /** How many states were recorded so far: the `recorded` of the latest. */
  readonly recordings: () => number;
}

/** Changes to a value rather than values: never part of a device's state. */
export const DELTA_PROPERTIES: ReadonlySet<string> = new Set([
  'percentageDelta',
  'rangeValueDelta',
  'targetSetpointDelta',
  'volumeDelta',
]);

/** The key a device is kept under: the same for every spelling of its ID. */
const keyOf = (endpointId: string): string =>
  canonicalEndpointId(endpointId) ?? endpointId;

const isTooLong = (value: unknown): boolean =>
  typeof value === 'string' && value.length > STORED_TEXT_MAX_LENGTH;

export function createDeviceStates(): DeviceStates {
  /** In the order the devices were last updated, oldest first. */
  const devices = new Map<string, Map<string, SampledValue>>();
  let recordings = 0;

  /** Keeps a device as the most recently updated, within the limit. */
  function keep(key: string, known: Map<string, SampledValue>): void {
    devices.delete(key);
    devices.set(key, known);
    if (devices.size <= STORE_MAX_DEVICES) return;
    const [oldest] = devices.keys();
    if (oldest !== undefined) devices.delete(oldest);
  }

  return {
    recordState(endpointId, state, sampledAt) {
      recordings += 1;
      const recorded = recordings;
      const key = keyOf(endpointId);
      const known = devices.get(key) ?? new Map<string, SampledValue>();
      for (const [name, value] of Object.entries(state)) {
        if (DELTA_PROPERTIES.has(name)) continue;
        const previous = known.get(name);
        // An older sample never replaces a newer one.
        if (previous && previous.sampledAt > sampledAt) continue;
        // Not kept, and no older value is left behind to send instead.
        if (isTooLong(value)) {
          known.delete(name);
          continue;
        }
        known.set(name, { value, sampledAt, recorded, isUnsent: true });
      }
      keep(key, known);
    },
    deviceState(endpointId) {
      const known = devices.get(keyOf(endpointId));
      return known && known.size > 0 ? Object.fromEntries(known) : undefined;
    },
    forgetState(endpointId) {
      devices.delete(keyOf(endpointId));
    },
    markSent(endpointId, properties) {
      const known = devices.get(keyOf(endpointId));
      for (const name of properties) {
        const sample = known?.get(name);
        if (sample?.isUnsent === true) {
          known?.set(name, { ...sample, isUnsent: false });
        }
      }
    },
    recordings: () => recordings,
  };
}
