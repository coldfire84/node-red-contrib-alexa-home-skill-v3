/**
 * The MQTT topics: `<kind>/<username>/<endpointId>` for commands, answers
 * and state, `notification/<username>/<user|system>/<name>` for what the
 * service tells the add-in (0.5 and later; never `message/`),
 * `availability/<username>/<installId>` for this install and
 * `availability/platform` for the service. Pure: no I/O.
 */
import type { Availability, Subscription } from '../core/model.js';

import {
  AVAILABILITY_DEVICE_ID_MAX_LENGTH,
  AVAILABILITY_MAX_DEVICES,
  AVAILABILITY_MAX_PAYLOAD_BYTES,
  AVAILABILITY_SCHEMA,
  AVAILABILITY_TOPIC_ROOT,
  CLIENT_TYPE_NODE_RED,
  NOTIFICATION_TOPIC_ROOT,
  PLATFORM_AVAILABILITY_TOPIC,
  type MqttTopicKind,
} from './constants.js';

/** Wildcards, the separator and control characters would change a topic's meaning. */
const UNSAFE_IN_LEVEL = /[#+/\p{Cc}]/u;

/** Whether a string can be one whole topic level. */
export const isSafeLevel = (level: string): boolean =>
  level.length > 0 && !UNSAFE_IN_LEVEL.test(level);

const levelProblem = (name: string, level: string): string | undefined =>
  isSafeLevel(level)
    ? undefined
    : `the ${name} must be non-empty, without "/", "#", "+" or control characters; got ${JSON.stringify(level)}`;

/** An install ID: a random UUID in lower case, as crypto.randomUUID() makes it. */
const INSTALL_ID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;

/** Whether a value is an install ID (a lower-case UUID). */
export const isInstallId = (value: unknown): value is string =>
  typeof value === 'string' && INSTALL_ID.test(value);

/**
 * The availability topic of one install, `availability/<username>/<installId>`,
 * or undefined when the username would not fit in one topic level or the
 * install ID is not one.
 */
const availabilityTopic = (
  username: string,
  installId: string,
): string | undefined =>
  isSafeLevel(username) && isInstallId(installId)
    ? [AVAILABILITY_TOPIC_ROOT, username, installId].join('/')
    : undefined;

/**
 * The topic for one device's message, for example `response/alice/42`.
 * Throws a TypeError when the username or endpoint ID would not fit in one
 * topic level (empty, or with "/", "+", "#" or a control character), so a
 * message never goes to another device's or account's topic.
 */
export function deviceTopic(
  kind: MqttTopicKind,
  username: string,
  endpointId: string,
): string {
  const problem =
    levelProblem('username', username) ??
    levelProblem('endpoint ID', endpointId);
  if (problem !== undefined) {
    throw new TypeError(`Cannot build a ${kind} topic: ${problem}.`);
  }
  return [kind, username, endpointId].join('/');
}

/** How much of a device ID too long to list is shown in the log. */
const AVAILABILITY_ID_SHOWN = 40;

/** An endpoint ID the availability message can carry. */
const isListable = (device: string): boolean =>
  device.length <= AVAILABILITY_DEVICE_ID_MAX_LENGTH;

/** A command node with no device set (an empty ID) has no endpoint. */
const listedDevices = (devices: readonly string[]): string[] =>
  devices.filter((device) => device !== '');

/**
 * The fields every online message has. `runId` marks this run of the
 * process: left out when not given.
 */
const onlineMessage = (version: string, runId?: string) => ({
  status: 'online',
  schema: AVAILABILITY_SCHEMA,
  type: CLIENT_TYPE_NODE_RED,
  version,
  ...(runId === undefined ? {} : { runId }),
});

const withList = (
  version: string,
  listed: readonly string[],
  runId?: string,
): string =>
  JSON.stringify({ ...onlineMessage(version, runId), devices: listed });

/**
 * Why the availability message cannot list every device, or undefined when it
 * can. A list is never cut short: a partial list would tell the service
 * this install does not handle devices it does handle.
 */
export function availabilityListProblem(
  version: string,
  devices: readonly string[],
  runId?: string,
): string | undefined {
  const listed = listedDevices(devices);
  const tooLong = listed.find((device) => !isListable(device));
  if (tooLong !== undefined) {
    return `the device ID "${tooLong.slice(0, AVAILABILITY_ID_SHOWN)}…" is longer than ${String(AVAILABILITY_DEVICE_ID_MAX_LENGTH)} characters`;
  }
  if (listed.length > AVAILABILITY_MAX_DEVICES) {
    return `${String(listed.length)} devices have command nodes, more than the ${String(AVAILABILITY_MAX_DEVICES)} it can list`;
  }
  const bytes = new TextEncoder().encode(
    withList(version, listed, runId),
  ).length;
  if (bytes > AVAILABILITY_MAX_PAYLOAD_BYTES) {
    return `the list would take ${String(bytes)} bytes, more than the ${String(AVAILABILITY_MAX_PAYLOAD_BYTES)} allowed`;
  }
  return undefined;
}

/**
 * The online payload. It lists every device, or, when the whole list
 * cannot be sent (availabilityListProblem), no list at all: never part of it.
 * A message without a list says nothing about the devices; the service
 * routes no commands by it.
 */
export function availabilityPayload(
  version: string,
  devices: readonly string[],
  runId?: string,
): string {
  return availabilityListProblem(version, devices, runId) === undefined
    ? withList(version, listedDevices(devices), runId)
    : JSON.stringify(onlineMessage(version, runId));
}

/**
 * The add-in's availability messages for one install, or undefined when the
 * username or install ID cannot form a topic .
 */
export function availabilityMessages(
  username: string | undefined,
  installId: string,
  version: string,
  runId?: string,
): Availability | undefined {
  const topic =
    username === undefined ? undefined : availabilityTopic(username, installId);
  if (topic === undefined) return undefined;
  return {
    online: (devices) => ({
      topic,
      payload: availabilityPayload(version, devices, runId),
      retain: true,
      qos: 1,
    }),
    listProblem: (devices) => availabilityListProblem(version, devices, runId),
    // QoS 0: mqtt waits for QoS 1 acknowledgements before it disconnects,
    // with no time limit. If this one is lost, so is the DISCONNECT, and the
    // broker publishes the Last Will (the same empty message) instead.
    offline: { topic, payload: '', retain: true, qos: 0 },
  };
}

/**
 * Commands stay at QoS 0: each is answered or timed out within seconds,
 * the session is clean, so a command is never kept for a later connection
 * either way, and QoS 1 would only add an acknowledgement per command for
 * the broker and could deliver a command again after its deadline.
 */
const COMMAND_QOS = 0;
/**
 * Notifications at QoS 1, as the service publishes them: the broker sends
 * them, the retained device list revision included, at QoS 1 and keeps each
 * until the add-in acknowledges it. A notification that arrives twice does
 * no harm: the same revision again fetches nothing, and an alert is shown
 * again.
 */
const NOTIFICATION_QOS = 1;

/**
 * What the add-in subscribes to once connected, in this order: the
 * commands at QoS 0, then the notifications at QoS 1. Never `message/`: the service sends
 * the same alerts on `notification/` too, for this version and later. The
 * notification filter must equal the broker's pattern `notification/%u/#`
 * for the username, or the broker refuses it. Built by plain
 * concatenation, as the add-in always has: the broker's rules decide what
 * is allowed, and a notification topic whose username is not one level is
 * never read.
 */
export function commandSubscriptions(
  username: string,
): readonly Subscription[] {
  return [
    { filter: `command/${username}/#`, qos: COMMAND_QOS },
    {
      filter: `${NOTIFICATION_TOPIC_ROOT}/${username}/#`,
      qos: NOTIFICATION_QOS,
    },
  ];
}

/**
 * The service's availability at QoS 1, as it publishes it: a retained
 * record that changes rarely, so the broker keeps each change until the
 * add-in has it. Read by every account; published only by the service.
 */
export const platformSubscription = (): Subscription => ({
  filter: PLATFORM_AVAILABILITY_TOPIC,
  qos: 1,
});

/**
 * What an inbound topic is: a command for a device, a notification, or
 * the service's availability.
 */
export type InboundTopic =
  | {
      readonly kind: 'command';
      /** The topic's third level: the device. */
      readonly endpointId: string;
    }
  /** Under `notification/`: read (or ignored) by notifications.ts. */
  | { readonly kind: 'notification' }
  | { readonly kind: 'platform' };

/**
 * Reads an inbound topic: exactly `command/<username>/<endpointId>` for
 * this account's username, each level one whole topic level, or any topic
 * under `notification/` (whose shape the notification reader checks, so
 * one it does not read is ignored quietly), or `availability/platform`.
 * Undefined for any other topic.
 */
export function parseInboundTopic(
  topic: string,
  username: string | undefined,
): InboundTopic | undefined {
  if (topic === PLATFORM_AVAILABILITY_TOPIC) return { kind: 'platform' };
  if (topic.startsWith(`${NOTIFICATION_TOPIC_ROOT}/`)) {
    return { kind: 'notification' };
  }
  const [kind, topicUser = '', endpointId = '', ...rest] = topic.split('/');
  const isCommand =
    kind === 'command' && rest.length === 0 && topicUser === username;
  return isCommand && isSafeLevel(topicUser) && isSafeLevel(endpointId)
    ? { kind: 'command', endpointId }
    : undefined;
}
