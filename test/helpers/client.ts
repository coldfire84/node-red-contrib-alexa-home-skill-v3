import type { MqttClient } from 'mqtt';

import {
  parseMqttTopic,
  validateMqttMessage,
  type DeviceTopic,
} from '../contract/messages.js';

import { matchesFilter } from './topic-filter.js';

/** Throws when a message on a device topic breaks the contract. */
function assertValidMqttMessage(
  topic: string,
  message: unknown,
): { readonly topic: DeviceTopic; readonly message: unknown } {
  const result = validateMqttMessage(topic, message);
  const parsed = parseMqttTopic(topic);
  if (!result.ok || parsed === undefined) {
    throw new Error(
      `MQTT message on ${topic} breaks the contract:\n${result.ok ? 'not a device topic' : result.issues.join('\n')}`,
    );
  }
  return { topic: parsed, message };
}

/** The payload as JSON, or the text itself when it is not JSON. */
function parsePayload(payload: string): unknown {
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return payload;
  }
}

/** How long nextMessage waits by default: long enough for a slow CI runner. */
export const DEFAULT_WAIT_MS = 2000;

export interface RawMqttMessage {
  readonly topic: string;
  /** The payload as UTF-8 text. */
  readonly payload: string;
}

export interface CheckedMqttMessage extends RawMqttMessage {
  readonly parsedTopic: DeviceTopic;
  /** The parsed payload, checked against the MQTT contracts. */
  readonly message: unknown;
}

interface Waiter {
  readonly filter: string;
  readonly resolve: (message: RawMqttMessage) => void;
}

export interface PublishOptions {
  /** Skip the contract check, to send a message the contracts reject. */
  readonly unchecked?: boolean;
}

/**
 * An MQTT client for tests. Messages are queued as they arrive, so a test can
 * publish first and await the reply afterwards without losing it.
 */
export class TestClient {
  readonly username: string;
  readonly #client: MqttClient;
  readonly #received: RawMqttMessage[] = [];
  readonly #waiters: Waiter[] = [];

  constructor(username: string, client: MqttClient) {
    this.username = username;
    this.#client = client;
    client.on('message', (topic, payload) => {
      this.#deliver({ topic, payload: payload.toString('utf8') });
    });
  }

  #deliver(message: RawMqttMessage): void {
    const index = this.#waiters.findIndex((waiter) =>
      matchesFilter(waiter.filter, message.topic),
    );
    const [waiter] = index === -1 ? [] : this.#waiters.splice(index, 1);
    if (waiter === undefined) {
      this.#received.push(message);
    } else {
      waiter.resolve(message);
    }
  }

  /** Subscribes and resolves once the broker has granted the subscription. */
  async subscribe(filter: string): Promise<void> {
    try {
      await this.#client.subscribeAsync(filter);
    } catch (error) {
      // MQTT.js rejects when the broker refuses the subscription.
      throw new Error(`${this.username} may not subscribe to ${filter}.`, {
        cause: error,
      });
    }
  }

  /**
   * Publishes a message as JSON after checking it against the contracts, so
   * a test cannot send something the real sender never would by mistake.
   */
  async publish(
    topic: string,
    message: unknown,
    options: PublishOptions = {},
  ): Promise<void> {
    if (options.unchecked !== true) {
      assertValidMqttMessage(topic, message);
    }
    await this.publishRaw(topic, JSON.stringify(message));
  }

  /**
   * Publishes a payload exactly as given (malformed JSON, for example),
   * optionally at QoS 1 or retained.
   */
  async publishRaw(
    topic: string,
    payload: string,
    options: { readonly qos?: 0 | 1; readonly retain?: boolean } = {},
  ): Promise<void> {
    await this.#client.publishAsync(topic, payload, options);
  }

  /** The next message on a topic matching the filter, unchecked. */
  nextRawMessage(
    filter = '#',
    timeoutMs = DEFAULT_WAIT_MS,
  ): Promise<RawMqttMessage> {
    const index = this.#received.findIndex((message) =>
      matchesFilter(filter, message.topic),
    );
    const [queued] = index === -1 ? [] : this.#received.splice(index, 1);
    if (queued !== undefined) {
      return Promise.resolve(queued);
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { filter, resolve };
      const timer = setTimeout(() => {
        this.#waiters.splice(this.#waiters.indexOf(waiter), 1);
        reject(
          new Error(
            `${this.username} received no message on ${filter} within ${String(timeoutMs)} ms.`,
          ),
        );
      }, timeoutMs);
      this.#waiters.push({
        filter,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      });
    });
  }

  /**
   * The next message on a topic matching the filter, parsed and checked
   * against the contracts. Rejects when it breaks them.
   */
  async nextMessage(
    filter = '#',
    timeoutMs = DEFAULT_WAIT_MS,
  ): Promise<CheckedMqttMessage> {
    const raw = await this.nextRawMessage(filter, timeoutMs);
    const valid = assertValidMqttMessage(raw.topic, parsePayload(raw.payload));
    return { ...raw, parsedTopic: valid.topic, message: valid.message };
  }

  /** Messages that arrived and were not taken by nextMessage yet. */
  get pending(): readonly RawMqttMessage[] {
    return [...this.#received];
  }

  async close(): Promise<void> {
    await this.#client.endAsync();
  }
}
