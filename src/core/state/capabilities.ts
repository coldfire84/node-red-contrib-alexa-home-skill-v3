/**
 * Which state properties a device's capabilities let the service report.
 * The service keeps every valid property a flow sends, but tells Alexa and
 * Google only about those its capabilities cover,
 * so the rest has no effect. Capabilities are the
 * service's names (PowerController), read from the Alexa interfaces in
 * its device list (Alexa.PowerController). Pure: no I/O.
 */

/** The state properties each capability covers. */
const CAPABILITY_PROPERTIES: Readonly<Record<string, readonly string[]>> = {
  BrightnessController: ['brightness'],
  ColorController: ['colorHue', 'colorSaturation', 'colorBrightness'],
  ColorTemperatureController: ['colorTemperature'],
  ContactSensor: ['contact'],
  // A thermostat reports humidity only with the interface ticked, as on the service.
  HumiditySensor: ['humidity'],
  InputController: ['input'],
  LockController: ['lock'],
  ModeController: ['mode'],
  MotionSensor: ['motion'],
  PercentageController: ['percentage', 'percentageDelta'],
  PlaybackController: ['playback'],
  PowerController: ['power'],
  RangeController: ['rangeValue', 'rangeValueDelta'],
  Speaker: ['volume', 'volumeDelta', 'mute'],
  StepSpeaker: ['volume', 'volumeDelta', 'mute'],
  TemperatureSensor: ['temperature'],
  // Google reports the room temperature with the thermostat.
  ThermostatController: [
    'thermostatSetPoint',
    'thermostatMode',
    'targetSetpointDelta',
    'temperature',
  ],
};

/**
 * The capabilities above that only report: Alexa and Google send no
 * command for them. Any other capability, known here or not, takes one.
 */
const REPORT_ONLY: ReadonlySet<string> = new Set([
  'ContactSensor',
  'HumiditySensor',
  'MotionSensor',
  'TemperatureSensor',
]);

/**
 * Whether a device with these capabilities takes commands: true when any
 * of them is not report-only, and when they are not known.
 */
export const takesCommands = (
  capabilities: readonly string[] | undefined,
): boolean =>
  capabilities === undefined ||
  capabilities.some((capability) => !REPORT_ONLY.has(capability));

/** The capabilities that cover a state property, in a stable order. */
function capabilitiesFor(property: string): string[] {
  return Object.entries(CAPABILITY_PROPERTIES)
    .filter(([, properties]) => properties.includes(property))
    .map(([capability]) => capability);
}

/** Whether one of the capabilities covers the state property. */
export function isCovered(
  property: string,
  capabilities: readonly string[],
): boolean {
  return capabilitiesFor(property).some((capability) =>
    capabilities.includes(capability),
  );
}

/**
 * The state properties in `names` that none of the capabilities covers,
 * each with the capabilities that would. Names that are not state
 * properties are not checked here.
 */
export function unsupportedProperties(
  names: readonly string[],
  capabilities: readonly string[],
): { readonly property: string; readonly neededOneOf: readonly string[] }[] {
  const unsupported = [];
  for (const property of names) {
    const needed = capabilitiesFor(property);
    if (needed.length === 0 || isCovered(property, capabilities)) continue;
    unsupported.push({ property, neededOneOf: needed });
  }
  return unsupported;
}

/** An object's own field, else undefined: nothing comes from a prototype. */
const ownField = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null && Object.hasOwn(value, key)
    ? (value as Readonly<Record<string, unknown>>)[key]
    : undefined;

/** At most this many capabilities are read for one device. */
const MAX_CAPABILITIES = 64;

/** A capability name as the service uses them: PowerController. */
const CAPABILITY_NAME = /^[a-z][a-z0-9]{0,63}$/i;

/** Interfaces every Alexa endpoint has; they cover no state property. */
const ALWAYS_PRESENT = new Set(['Alexa', 'EndpointHealth']);

/**
 * The capability name in one entry of a device's capabilities, or
 * undefined. GET /api/v1/devices answers with Alexa discovery endpoints,
 * whose capabilities are interface objects
 * ({ type: 'AlexaInterface', interface: 'Alexa.PowerController' }); a
 * plain name ('PowerController') is read as it is.
 */
function capabilityName(entry: unknown): string | undefined {
  const raw =
    typeof entry === 'object' && entry !== null
      ? ownField(entry, 'interface')
      : entry;
  if (typeof raw !== 'string') return undefined;
  const name = raw.startsWith('Alexa.') ? raw.slice('Alexa.'.length) : raw;
  if (!CAPABILITY_NAME.test(name) || ALWAYS_PRESENT.has(name)) {
    return undefined;
  }
  return name;
}

/** The capability entries of one device list entry, if it has any. */
function ownCapabilityEntries(device: unknown): unknown[] | undefined {
  const capabilities = ownField(device, 'capabilities');
  return Array.isArray(capabilities) ? capabilities : undefined;
}

/** The capability entries of a device in the device list, if it has any. */
function capabilityEntries(
  devices: unknown,
  endpointId: string,
): unknown[] | undefined {
  if (!Array.isArray(devices)) return undefined;
  const device: unknown = devices.find(
    (entry: unknown) =>
      (entry as { readonly endpointId?: unknown } | null | undefined)
        ?.endpointId === endpointId,
  );
  return ownCapabilityEntries(device);
}

const isFiniteNumber = (value: unknown): value is number =>
  Number.isFinite(value);

/**
 * A range device's limits from the service's device list: the
 * supportedRange of its Alexa.RangeController (0 to 100 for blinds, 0 to
 * 10 for a fan's speed). Undefined when the list, the device or a valid
 * range is not known.
 */
export function deviceRange(
  devices: unknown,
  endpointId: string,
): { readonly min: number; readonly max: number } | undefined {
  const capabilities = capabilityEntries(devices, endpointId) ?? [];
  const range = capabilities
    .slice(0, MAX_CAPABILITIES)
    .find(
      (entry) =>
        (entry as { readonly interface?: unknown } | null)?.interface ===
        'Alexa.RangeController',
    ) as
    | {
        readonly configuration?: {
          readonly supportedRange?: {
            readonly minimumValue?: unknown;
            readonly maximumValue?: unknown;
          };
        };
      }
    | undefined;
  const supported = range?.configuration?.supportedRange;
  const min = supported?.minimumValue;
  const max = supported?.maximumValue;
  return isFiniteNumber(min) && isFiniteNumber(max) && min <= max
    ? { min, max }
    : undefined;
}

/**
 * A device's capabilities from the service's device list, or undefined
 * when the list, the device or its capabilities are not known (yet).
 */
export function deviceCapabilities(
  devices: unknown,
  endpointId: string,
): readonly string[] | undefined {
  return capabilityNames(capabilityEntries(devices, endpointId));
}

/**
 * One device list entry's capabilities, or undefined when it has none
 * listed (see deviceCapabilities).
 */
export function entryCapabilities(
  device: unknown,
): readonly string[] | undefined {
  return capabilityNames(ownCapabilityEntries(device));
}

function capabilityNames(
  capabilities: readonly unknown[] | undefined,
): readonly string[] | undefined {
  if (capabilities === undefined) return undefined;
  const names = new Set<string>();
  for (const entry of capabilities.slice(0, MAX_CAPABILITIES)) {
    const name = capabilityName(entry);
    if (name !== undefined) names.add(name);
  }
  return [...names];
}
