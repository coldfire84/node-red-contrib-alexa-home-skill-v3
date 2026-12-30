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

/** The capabilities that cover a state property, in a stable order. */
function capabilitiesFor(property: string): string[] {
  return Object.entries(CAPABILITY_PROPERTIES)
    .filter(([, properties]) => properties.includes(property))
    .map(([capability]) => capability);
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
    if (needed.length === 0) continue;
    if (needed.some((capability) => capabilities.includes(capability))) {
      continue;
    }
    unsupported.push({ property, neededOneOf: needed });
  }
  return unsupported;
}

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
  let raw = entry;
  if (typeof entry === 'object' && entry !== null) {
    raw = (entry as { readonly interface?: unknown }).interface;
  }
  if (typeof raw !== 'string') return undefined;
  const name = raw.startsWith('Alexa.') ? raw.slice('Alexa.'.length) : raw;
  if (!CAPABILITY_NAME.test(name) || ALWAYS_PRESENT.has(name)) {
    return undefined;
  }
  return name;
}

/**
 * A device's capabilities from the service's device list, or undefined
 * when the list, the device or its capabilities are not known (yet).
 */
export function deviceCapabilities(
  devices: unknown,
  endpointId: string,
): readonly string[] | undefined {
  if (!Array.isArray(devices)) return undefined;
  const device: unknown = devices.find(
    (entry: unknown) =>
      (entry as { readonly endpointId?: unknown } | null | undefined)
        ?.endpointId === endpointId,
  );
  const capabilities = (
    device as { readonly capabilities?: unknown } | undefined
  )?.capabilities;
  if (!Array.isArray(capabilities)) return undefined;
  const names = new Set<string>();
  for (const entry of capabilities.slice(0, MAX_CAPABILITIES) as unknown[]) {
    const name = capabilityName(entry);
    if (name !== undefined) names.add(name);
  }
  return [...names];
}
