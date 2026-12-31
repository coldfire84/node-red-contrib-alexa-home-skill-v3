/**
 * What the add-in does with a message on its notification topic,
 * `notification/<username>/<user|system>/<name>` (exactly four levels):
 *
 * - `notification/<username>/user/<endpointId or "account">`: an alert for
 *   the person, shown on the account node. QoS 1, not retained.
 * - `notification/<username>/system/devices`: the revision of the account's
 *   device list, which goes to the device list. Retained, QoS 1. An empty
 *   payload clears it.
 *
 * Anything else (an empty payload, a kind, system name or type this version
 * does not know, a schema number higher than it knows, a payload over
 * NOTIFICATION_MAX_PAYLOAD_BYTES, a topic of another shape or account) is
 * ignored at debug level, so a later service can add names and fields
 * without breaking this version.
 *
 * Text from the service is treated as untrusted: control and direction
 * characters are removed and its length capped before it reaches the log.
 * Pure: no I/O.
 */
import type { Inbound } from '../core/model.js';

import {
  ALERT_SEVERITIES,
  DEVICES_CHANGED_TYPE,
  DEVICES_NOTIFICATION,
  NOTIFICATION_CODE_MAX_LENGTH,
  NOTIFICATION_KINDS,
  NOTIFICATION_MAX_PAYLOAD_BYTES,
  NOTIFICATION_SCHEMA,
  NOTIFICATION_TOPIC_ROOT,
} from './constants.js';
import { isSafeLevel } from './topics.js';

type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

interface NotificationTopic {
  readonly username: string;
  readonly kind: NotificationKind;
  /** The last level: an endpoint ID or "account" (user), a name (system). */
  readonly name: string;
}

/** What a notification means, or why it is ignored. */
type Reading =
  | {
      readonly kind: 'user';
      readonly severity: (typeof ALERT_SEVERITIES)[number];
      readonly message: string;
    }
  | { readonly kind: 'devices-changed'; readonly revision: number }
  | { readonly kind: 'ignored'; readonly reason: string };

type Fields = Readonly<Record<string, unknown>>;

const NOTIFICATION_LEVELS = 4;

const isKind = (value: string): value is NotificationKind =>
  (NOTIFICATION_KINDS as readonly string[]).includes(value);

/** Splits a notification topic, or says why it is not one. */
function parseNotificationTopic(
  topic: string,
): NotificationTopic | { readonly problem: string } {
  const levels = topic.split('/');
  const [root, username = '', kind = '', name = ''] = levels;
  if (root !== NOTIFICATION_TOPIC_ROOT) {
    return { problem: `is not a notification topic: ${topic}` };
  }
  if (levels.length !== NOTIFICATION_LEVELS) {
    return {
      problem: `has ${String(levels.length)} levels, not 4: ${topic}`,
    };
  }
  if (!isSafeLevel(username) || !isSafeLevel(name)) {
    return { problem: `has an empty or unsafe level: ${topic}` };
  }
  if (!isKind(kind)) {
    return { problem: `has a kind this version does not know: ${topic}` };
  }
  return { username, kind, name };
}

/** Whether a value is a device-list revision: a safe whole number from 0. */
export const isDevicesRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const ignored = (reason: string): Reading => ({ kind: 'ignored', reason });

const got = (value: unknown): string =>
  value === undefined ? 'nothing' : JSON.stringify(value);

const utf8 = new TextDecoder('utf-8');

/** The payload as a JSON object, or why it is not one. */
function payloadFields(
  payload: Uint8Array,
): { readonly fields: Fields } | { readonly problem: string } {
  if (payload.byteLength > NOTIFICATION_MAX_PAYLOAD_BYTES) {
    return {
      problem: `the payload has ${String(payload.byteLength)} bytes, more than ${String(NOTIFICATION_MAX_PAYLOAD_BYTES)}`,
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(utf8.decode(payload));
  } catch {
    return { problem: 'the payload is not JSON' };
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? { fields: value as Fields }
    : { problem: 'the payload is not a JSON object' };
}

/** Why the schema number rules the payload out, or undefined. */
function schemaProblem(schema: unknown): string | undefined {
  if (
    typeof schema !== 'number' ||
    !Number.isSafeInteger(schema) ||
    schema < 1
  ) {
    return 'the payload has no schema number';
  }
  return schema > NOTIFICATION_SCHEMA
    ? `schema ${String(schema)} is newer than this version reads (${String(NOTIFICATION_SCHEMA)})`
    : undefined;
}

const isSeverity = (
  value: unknown,
): value is (typeof ALERT_SEVERITIES)[number] =>
  (ALERT_SEVERITIES as readonly unknown[]).includes(value);

function readSystem(name: string, fields: Fields): Reading {
  if (name !== DEVICES_NOTIFICATION) {
    return ignored(
      `system notification "${name}" is not one this version reads`,
    );
  }
  const { type, revision, time } = fields;
  if (type !== DEVICES_CHANGED_TYPE) {
    return ignored(
      `system notification type ${got(type)} is not one this version reads`,
    );
  }
  if (!isDevicesRevision(revision)) {
    return ignored(
      `/revision must be a whole number from 0 (a safe integer); got ${got(revision)}`,
    );
  }
  if (typeof time !== 'string' || time === '') {
    return ignored(`/time must be a non-empty string; got ${got(time)}`);
  }
  return { kind: 'devices-changed', revision };
}

function readUser(fields: Fields): Reading {
  const { severity, message, code } = fields;
  if (!isSeverity(severity)) {
    return ignored(`/severity must be "warn" or "error"; got ${got(severity)}`);
  }
  if (typeof message !== 'string') {
    return ignored(`/message must be a string; got ${got(message)}`);
  }
  if (
    code !== undefined &&
    (typeof code !== 'string' ||
      code === '' ||
      code.length > NOTIFICATION_CODE_MAX_LENGTH)
  ) {
    return ignored(
      `/code must be a string of 1 to ${String(NOTIFICATION_CODE_MAX_LENGTH)} characters; got ${got(code)}`,
    );
  }
  return { kind: 'user', severity, message };
}

/** Reads a notification with a payload for the account `username`. */
function readNotification(
  parsed: NotificationTopic,
  payload: Uint8Array,
): Reading {
  const read = payloadFields(payload);
  if ('problem' in read) return ignored(read.problem);
  const { fields } = read;
  const problem = schemaProblem(fields.schema);
  if (problem !== undefined) return ignored(problem);
  return parsed.kind === 'system'
    ? readSystem(parsed.name, fields)
    : readUser(fields);
}

/** The most characters of an alert shown. */
const NOTICE_MAX_LENGTH = 1000;

/** Line breaks and other control characters, shown as one space. */
const CONTROL = /[\p{Cc}\u{2028}\u{2029}]+/gu;
/**
 * Characters that change the direction of the text around them, and
 * characters that take no space (which can hide text in a terminal).
 */
const INVISIBLE =
  /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}\u{FEFF}]/gu;

/**
 * Text from the service as one plain line, safe to log: no control or
 * direction characters (which could forge or hide log lines in a
 * terminal), at most NOTICE_MAX_LENGTH characters.
 */
function displayText(text: string): string {
  const plain = text.replaceAll(INVISIBLE, '').replaceAll(CONTROL, ' ').trim();
  const characters = Array.from(plain);
  return characters.length <= NOTICE_MAX_LENGTH
    ? plain
    : `${characters.slice(0, NOTICE_MAX_LENGTH - 1).join('')}…`;
}

/** What a reading means to the session. */
function toInbound(topic: string, reading: Reading): Inbound[] {
  switch (reading.kind) {
    case 'user': {
      const message = displayText(reading.message);
      return message === ''
        ? [
            {
              kind: 'ignored',
              detail: `Ignoring an empty alert on ${displayText(topic)}`,
            },
          ]
        : [
            {
              kind: 'notice',
              notice: { severity: reading.severity, message },
            },
          ];
    }
    case 'devices-changed': {
      return [{ kind: 'devices-changed', revision: reading.revision }];
    }
    default: {
      return [
        {
          kind: 'ignored',
          detail: `Ignoring a notification on ${displayText(topic)}: ${displayText(reading.reason)}`,
        },
      ];
    }
  }
}

/** Reads a notification for the account `username`. Never throws. */
export function decodeNotification(
  topic: string,
  payload: Uint8Array,
  username: string | undefined,
): Inbound[] {
  const parsed = parseNotificationTopic(topic);
  if ('problem' in parsed) {
    return toInbound(topic, ignored(`the topic ${parsed.problem}`));
  }
  if (parsed.username !== username) {
    return toInbound(
      topic,
      ignored(`the topic is for another account: ${topic}`),
    );
  }
  if (payload.byteLength === 0) {
    // An empty retained payload on system/devices clears the revision.
    return parsed.kind === 'system' && parsed.name === DEVICES_NOTIFICATION
      ? [{ kind: 'devices-changed', revision: undefined }]
      : toInbound(topic, ignored('the payload is empty (a cleared message)'));
  }
  return toInbound(topic, readNotification(parsed, payload));
}
