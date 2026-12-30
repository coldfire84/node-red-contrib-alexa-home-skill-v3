/**
 * Test harness for characterising the add-in's nodes, loaded from the build
 * (dist/alexa.js).
 *
 * The nodes call require('mqtt') and the global fetch directly, so the
 * harness swaps in fakes without changing production code:
 *  - mqtt: a fake module is placed in require.cache before dist/alexa.js loads.
 *  - fetch: globalThis.fetch is replaced with a stub that returns a canned
 *    device list (the conf node fetches devices when it is constructed). It
 *    records each request in the shape of the https.request options the
 *    add-in used before, so the suites' assertions did not change, and the
 *    fetch options (redirect, time limit) as given.
 */
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { KITCHEN_LIGHT } from './fixtures/devices.js';

const require = createRequire(import.meta.url);
export const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

export interface Published {
  topic: string;
  /** The JSON payload; a response's handledMs is moved to its own field. */
  message: unknown;
  raw: string;
  /** How long the add-in took to answer, from a response's payload. */
  handledMs?: unknown;
}

/**
 * Moves handledMs out of a response, so expectations on the rest of it do
 * not depend on how long a test took.
 */
function withoutHandledMs(message: unknown): {
  message: unknown;
  handledMs?: unknown;
} {
  if (typeof message !== 'object' || message === null) return { message };
  if (!('handledMs' in message)) return { message };
  const { handledMs, ...rest } = message as Record<string, unknown>;
  return { message: rest, handledMs };
}

export class FakeMqttClient extends EventEmitter {
  connected = false;
  ended = false;
  readonly subscriptions: string[] = [];
  /** The QoS each subscription asked for, in the same order. */
  readonly subscriptionQos: number[] = [];
  /** What the add-in published, availability messages apart. */
  readonly published: Published[] = [];
  /** Availability messages, with their publish options. */
  readonly availability: {
    topic: string;
    payload: string;
    options: unknown;
  }[] = [];
  constructor(readonly options: Record<string, unknown>) {
    super();
  }
  /** Whether the broker grants subscriptions (SUBACK); false refuses them. */
  grantsSubscriptions = true;
  /**
   * The service's retained availability record, sent once the subscription
   * for it is granted, as a broker does; undefined: there is none.
   */
  platformRecord: string | undefined = '{"schema":1,"status":"online"}';
  subscribe(
    topic: string,
    options: { qos: number },
    callback?: (
      error: Error | null,
      granted: { topic: string; qos: number }[],
    ) => void,
  ): this {
    this.subscriptions.push(topic);
    this.subscriptionQos.push(options.qos);
    const qos = this.grantsSubscriptions ? options.qos : 128;
    callback?.(null, [{ topic, qos }]);
    if (
      topic === 'availability/platform' &&
      this.grantsSubscriptions &&
      this.platformRecord !== undefined
    ) {
      this.deliver(topic, this.platformRecord, true);
    }
    return this;
  }
  publish(topic: string, payload: string, options?: unknown): this {
    if (topic.startsWith('availability/')) {
      this.availability.push({ topic, payload, options });
      return this;
    }
    let message: unknown = payload;
    try {
      message = JSON.parse(payload);
    } catch {
      // keep raw string
    }
    const entry = topic.startsWith('response/')
      ? withoutHandledMs(message)
      : { message };
    this.published.push({ topic, ...entry, raw: payload });
    this.emit('_published', topic, entry.message);
    return this;
  }
  /**
   * When true, a graceful end waits for releaseEnd(), as when the broker
   * is slow to acknowledge what the client sent.
   */
  holdsEnd = false;
  private heldEnd: (() => void) | undefined;
  /** Whether the client is gone: ended and called back, or destroyed. */
  isClosed = false;
  /** Ends at once; called as mqtt's end(force, options, callback). */
  end(...args: unknown[]): this {
    this.ended = true;
    this.connected = false;
    const callback = args.find((arg) => typeof arg === 'function') as
      (() => void) | undefined;
    const finish = (): void => {
      this.isClosed = true;
      callback?.();
    };
    if (this.holdsEnd && args[0] !== true) this.heldEnd = finish;
    else finish();
    return this;
  }
  /** Completes a graceful end that holdsEnd kept waiting. */
  releaseEnd(): void {
    const finish = this.heldEnd;
    this.heldEnd = undefined;
    finish?.();
  }
  readonly stream = {
    destroy: (): void => {
      this.isClosed = true;
    },
  };
  /** mqtt's debug log, which the transport wraps. */
  log = (): void => undefined;
  /** The transport creates the client unconnected, then connects it. */
  connect(): this {
    return this;
  }
  /** Simulate a successful broker connection. */
  simulateConnect(): void {
    this.connected = true;
    this.emit('connect');
  }
  /** Simulate an inbound message from the broker. */
  deliver(topic: string, message: unknown, isRetained = false): void {
    const payload =
      typeof message === 'string' ? message : JSON.stringify(message);
    this.emit('message', topic, Buffer.from(payload), { retain: isRetained });
  }
}

export const mqttClients: FakeMqttClient[] = [];

let isInstalled = false;
let brokerPort: number | undefined;

/**
 * Sends the add-in's MQTT connection to a real broker on 127.0.0.1 (for
 * example test/helpers/broker.ts) instead of the fake client; undefined restores
 * the fake. The add-in's own connect options are kept, except the servers.
 */
export function routeMqttTo(port: number | undefined): void {
  brokerPort = port;
}
/** A device-list request, as https.request options. */
export interface HttpsCall {
  options: Record<string, unknown>;
  /** What the add-in passed to fetch besides the URL. */
  init: RequestInit | undefined;
}

const HTTPS_PORT = 443;
export const httpsCalls: HttpsCall[] = [];
let devicesResponse: { status: number; body: unknown } = {
  status: 200,
  body: [KITCHEN_LIGHT],
};
export function setDevicesResponse(status: number, body: unknown): void {
  devicesResponse = { status, body };
}

/** Install the fakes. Idempotent; call before loading dist/alexa.js. */
export function installFakes(): void {
  if (isInstalled) return;
  isInstalled = true;

  const mqttPath = require.resolve('mqtt', { paths: [packageDir] });
  const realMqtt = require(mqttPath) as {
    connect(options: Record<string, unknown>): unknown;
  };
  const fakeMqtt = {
    connect(options: Record<string, unknown>) {
      if (brokerPort !== undefined) {
        // The test broker speaks plain MQTT: only the tests reach it so.
        return realMqtt.connect({
          ...options,
          protocol: 'mqtt',
          host: '127.0.0.1',
          port: brokerPort,
        });
      }
      const client = new FakeMqttClient(options);
      mqttClients.push(client);
      return client;
    },
  };
  // require.cache is keyed by path and typed as NodeModule; this inserts a fake module.
  (require.cache as Record<string, unknown>)[mqttPath] = {
    id: mqttPath,
    filename: mqttPath,
    loaded: true,
    exports: fakeMqtt,
  };

  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const authorization = new Headers(init?.headers).get('authorization');
    httpsCalls.push({
      options: {
        hostname: url.hostname,
        port: url.port === '' ? HTTPS_PORT : Number(url.port),
        path: url.pathname,
        method: init?.method ?? 'GET',
        auth: Buffer.from(
          (authorization ?? '').replace(/^Basic /, ''),
          'base64',
        ).toString(),
      },
      init,
    });
    await new Promise((resolve) => setImmediate(resolve));
    return new Response(JSON.stringify(devicesResponse.body), {
      status: devicesResponse.status,
    });
  };
}

export function lastClient(): FakeMqttClient {
  const client = mqttClients.at(-1);
  if (!client) throw new Error('no MQTT client was created');
  return client;
}

export function resetFakes(): void {
  mqttClients.length = 0;
  httpsCalls.length = 0;
  devicesResponse = {
    status: 200,
    body: [KITCHEN_LIGHT],
  };
}
