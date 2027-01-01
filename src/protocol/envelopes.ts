/**
 * The MQTT payloads, as JSON: the add-in's `response/` and `state/`
 * messages, and decoding of the commands it receives on `command/`.
 * Pure: no I/O, and nothing here throws on bad input.
 */
import type { AckReason, CommandAck, StateProperties } from '../core/model.js';

import { MQTT_STATE_PROPERTIES, type StateProperty } from './constants.js';

/** `response/<username>/<endpointId>`. */
interface ResponseMessage {
  readonly messageId: string;
  readonly success: boolean;
  /** Only on an automatic acknowledgement. */
  readonly auto?: true;
  /** Only on a failure the add-in answered by itself. */
  readonly reason?: AckReason;
  readonly installId?: string;
  /** Milliseconds from receiving the command to sending this answer. */
  readonly handledMs?: number;
}

/**
 * `response/<username>/<endpointId>`:
 * `{ messageId, success, auto, reason, installId, handledMs }`. `auto`
 * tells the service the command node answered by itself, `reason` why the
 * add-in answered a failure by itself (from 0.6.1), the install ID that the
 * answer came from add-in 0.5 or later, and handledMs how long the add-in
 * and the flow took to answer; services before them ignore the fields.
 */
export function encodeAck(
  ack: CommandAck,
  installId?: string,
  handledMs?: number,
): string {
  // JSON leaves out the fields that are not known.
  const message: ResponseMessage = {
    messageId: ack.messageId,
    success: ack.success,
    auto: ack.auto,
    reason: ack.reason,
    installId,
    handledMs,
  };
  return JSON.stringify(message);
}

/** The state property names, with the values the flow sent. */
type WireState = Readonly<Partial<Record<StateProperty, unknown>>>;

/**
 * `state/<username>/<endpointId>`: `{ messageId, installId, payload: { state } }`
 * (the install ID as in encodeAck).
 */
export interface StateMessage {
  readonly messageId: string;
  readonly installId?: string;
  readonly payload: { readonly state: WireState };
}

/**
 * The state message for a flow's state. Only the properties the service
 * reads are kept, in the order the add-in has always written them; other
 * keys are dropped, as are properties whose value is undefined.
 */
export function stateMessage(
  messageId: string,
  state: StateProperties,
  installId?: string,
): StateMessage {
  const wire: Record<string, unknown> = {};
  for (const property of MQTT_STATE_PROPERTIES) {
    wire[property] = state[property];
  }
  return {
    messageId,
    ...(installId === undefined ? {} : { installId }),
    payload: { state: wire },
  };
}

export type Decoded =
  | { readonly ok: true; readonly value: Readonly<Record<string, unknown>> }
  | {
      readonly ok: false;
      readonly error: 'malformed-json';
      /** The JSON parser's message. */
      readonly detail: string;
    }
  | { readonly ok: false; readonly error: 'not-an-object' };

/**
 * UTF-8 without removing a byte order mark, like Buffer#toString(): a
 * payload that starts with one stays malformed JSON, as before.
 */
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });

/** Decodes an inbound payload. Never throws. */
export function decodeInbound(payload: Uint8Array): Decoded {
  let value: unknown;
  try {
    value = JSON.parse(utf8.decode(payload));
  } catch (error) {
    return {
      ok: false,
      error: 'malformed-json',
      // JSON.parse and TextDecoder only throw errors (SyntaxError, TypeError).
      detail: (error as Error).message,
    };
  }
  if (value === null || typeof value !== 'object') {
    return { ok: false, error: 'not-an-object' };
  }
  return { ok: true, value: value as Readonly<Record<string, unknown>> };
}
