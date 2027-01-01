/**
 * The values the MQTT messages between the service and the add-in are
 * built from: topic roots, schema numbers, size limits and the state
 * properties. Pure: no I/O.
 */

/**
 * How long the service waits for Node-RED to acknowledge a command. A flow
 * that acknowledges manually must do so within this window; otherwise it
 * should use auto-acknowledge.
 */
export const ACK_TIMEOUT_MS = 1000;

/** The topic roots of device messages (`<root>/<username>/<endpointId>`). */
export type MqttTopicKind = 'command' | 'response' | 'state' | 'message';

/** The first level of every notification topic. */
export const NOTIFICATION_TOPIC_ROOT = 'notification';

/**
 * The level after the username: `user` for messages meant for a person,
 * `system` for messages between the service and the add-in.
 */
export const NOTIFICATION_KINDS = ['user', 'system'] as const;

/**
 * The schema number of every notification payload. A reader handles the
 * numbers it knows and ignores a payload with a higher one.
 */
export const NOTIFICATION_SCHEMA = 1;

/** The largest notification payload read, in bytes of UTF-8. */
export const NOTIFICATION_MAX_PAYLOAD_BYTES = 8192;

/**
 * `notification/<username>/system/devices`: retained, the revision of the
 * account's device list.
 */
export const DEVICES_NOTIFICATION = 'devices';

/** The `type` of the `system/devices` payload. */
export const DEVICES_CHANGED_TYPE = 'devices.changed';

/** The longest alert code, for example "state.unknownDevice". */
export const NOTIFICATION_CODE_MAX_LENGTH = 64;

/** Alert severities the add-in shows; anything else is ignored. */
export const ALERT_SEVERITIES = ['warn', 'error'] as const;

/**
 * The state properties the add-in sends, in the order it writes them. Every
 * other key is dropped, so no other key reaches the broker.
 */
export const MQTT_STATE_PROPERTIES = [
  'brightness',
  'colorBrightness',
  'colorHue',
  'colorSaturation',
  'colorTemperature',
  'contact',
  'humidity',
  'input',
  'lock',
  'mode',
  'motion',
  'mute',
  'percentage',
  'percentageDelta',
  'playback',
  'power',
  'rangeValue',
  'rangeValueDelta',
  'temperature',
  'thermostatMode',
  'thermostatSetPoint',
  'targetSetpointDelta',
  'volume',
  'volumeDelta',
] as const;

export type StateProperty = (typeof MQTT_STATE_PROPERTIES)[number];

/** The first level of every availability topic. */
export const AVAILABILITY_TOPIC_ROOT = 'availability';

/** The service's own availability: one retained message. */
export const PLATFORM_AVAILABILITY_TOPIC = `${AVAILABILITY_TOPIC_ROOT}/platform`;

/** The most devices one availability message lists. */
export const AVAILABILITY_MAX_DEVICES = 1000;

/** The longest endpoint ID an availability message lists. */
export const AVAILABILITY_DEVICE_ID_MAX_LENGTH = 256;

/** The largest availability payload, in bytes of UTF-8. */
export const AVAILABILITY_MAX_PAYLOAD_BYTES = 16_384;

/**
 * The availability payload's schema number, for this install's messages
 * and the service's.
 */
export const AVAILABILITY_SCHEMA = 1;

/** The kind of client this install's availability message comes from. */
export const CLIENT_TYPE_NODE_RED = 'node-red';

/** The statuses the service reports on its availability topic. */
export const PLATFORM_STATUSES = ['online', 'offline'] as const;

/** The largest service availability payload read, in bytes of UTF-8. */
export const PLATFORM_AVAILABILITY_MAX_PAYLOAD_BYTES = 1024;
