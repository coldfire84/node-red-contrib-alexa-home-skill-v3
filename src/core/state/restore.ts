/**
 * The service's stored state of each device, as its device list gives it
 * back to the add-in (the `bridge` details of each entry, from web 0.64):
 * where the state node starts from after Node-RED restarts. Only the values
 * a relative command starts from are read, each checked as a flow's state
 * is, and only for capabilities the same entry lists. Anything else in the
 * details is ignored, so a later service can add to them. Pure: no I/O.
 */
import type { StateProperties } from '../model.js';
import { canonicalEndpointId } from '../device-list-sync.js';

import { entryCapabilities, isCovered } from './capabilities.js';
import { RESTORABLE_PROPERTIES } from './command-to-state.js';
import { checkState } from './validate.js';

/** The key of a device list entry that carries the bridge details. */
const BRIDGE_KEY = 'bridge';

/** The scales a thermostat or temperature sensor can be set to. */
const TEMPERATURE_SCALES: readonly string[] = ['CELSIUS', 'FAHRENHEIT'];

/** What the add-in reads of one device list entry. */
export interface ListedDevice {
  /** The entry's capabilities; undefined when it lists none. */
  readonly capabilities: readonly string[] | undefined;
  /** The service's stored values a relative command can start from. */
  readonly state: StateProperties;
  /** The device's temperature scale, when it has one. */
  readonly temperatureScale: string | undefined;
}

/** A JSON object of its own: not an array, not a class instance. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** An own property of a plain object, else undefined. */
const ownValue = (value: unknown, key: string): unknown =>
  isPlainObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;

/** Whether a flow could send the value for this property. */
const isValid = (property: string, value: unknown): boolean =>
  checkState({ [property]: value }).problems.length === 0;

/**
 * The bridge details of one device list entry: the restorable values its
 * capabilities cover and that pass the state checks, and its temperature
 * scale when it is exactly CELSIUS or FAHRENHEIT.
 */
export function readBridge(entry: unknown): ListedDevice {
  const capabilities = entryCapabilities(entry);
  const bridge = ownValue(entry, BRIDGE_KEY);
  const stored = ownValue(bridge, 'state');
  const state: Record<string, unknown> = {};
  for (const property of RESTORABLE_PROPERTIES) {
    const value = ownValue(stored, property);
    if (
      value !== undefined &&
      capabilities !== undefined &&
      isCovered(property, capabilities) &&
      isValid(property, value)
    ) {
      state[property] = value;
    }
  }
  const scale = ownValue(bridge, 'temperatureScale');
  return {
    capabilities,
    state,
    temperatureScale:
      typeof scale === 'string' && TEMPERATURE_SCALES.includes(scale)
        ? scale
        : undefined,
  };
}

/**
 * Every device on a device list, by canonical endpoint ID; undefined when
 * the list is not a list of devices with endpoint IDs. An ID listed twice
 * keeps its first entry.
 */
export function readDeviceList(
  devices: unknown,
): ReadonlyMap<string, ListedDevice> | undefined {
  if (!Array.isArray(devices)) return undefined;
  const listed = new Map<string, ListedDevice>();
  for (const entry of devices as unknown[]) {
    const id = canonicalEndpointId(ownValue(entry, 'endpointId'));
    if (id === undefined) return undefined;
    if (!listed.has(id)) listed.set(id, readBridge(entry));
  }
  return listed;
}

/**
 * The device list without the bridge details, for the editor: they hold
 * device readings, which the browser has no use for.
 */
export function withoutBridgeDetails(devices: unknown): unknown {
  if (!Array.isArray(devices)) return devices;
  return (devices as unknown[]).map((entry) => {
    if (!isPlainObject(entry) || !Object.hasOwn(entry, BRIDGE_KEY)) {
      return entry;
    }
    return Object.fromEntries(
      Object.entries(entry).filter(([key]) => key !== BRIDGE_KEY),
    );
  });
}
