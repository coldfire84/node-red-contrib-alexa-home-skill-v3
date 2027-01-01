/**
 * The last known state of each device on an account: every property the
 * flow reported, with the time it was sampled (when the state node received
 * it). Relative commands and a full snapshot on reconnect start from here.
 * Changes (the *Delta properties) are not state, so they are not kept.
 * Devices are kept by canonical endpoint ID (7, "7" and "007" are one
 * device), at most STORE_MAX_DEVICES of them, and text values only up to
 * STORED_TEXT_MAX_LENGTH characters, so a long-running Node-RED keeps a
 * bounded amount.
 *
 * Each device list the service sends brings the store in line with the
 * account: devices it no longer lists and properties their capabilities no
 * longer cover are dropped, and a change of temperature scale drops the
 * setpoint and temperature, which are in the old scale. The list also
 * gives back the service's stored values (restore.ts): they fill only what
 * the flow has not reported, as a starting point for relative commands,
 * and are never sent.
 */
import type { StateProperties } from '../model.js';
import { canonicalEndpointId } from '../device-list-sync.js';

import { isCovered } from './capabilities.js';
import { readDeviceList, type ListedDevice } from './restore.js';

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
  /**
   * 'flow' when a state node reported it; 'restored' when it is the
   * service's stored value from the device list, used only as the starting
   * point of a relative command until the flow reports the property.
   */
  readonly source: 'flow' | 'restored';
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
  /**
   * Brings the store in line with the service's device list, and takes the
   * stored values it gives back. A value that is not a list does nothing.
   */
  readonly applyList: (devices: unknown) => void;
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

/** The properties a change of temperature scale makes wrong. */
const SCALED_PROPERTIES = ['thermostatSetPoint', 'temperature'];

/** What is kept for one device. */
interface DeviceRecord {
  readonly values: Map<string, SampledValue>;
  /** The temperature scale the last device list gave, if any. */
  scale?: string;
}

/**
 * Drops the values an earlier list restored (this list's replace them) and
 * those the device's capabilities no longer cover.
 */
function dropOutdated(
  values: Map<string, SampledValue>,
  capabilities: readonly string[] | undefined,
): void {
  for (const [name, sample] of values) {
    const isUncovered =
      capabilities !== undefined && !isCovered(name, capabilities);
    if (sample.source === 'restored' || isUncovered) values.delete(name);
  }
}

/** A new scale drops the values kept in the old one, flow values included. */
function applyScale(record: DeviceRecord, scale: string | undefined): void {
  if (scale === undefined) return;
  if (record.scale !== undefined && record.scale !== scale) {
    for (const name of SCALED_PROPERTIES) record.values.delete(name);
  }
  record.scale = scale;
}

/** Brings one device's record in line with its device list entry. */
function applyEntry(record: DeviceRecord, entry: ListedDevice): void {
  const { values } = record;
  dropOutdated(values, entry.capabilities);
  applyScale(record, entry.temperatureScale);
  for (const [name, value] of Object.entries(entry.state)) {
    if (values.has(name)) continue;
    values.set(name, {
      value,
      // Older than any report, so the flow's first report replaces it.
      sampledAt: Number.NEGATIVE_INFINITY,
      recorded: 0,
      isUnsent: false,
      source: 'restored',
    });
  }
}

/** The devices kept, in the order they were last updated, oldest first. */
type Records = Map<string, DeviceRecord>;

/** Keeps a device as the most recently updated, within the limit. */
function keep(devices: Records, key: string, record: DeviceRecord): void {
  devices.delete(key);
  devices.set(key, record);
  if (devices.size <= STORE_MAX_DEVICES) return;
  const [oldest] = devices.keys();
  if (oldest !== undefined) devices.delete(oldest);
}

/** Brings the kept devices in line with a device list (see applyList). */
function applyDeviceList(devices: Records, list: unknown): void {
  const listed = readDeviceList(list);
  if (listed === undefined) return;
  for (const key of [...devices.keys()]) {
    if (!listed.has(key)) devices.delete(key);
  }
  for (const [key, entry] of listed) {
    const record = devices.get(key);
    if (record !== undefined) {
      applyEntry(record, entry);
      continue;
    }
    const added: DeviceRecord = { values: new Map() };
    applyEntry(added, entry);
    // A device with nothing to keep takes no place in the store.
    if (added.values.size > 0 || added.scale !== undefined) {
      keep(devices, key, added);
    }
  }
}

export function createDeviceStates(): DeviceStates {
  const devices: Records = new Map();
  let recordings = 0;

  return {
    recordState(endpointId, state, sampledAt) {
      recordings += 1;
      const recorded = recordings;
      const key = keyOf(endpointId);
      const record: DeviceRecord = devices.get(key) ?? { values: new Map() };
      const known = record.values;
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
        known.set(name, {
          value,
          sampledAt,
          recorded,
          isUnsent: true,
          source: 'flow',
        });
      }
      keep(devices, key, record);
    },
    deviceState(endpointId) {
      const known = devices.get(keyOf(endpointId))?.values;
      return known && known.size > 0 ? Object.fromEntries(known) : undefined;
    },
    forgetState(endpointId) {
      devices.delete(keyOf(endpointId));
    },
    markSent(endpointId, properties) {
      const known = devices.get(keyOf(endpointId))?.values;
      for (const name of properties) {
        const sample = known?.get(name);
        if (sample?.isUnsent === true) {
          known?.set(name, { ...sample, isUnsent: false });
        }
      }
    },
    recordings: () => recordings,
    applyList(list) {
      applyDeviceList(devices, list);
    },
  };
}
