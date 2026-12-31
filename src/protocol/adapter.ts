/**
 * The MQTT protocol as a ProtocolAdapter: topics and payloads exactly as
 * the add-in has always used them, plus the availability and notification
 * topics.
 */
import type { CommandReading, Inbound } from '../core/model.js';
import type { ProtocolAdapter } from '../core/ports.js';

import { mapAlexaDirective } from './alexa-directive.js';
import { nodeRedClientId } from './client-id.js';
import { ACK_TIMEOUT_MS } from './constants.js';
import { decodeInbound, encodeAck, stateMessage } from './envelopes.js';
import { get, has } from './fields.js';
import { mapGoogleExecution } from './google-execution.js';
import { decodeNotification } from './notifications.js';
import { readPlatformAvailability } from './platform.js';
import {
  availabilityMessages,
  commandSubscriptions,
  deviceTopic,
  parseInboundTopic,
  platformSubscription,
  type InboundTopic,
} from './topics.js';

/**
 * The largest inbound command decoded, in bytes. Commands are a few
 * kilobytes at most; a larger message is ignored before it is parsed.
 * Notifications have their own, smaller limit (constants.ts).
 */
export const MAX_INBOUND_BYTES = 65_536;

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value !== '';

/** The longest all-digit endpoint ID read as a number, and its most digits. */
const MAX_ID_TEXT = 20;
const MAX_ID_DIGITS = 15;
const MAX_ID_NUMBER = 1e15;

/**
 * An endpoint ID as the number the service reads it as, or undefined when
 * it is not one: the rules the service reads endpoint IDs by, so
 * "7", "007" and 7 are one device. The service publishes on the device's
 * own topic and passes on the ID as the request spelled it.
 */
function endpointNumber(id: unknown): number | undefined {
  if (typeof id === 'number') {
    return Number.isSafeInteger(id) && id >= 0 && id < MAX_ID_NUMBER
      ? id
      : undefined;
  }
  if (typeof id !== 'string' || id.length > MAX_ID_TEXT || !/^\d+$/u.test(id)) {
    return undefined;
  }
  const digits = id.replace(/^0+(?=\d)/u, '');
  return digits.length > MAX_ID_DIGITS ? undefined : Number(digits);
}

/** True when a message's endpoint ID names the topic's device. */
function isTopicEndpoint(id: unknown, topicId: string): boolean {
  if (id === topicId) return true;
  const number = endpointNumber(id);
  return number !== undefined && number === endpointNumber(topicId);
}

/** Why an Alexa directive cannot be read, or undefined when it can. */
function directiveProblem(
  directive: unknown,
  endpointId: string,
): string | undefined {
  if (!isObject(directive)) return 'the directive is not an object';
  const { header, endpoint, payload } = directive;
  if (!isObject(header) || !isText(header.name)) {
    return 'the directive has no header with a name';
  }
  if (!isObject(payload)) return 'the directive has no payload object';
  return isObject(endpoint) && isTopicEndpoint(endpoint.endpointId, endpointId)
    ? undefined
    : "the directive's endpoint ID is not the topic's";
}

/** Why a Google execution cannot be read, or undefined when it can. */
function executionProblem(
  message: Readonly<Record<string, unknown>>,
  endpointId: string,
): string | undefined {
  if (!isTopicEndpoint(message.id, endpointId)) {
    return "the execution's device ID is not the topic's";
  }
  const executions = fieldOf(message.execution, 'execution');
  const first: unknown = Array.isArray(executions) ? executions[0] : undefined;
  if (!isObject(first) || !isText(first.command)) {
    return 'the execution has no command';
  }
  return first.params === undefined || isObject(first.params)
    ? undefined
    : "the execution's params are not an object";
}

/**
 * Why a decoded command message cannot be read, or undefined when it can:
 * an Alexa directive `{ directive: { header, endpoint, payload } }` with a
 * name and the endpoint ID, or a Google execution `{ requestId, id,
 * execution: { execution: [{ command, params }] } }`. Either must name the
 * device in its topic, so a command published on one device's topic never
 * reaches another device.
 */
function envelopeProblem(
  message: Readonly<Record<string, unknown>>,
  endpointId: string,
): string | undefined {
  if (has(message, 'directive')) {
    return directiveProblem(message.directive, endpointId);
  }
  if (has(message, 'execution')) return executionProblem(message, endpointId);
  return 'it is neither an Alexa directive nor a Google execution';
}

type Delivery = Parameters<ProtocolAdapter['decode']>[2];

/**
 * The topic of a message to decode, or why it is ignored before it is
 * parsed: a topic that is neither this account's command topic nor a
 * notification, a retained command, or a command over MAX_INBOUND_BYTES.
 */
function deliveryProblem(
  topic: string,
  payload: Uint8Array,
  delivery: Delivery,
): { readonly topic: InboundTopic } | { readonly warning: string } {
  const inboundTopic = parseInboundTopic(topic, delivery.username);
  if (inboundTopic === undefined) {
    return { warning: `Ignoring an MQTT message on unexpected topic ${topic}` };
  }
  if (inboundTopic.kind !== 'command') return { topic: inboundTopic };
  // A command the broker kept (published with the retain flag) would be
  // acted on again by every new subscription, as after a restart, when
  // the IDs of commands already taken are forgotten: only a command
  // published now is acted on.
  if (delivery.isRetained) {
    return {
      warning: `Ignoring a retained MQTT message on command topic ${topic}: commands are acted on only when they are sent`,
    };
  }
  if (payload.byteLength > MAX_INBOUND_BYTES) {
    return {
      warning: `Ignoring an MQTT message of ${String(payload.byteLength)} bytes on topic ${topic}: the most read is ${String(MAX_INBOUND_BYTES)}`,
    };
  }
  return { topic: inboundTopic };
}

/** A field of an object, or undefined for anything else. Never throws. */
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;

/**
 * The ID a response to the command must carry, if the message has one. It
 * never throws: decoding must not depend on it.
 */
function commandMessageId(message: Readonly<Record<string, unknown>>): unknown {
  if (has(message, 'execution')) return fieldOf(message, 'requestId');
  return fieldOf(fieldOf(fieldOf(message, 'directive'), 'header'), 'messageId');
}

/**
 * The command's identity, to tell a repeat: its ID and device. Alexa's
 * messageId is unique per directive. Google's requestId covers the whole
 * EXECUTE request, which can hold several commands for one device (even the
 * same command with other parameters), and the service sends one message
 * for each: so the whole execution, parameters included, is part of it. A
 * repeat is the same message again, so it has the same identity.
 */
function commandId(
  message: Readonly<Record<string, unknown>>,
  endpointId: unknown,
  messageId: unknown,
): string | undefined {
  if (typeof messageId !== 'string' || messageId === '') return undefined;
  if (!has(message, 'execution')) {
    return JSON.stringify(['alexa', messageId, String(endpointId)]);
  }
  const executions = fieldOf(fieldOf(message, 'execution'), 'execution');
  return JSON.stringify([
    'google',
    messageId,
    String(endpointId),
    executions ?? null,
  ]);
}

const alexaUnsupported = (name: unknown): string =>
  `Alexa directive "${String(name)}" is not supported by this node`;
const googleUnsupported = (command: unknown): string =>
  `Google command "${String(command)}" is not supported by this node`;

function readAlexaDirective(
  message: Readonly<Record<string, unknown>>,
): CommandReading {
  const directive = get(message, 'directive');
  const header = get(directive, 'header');
  const endpoint = get(directive, 'endpoint');
  const name = get(header, 'name');
  const base = {
    messageId: get(header, 'messageId'),
    endpointId: get(endpoint, 'endpointId'),
  };
  const details = { command: name, extraInfo: get(endpoint, 'cookie') };
  const mapped = mapAlexaDirective(name, get(directive, 'payload'));
  if (!mapped) return { kind: 'unsupported', warning: alexaUnsupported(name) };
  return {
    kind: 'command',
    command: {
      ...base,
      fields: { ...details, ...mapped, assistant: 'alexa' },
    },
  };
}

function readGoogleExecution(
  message: Readonly<Record<string, unknown>>,
): CommandReading {
  // The service sends one message per device; `id` is this message's device.
  const executions = get(get(message, 'execution'), 'execution');
  const execution = get(executions, '0');
  const details = {
    command: get(execution, 'command'),
    // The same object as in the message: the mapping may change it.
    params: get(execution, 'params'),
  };
  const base = {
    messageId: get(message, 'requestId'),
    endpointId: get(message, 'id'),
  };
  const mapped = mapGoogleExecution(details.command, details.params);
  if (!mapped) {
    return { kind: 'unsupported', warning: googleUnsupported(details.command) };
  }
  return {
    kind: 'command',
    command: {
      ...base,
      fields: { ...details, ...mapped, assistant: 'google' },
    },
  };
}

function readCommandMessage(
  message: Readonly<Record<string, unknown>>,
): CommandReading {
  if (has(message, 'directive')) return readAlexaDirective(message);
  if (has(message, 'execution')) return readGoogleExecution(message);
  // Routed only to command nodes without a device; not a usable command.
  throw new TypeError(
    'A command message must be an Alexa directive or a Google execution.',
  );
}

/**
 * The service's availability record. A malformed one is ignored (a debug
 * line), so it never changes what the add-in believes about the service.
 */
function decodePlatform(payload: Uint8Array): Inbound[] {
  const result = readPlatformAvailability(payload);
  if (!result.ok) {
    return [
      {
        kind: 'ignored',
        detail: `Ignoring the service's availability message: ${result.problem}.`,
      },
    ];
  }
  return [{ kind: 'platform', status: result.status }];
}

export const mqttAdapter: ProtocolAdapter = {
  // The shared timing budget: the service's acknowledgement window.
  ackTimeoutMs: ACK_TIMEOUT_MS,
  connectPlan: (account) => {
    // The client ID is the username and the install ID, kept across
    // restarts and upgrades: the broker allows one connection per client
    // ID, so an install has one live session whatever its version (the
    // version is in availability), and the username lets a broker check that
    // the client ID belongs to the account that logs in.
    const clientId = nodeRedClientId(account.username, account.installId);
    const availability = availabilityMessages(
      account.username,
      account.installId,
      account.addInVersion,
      account.runId,
    );
    return {
      host: account.host,
      username: account.username,
      password: account.password,
      clientId,
      subscriptions: commandSubscriptions(String(account.username)),
      platform: platformSubscription(),
      ...(availability ? { availability } : {}),
    };
  },

  decode(topic, payload, delivery) {
    const invalid = (warning: string): Inbound[] => [
      { kind: 'invalid', warning },
    ];
    const checked = deliveryProblem(topic, payload, delivery);
    if ('warning' in checked) return invalid(checked.warning);
    const inboundTopic = checked.topic;
    if (inboundTopic.kind === 'notification') {
      return decodeNotification(topic, payload, delivery.username);
    }
    if (inboundTopic.kind === 'platform') return decodePlatform(payload);
    const decoded = decodeInbound(payload);
    if (!decoded.ok) {
      return invalid(
        decoded.error === 'malformed-json'
          ? `Ignoring malformed MQTT message on topic ${topic}: ${decoded.detail}`
          : `Ignoring non-object MQTT message on topic ${topic}`,
      );
    }
    const message = decoded.value;
    const { endpointId } = inboundTopic;
    const problem = envelopeProblem(message, endpointId);
    if (problem !== undefined) {
      return invalid(`Ignoring a command on topic ${topic}: ${problem}`);
    }
    const messageId = commandMessageId(message);
    // Only a command the nodes can read is recorded as taken: one refused
    // for its fields must not make a corrected retry with the same ID look
    // like a repeat.
    const isReadable = readCommandMessage(message).kind === 'command';
    return [
      {
        kind: 'command',
        endpointId,
        messageId,
        commandId: isReadable
          ? commandId(message, endpointId, messageId)
          : undefined,
        message,
      },
    ];
  },

  readCommand: readCommandMessage,

  encodeAck: (username, ack, installId, handledMs) => ({
    topic: deviceTopic('response', String(username), ack.endpointId),
    payload: encodeAck(ack, installId, handledMs),
  }),

  encodeState: (username, update, installId) => ({
    topic: deviceTopic('state', String(username), update.endpointId),
    payload: JSON.stringify(
      stateMessage(update.messageId, update.state, installId),
    ),
  }),
};
