/**
 * Integration: the MQTT transport (mqtt v5) against a real broker
 * (test/helpers/broker.ts): connect only over TLS, with the certificate
 * and its name checked; connect and subscribe, reconnect after the
 * connection drops, and keep retrying when the broker refuses the
 * connection (backing off when it refuses the credentials).
 *
 * The test broker speaks plain MQTT. The TLS tests put a TLS proxy with a
 * test certificate in front of it; the others reach it over a plain link
 * that only the tests can ask for (TestLink). The reconnect timing is
 * scaled down (50 ms period, 400 ms cap instead of 5 s and 60 s) to keep the
 * tests fast.
 */
import { once } from 'node:events';
import { createServer as createTlsServer } from 'node:tls';
import { createServer, connect as connectSocket, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

import {
  TEST_PASSWORD,
  TEST_USERNAME,
  startTestBroker,
  type RefusalCode,
  type TestBroker,
} from '../helpers/broker.js';
import { connect, type IClientOptions, type MqttClient } from 'mqtt';
import { generate } from 'selfsigned';
import { afterEach, beforeEach, expect, it } from 'vitest';

import type { ConnectPlan } from '../../src/core/model.js';

/**
 * How a test reaches its server. The transport only speaks TLS; 'plain' is
 * a test-only switch to a plain test broker, for tests about what happens
 * after the connection is made.
 */
type TestLink = 'tls' | 'plain';
import type { Transport, TransportEvents } from '../../src/core/ports.js';
import { createMqttTransport } from '../../src/transport/mqtt-transport.js';

const TIMING = { periodMs: 50, maxBackoffMs: 400, stableMs: 600 };
const SETTLE_MS = 600;

let broker: TestBroker;
let transport: Transport | undefined;

beforeEach(async () => {
  broker = await startTestBroker();
});

afterEach(async () => {
  transport?.end();
  transport = undefined;
  await broker.close();
});

/** Listens on 127.0.0.1, with TLS when a key and certificate are given. */
async function listenLocally(
  accept: (socket: Socket) => void,
  tls?: { readonly key: string; readonly cert: string },
) {
  const server = tls ? createTlsServer(tls, accept) : createServer(accept);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, port: (server.address() as AddressInfo).port };
}

/**
 * A TCP proxy in front of the broker that can drop every connection, and
 * hold back what the broker sends (as when its acknowledgements are lost).
 */
async function startProxy(
  target: number,
  /** Accept TLS with this key and certificate, as the 8883 port does. */
  tls?: { readonly key: string; readonly cert: string },
) {
  const sockets = new Set<Socket>();
  let isHolding = false;
  const accept = (inbound: Socket): void => {
    const outbound = connectSocket(target, '127.0.0.1');
    for (const socket of [inbound, outbound]) {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => sockets.delete(socket));
    }
    inbound.pipe(outbound);
    outbound.on('data', (chunk: Buffer) => {
      if (!isHolding) inbound.write(chunk);
    });
  };
  const { server, port } = await listenLocally(accept, tls);
  return {
    port,
    /** Holds back everything the broker sends, until the next drop. */
    hold() {
      isHolding = true;
    },
    drop() {
      isHolding = false;
      for (const socket of sockets) socket.destroy();
    },
    async close() {
      this.drop();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

interface Recorded extends TransportEvents {
  readonly log: string[];
  /** The message of each error, in order. */
  readonly errors: string[];
  /** When each reconnect attempt started (performance.now()). */
  readonly attempts: number[];
  readonly messages: { topic: string; payload: string }[];
  next(event: string): Promise<void>;
}

function recorder(): Recorded {
  const log: string[] = [];
  const errors: string[] = [];
  const attempts: number[] = [];
  const messages: { topic: string; payload: string }[] = [];
  const waiting: { event: string; resolve: () => void }[] = [];
  const record = (event: string): void => {
    log.push(event);
    for (const waiter of waiting.filter((entry) => entry.event === event)) {
      waiting.splice(waiting.indexOf(waiter), 1);
      waiter.resolve();
    }
  };
  return {
    log,
    errors,
    attempts,
    messages,
    next: (event) =>
      new Promise((resolve) => {
        waiting.push({ event, resolve });
      }),
    onConnect: () => {
      record('connect');
    },
    onOffline: () => {
      record('offline');
    },
    onReconnect: () => {
      attempts.push(performance.now());
      record('reconnect');
    },
    onError: (error) => {
      errors.push(error.message);
      record('error');
    },
    onRefused: (reason) => {
      record(`refused: ${reason}`);
    },
    onMessage: (topic, payload) => {
      messages.push({ topic, payload: Buffer.from(payload).toString() });
      record('message');
    },
  };
}

/** Opens the transport against `port`, over the given link. */
function open(
  port: number,
  link: TestLink,
  events: TransportEvents,
  {
    password = TEST_PASSWORD,
    availability,
    extra = {},
    onClient,
  }: {
    readonly password?: string;
    readonly availability?: NonNullable<ConnectPlan['availability']>;
    /** More mqtt options, such as the CA to trust. */
    readonly extra?: IClientOptions;
    /** Given the mqtt client the transport creates. */
    readonly onClient?: (client: MqttClient) => void;
  } = {},
): Transport {
  const opened = createMqttTransport((options) => {
    const client = connect({
      ...options,
      ...extra,
      connectTimeout: 1000,
      ...(link === 'plain' ? { protocol: 'mqtt' as const } : {}),
      port,
    });
    onClient?.(client);
    return client;
  }, TIMING)(
    {
      host: '127.0.0.1',
      username: TEST_USERNAME,
      password,
      clientId: `${TEST_USERNAME}-integration`,
      subscriptions: [],
      ...(availability ? { availability } : {}),
    },
    events,
  );
  transport = opened;
  return opened;
}

const AVAILABILITY_TOPIC = `availability/${TEST_USERNAME}/${TEST_USERNAME}-integration`;
const ONLINE = {
  topic: AVAILABILITY_TOPIC,
  payload: '{"status":"online","schema":1,"type":"node-red","version":"0.5.0"}',
  retain: true,
  qos: 1,
} as const;
const CLEARED = { topic: AVAILABILITY_TOPIC, payload: '' };

/**
 * A broker that allows availability topics, a proxy in front of it, a service
 * that watches availability, and a transport with availability connected through
 * the proxy; all closed after `run`.
 */
async function withAvailability(
  run: (context: {
    readonly proxy: Awaited<ReturnType<typeof startProxy>>;
    readonly service: Awaited<ReturnType<TestBroker['connectService']>>;
    readonly events: Recorded;
    readonly opened: Transport;
  }) => Promise<void>,
): Promise<void> {
  const availabilityBroker = await startTestBroker({
    extraUserTopicRoots: ['availability'],
  });
  const proxy = await startProxy(availabilityBroker.port);
  try {
    const service = await availabilityBroker.connectService();
    await service.subscribe('availability/+/+');
    const events = recorder();
    const connected = events.next('connect');
    const opened = open(proxy.port, 'plain', events, {
      availability: {
        online: () => ONLINE,
        listProblem: () => undefined,
        offline: { ...CLEARED, retain: true, qos: 0 },
      },
    });
    await connected;
    await run({ proxy, service, events, opened });
  } finally {
    transport?.end();
    transport = undefined;
    await proxy.close();
    await availabilityBroker.close();
  }
}

/** A plain transport connected through a proxy, closed after `run`. */
async function throughProxy(
  run: (context: {
    readonly proxy: Awaited<ReturnType<typeof startProxy>>;
    readonly events: Recorded;
    readonly opened: Transport;
  }) => Promise<void>,
): Promise<void> {
  const proxy = await startProxy(broker.port);
  try {
    const events = recorder();
    const connected = events.next('connect');
    const opened = open(proxy.port, 'plain', events);
    await connected;
    await run({ proxy, events, opened });
  } finally {
    await proxy.close();
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

it('connects, subscribes, receives and publishes over plain MQTT', async () => {
  const events = recorder();
  const connected = events.next('connect');
  const opened = open(broker.port, 'plain', events);
  await connected;
  expect(opened.connected).toBe(true);
  opened.subscribe({ filter: 'command/user/#', qos: 0 });
  await broker.subscribed('command/user/#');

  const service = await broker.connectService();
  const received = events.next('message');
  await service.publishRaw('command/user/42', '{"hello":1}');
  await received;
  expect(events.messages).toEqual([
    { topic: 'command/user/42', payload: '{"hello":1}' },
  ]);

  opened.publish({
    topic: 'response/user/42',
    payload: '{"messageId":"m-1","success":true}',
  });
  const response = await service.nextMessage('response/user/42');
  expect(response.message).toEqual({ messageId: 'm-1', success: true });
});

it('has the broker clear the availability message when the connection drops (Last Will)', async () => {
  await withAvailability(async ({ proxy, service, opened }) => {
    opened.publish(ONLINE);
    await expect(service.nextRawMessage('availability/+/+')).resolves.toEqual({
      topic: AVAILABILITY_TOPIC,
      payload: ONLINE.payload,
    });
    // As when Node-RED is killed: the socket closes without a DISCONNECT.
    proxy.drop();
    await expect(service.nextRawMessage('availability/+/+')).resolves.toEqual(
      CLEARED,
    );
  });
});

it('reconnects after the connection drops', async () => {
  await throughProxy(async ({ proxy, events, opened }) => {
    const reconnected = events
      .next('offline')
      .then(() => events.next('connect'));
    proxy.drop();
    await reconnected;
    expect(opened.connected).toBe(true);
    expect(events.log).toEqual(
      expect.arrayContaining(['connect', 'offline', 'reconnect']),
    );
    expect(events.log.at(-1)).toBe('connect');
  });
});

it('never connects to a server that does not speak TLS', async () => {
  const events = recorder();
  const opened = open(broker.port, 'tls', events);
  await sleep(SETTLE_MS);
  expect(opened.connected).toBe(false);
  expect(events.log).not.toContain('connect');
  expect(events.log).toContain('reconnect');
});

it('connects over TLS to a server whose certificate it trusts', async () => {
  const certificate = await testCertificate();
  const proxy = await startProxy(broker.port, certificate);
  try {
    const events = recorder();
    const connected = events.next('connect');
    const opened = open(proxy.port, 'tls', events, {
      extra: { ca: certificate.cert },
    });
    await connected;
    expect(opened.connected).toBe(true);
  } finally {
    await proxy.close();
  }
});

it.each([
  ['a certificate it does not trust', 'untrusted'],
  ['a certificate for another host name', 'other name'],
] as const)('refuses a server with %s', async (_label, problem) => {
  const certificate =
    problem === 'untrusted'
      ? await testCertificate()
      : await testCertificate([{ type: 2, value: 'other.example' }]);
  const proxy = await startProxy(broker.port, certificate);
  try {
    const events = recorder();
    const opened = open(proxy.port, 'tls', events, {
      extra: problem === 'untrusted' ? {} : { ca: certificate.cert },
    });
    await sleep(SETTLE_MS);
    expect(opened.connected).toBe(false);
    expect(events.log).not.toContain('connect');
    expect(events.errors.join('\n')).toMatch(
      problem === 'untrusted'
        ? /self-signed certificate|unable to verify/iu
        : /does not match|altnames/iu,
    );
  } finally {
    await proxy.close();
  }
});

it('reports a TLS read timeout and reconnects, without an uncaught error (#24)', async () => {
  const certificate = await testCertificate();
  const proxy = await startProxy(broker.port, certificate);
  try {
    const events = recorder();
    let client: MqttClient | undefined;
    const connected = events.next('connect');
    const opened = open(proxy.port, 'tls', events, {
      extra: { ca: certificate.cert },
      onClient: (created) => {
        client = created;
      },
    });
    await connected;
    const reconnected = events
      .next('offline')
      .then(() => events.next('connect'));
    // The error from the issue: the TLS socket's read times out.
    const timeout = Object.assign(new Error('read ETIMEDOUT'), {
      code: 'ETIMEDOUT',
      syscall: 'read',
    });
    (client as unknown as { readonly stream: Socket }).stream.destroy(timeout);
    await reconnected;
    expect(events.errors.join('\n')).toMatch(/ETIMEDOUT/u);
    expect(opened.connected).toBe(true);
  } finally {
    await proxy.close();
  }
});

/** The waits between consecutive reconnect attempts, in ms. */
const gaps = (attempts: readonly number[]): number[] =>
  attempts.slice(1).map((time, index) => time - (attempts[index] ?? time));

async function brokerRefusing(
  refuse: (attempt: number) => RefusalCode | undefined,
): Promise<void> {
  await broker.close();
  let attempt = 0;
  broker = await startTestBroker({
    refuse: () => {
      attempt += 1;
      return refuse(attempt);
    },
  });
}

it('keeps retrying after the broker refuses, and connects once it accepts', async () => {
  await brokerRefusing((attempt) => (attempt <= 2 ? 5 : undefined));
  const events = recorder();
  const connected = events.next('connect');
  const opened = open(broker.port, 'plain', events);
  await connected;
  expect(opened.connected).toBe(true);
  expect(events.log).toEqual([
    'refused: not authorized',
    'error',
    'offline',
    'reconnect',
    'refused: not authorized',
    'error',
    'reconnect',
    'connect',
  ]);
});

/** 50, 100, 200, 400, 400 ms between attempts (timer slack allowed). */
function expectBackoff(attempts: readonly number[]): void {
  const waits = gaps(attempts);
  expect(waits.length).toBeGreaterThanOrEqual(3);
  for (const [index, wait] of waits.entries()) {
    const expected = Math.min(
      TIMING.periodMs * 2 ** (index + 1),
      TIMING.maxBackoffMs,
    );
    expect(wait).toBeGreaterThanOrEqual(expected * 0.8);
    expect(wait).toBeLessThan(expected + 150);
  }
}

it('backs off after refused credentials, doubling up to the cap', async () => {
  const events = recorder();
  open(broker.port, 'plain', events, { password: 'wrong-password' });
  await sleep(2000);
  expect(events.log).not.toContain('connect');
  expect(events.log).toContain('refused: not authorized');
  expectBackoff(events.attempts);
}, 5000);

it('backs off while the broker cannot be reached, doubling up to the cap', async () => {
  // A port nothing listens on: the broker's, once closed (a new one
  // takes its place for afterEach).
  const port = broker.port;
  await broker.close();
  broker = await startTestBroker();
  const events = recorder();
  open(port, 'plain', events);
  await sleep(2000);
  expect(events.log).not.toContain('connect');
  expectBackoff(events.attempts);
}, 5000);

it('backs off a transient refusal too', async () => {
  await brokerRefusing(() => 3);
  const events = recorder();
  open(broker.port, 'plain', events);
  await sleep(2000);
  expect(events.log).toContain('refused: server unavailable');
  expectBackoff(events.attempts);
}, 5000);

it('does not send an unacknowledged online message again after reconnecting', async () => {
  await withAvailability(async ({ proxy, service, events, opened }) => {
    // The broker gets the message, but its acknowledgement is lost.
    proxy.hold();
    opened.publish(ONLINE);
    await service.nextRawMessage('availability/+/+');
    const reconnected = events.next('connect');
    proxy.drop();
    // The Last Will clears it.
    await expect(service.nextRawMessage('availability/+/+')).resolves.toEqual(
      CLEARED,
    );
    await reconnected;
    // Without the fix mqtt sends the stored message again here.
    const replay = service.nextRawMessage('availability/+/+');
    const nothing = sleep(SETTLE_MS).then(() => 'nothing');
    await expect(Promise.race([replay, nothing])).resolves.toBe('nothing');
  });
});

/** Subscribes and resolves whether the broker granted it. */
const granted = (opened: Transport, filter: string): Promise<boolean> =>
  new Promise((resolve) => {
    opened.subscribe({ filter, qos: 0 }, resolve);
  });

it('gets a real grant when it subscribes again after reconnecting (one owner of resubscription)', async () => {
  await throughProxy(async ({ proxy, events, opened }) => {
    await expect(granted(opened, 'command/user/#')).resolves.toBe(true);
    const reconnected = events.next('connect');
    proxy.drop();
    await reconnected;
    await expect(granted(opened, 'command/user/#')).resolves.toBe(true);
    await broker.subscribed('command/user/#');
  });
});

it('terminates a client whose graceful end waits for acknowledgements that never come', async () => {
  await withAvailability(async ({ proxy, service, events, opened }) => {
    proxy.hold();
    opened.publish(ONLINE);
    await service.nextRawMessage('availability/+/+');
    let isEnded = false;
    opened.end(() => {
      isEnded = true;
    });
    await sleep(200);
    expect(isEnded).toBe(false);
    // The socket closes without a DISCONNECT, so the broker publishes the Will.
    opened.terminate();
    await expect(service.nextRawMessage('availability/+/+')).resolves.toEqual(
      CLEARED,
    );
    expect(opened.connected).toBe(false);
    // And it does not reconnect.
    await sleep(SETTLE_MS);
    expect(events.log).not.toContain('reconnect');
  });
});

/** A certificate for 127.0.0.1, made for this run. */
async function testCertificate(
  /** The names it is for: 127.0.0.1 unless given. */
  altNames: readonly (
    { type: 7; ip: string } | { type: 2; value: string }
  )[] = [{ type: 7, ip: '127.0.0.1' }],
): Promise<{ key: string; cert: string }> {
  const pems = await generate([{ name: 'commonName', value: 'localhost' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames: [...altNames] }],
  });
  return { key: pems.private, cert: pems.cert };
}

/**
 * Whether TCP_NODELAY is set on a socket. Node.js has no getter: it keeps
 * the setting in an internal symbol, set when the option reaches the
 * socket (or will once it connects).
 */
function hasNoDelay(stream: object): boolean {
  const symbol = Object.getOwnPropertySymbols(stream).find(
    (candidate) => candidate.description === 'kSetNoDelay',
  );
  if (!symbol) throw new Error('Node.js no longer records TCP_NODELAY here');
  return (stream as Record<symbol, unknown>)[symbol] === true;
}

it.each(['plain', 'tls'] as const)(
  'sets TCP_NODELAY on the %s socket, and again after reconnecting',
  async (link) => {
    const certificate = link === 'tls' ? await testCertificate() : undefined;
    const proxy = await startProxy(broker.port, certificate);
    try {
      const events = recorder();
      const connected = events.next('connect');
      let client: MqttClient | undefined;
      open(proxy.port, link, events, {
        extra: certificate ? { ca: certificate.cert } : {},
        onClient: (created) => {
          client = created;
        },
      });
      const stream = (): object & { constructor: { name: string } } => {
        if (!client) throw new Error('no client');
        return client.stream;
      };
      const socketType = link === 'tls' ? 'TLSSocket' : 'Socket';
      await connected;
      const first = stream();
      expect(first.constructor.name).toBe(socketType);
      expect(hasNoDelay(first)).toBe(true);
      const reconnected = events
        .next('offline')
        .then(() => events.next('connect'));
      proxy.drop();
      await reconnected;
      expect(stream()).not.toBe(first);
      expect(stream().constructor.name).toBe(socketType);
      expect(hasNoDelay(stream())).toBe(true);
    } finally {
      await proxy.close();
    }
  },
);

it('backs off when a second copy with the same client ID keeps taking the connection, and the service sees it in availability', async () => {
  // The service learns of a takeover loop from availability alone: no user
  // needs to read Node-RED. Each copy reports online on every connect, as
  // the session does, so the install's availability topic keeps changing.
  const availabilityBroker = await startTestBroker({
    extraUserTopicRoots: ['availability'],
  });
  const service = await availabilityBroker.connectService();
  await service.subscribe('availability/+/+');
  const copy = (): { events: Recorded; opened: Transport } => {
    const events = recorder();
    const opened = createMqttTransport(
      (options) =>
        connect({
          ...options,
          connectTimeout: 1000,
          protocol: 'mqtt',
          port: availabilityBroker.port,
        }),
      TIMING,
    )(
      {
        host: '127.0.0.1',
        username: TEST_USERNAME,
        password: TEST_PASSWORD,
        // The same client ID for both copies, as two copies of one install.
        clientId: `${TEST_USERNAME}-integration`,
        subscriptions: [],
        availability: {
          online: () => ONLINE,
          listProblem: () => undefined,
          offline: { ...CLEARED, retain: true, qos: 0 },
        },
      },
      {
        ...events,
        onConnect: () => {
          events.onConnect();
          opened.publish(ONLINE);
        },
      },
    );
    return { events, opened };
  };
  const copies = [copy(), copy()];
  try {
    await sleep(3000);
    const connects = copies
      .flatMap(({ events }) => events.log)
      .filter((event) => event === 'connect').length;
    // Resetting the wait on every connect would take turns every 50 ms
    // (about 60 connects in 3 s); backing off keeps it to a few.
    expect(connects).toBeGreaterThan(2);
    expect(connects).toBeLessThan(20);
    const seen: string[] = [];
    for (;;) {
      const message = await service
        .nextRawMessage(AVAILABILITY_TOPIC, 50)
        .catch(() => undefined);
      if (!message) break;
      seen.push(message.payload === '' ? 'cleared' : 'online');
    }
    // The takeovers reach the service as repeated availability for the one
    // install (an online message sent just as the other copy takes over can
    // be lost with its connection).
    const onlines = seen.filter((event) => event === 'online').length;
    expect(onlines).toBeGreaterThanOrEqual(3);
    expect(onlines).toBeLessThanOrEqual(connects);
  } finally {
    for (const { opened } of copies) opened.end();
    await availabilityBroker.close();
  }
}, 8000);

/**
 * A server on 127.0.0.1 that is not an MQTT server: `answer` is given each
 * connection (TLS, once the handshake is done, when a certificate is given).
 */
async function startOtherServer(
  answer: (socket: Socket) => void,
  tls?: { readonly key: string; readonly cert: string },
) {
  const sockets = new Set<Socket>();
  const accept = (socket: Socket): void => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    answer(socket);
  };
  const { server, port } = await listenLocally(accept, tls);
  return {
    port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** What a web server or proxy answers to bytes it cannot read as HTTP. */
const HTTP_ANSWER =
  'HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: 19\r\n\r\n404 page not found\n';

it('says when the server answers in HTTP, not MQTT, and tries again', async () => {
  // As a proxy in front of the MQTT server can, when it does not pass the
  // connection on: mqtt alone reports a malformed PUBACK (the letter H).
  const certificate = await testCertificate();
  const other = await startOtherServer((socket) => {
    socket.once('data', () => socket.write(HTTP_ANSWER));
  }, certificate);
  try {
    const events = recorder();
    const retried = events.next('error').then(() => events.next('reconnect'));
    open(other.port, 'tls', events, { extra: { ca: certificate.cert } });
    await retried;
    expect(events.errors[0]).toBe(
      `The server at 127.0.0.1:${String(other.port)} answered in HTTP, not MQTT ("HTTP/1.1 404 Not Found"): the MQTT host name leads to a web server or proxy, not to the MQTT server. Check the MQTT Hostname, and any DNS entry or proxy in between.`,
    );
    expect(events.log).not.toContain('connect');
  } finally {
    await other.close();
  }
});

it('says when the server answers with something that is not MQTT', async () => {
  const other = await startOtherServer((socket) => {
    socket.once('data', () => socket.write(Buffer.from([0x53, 0x53, 0x48])));
  });
  try {
    const events = recorder();
    const failed = events.next('error');
    open(other.port, 'plain', events);
    await failed;
    expect(events.errors[0]).toBe(
      `The server at 127.0.0.1:${String(other.port)} did not answer in MQTT (it sent "SSH"): the MQTT host name or port leads to another kind of server. Check the MQTT Hostname, and any DNS entry or proxy in between.`,
    );
  } finally {
    await other.close();
  }
});

it('says the TLS handshake did not finish when the server never answers it', async () => {
  // A TCP server that accepts and then says nothing, TLS or MQTT.
  const other = await startOtherServer(() => undefined);
  try {
    const events = recorder();
    const failed = events.next('error');
    open(other.port, 'tls', events);
    await failed;
    expect(events.errors[0]).toBe(
      `No answer from the MQTT server at 127.0.0.1:${String(other.port)} within 1 s: the connection opened, but the TLS handshake did not finish.`,
    );
  } finally {
    await other.close();
  }
});

it('says no CONNACK came when the server accepts and then never answers', async () => {
  const certificate = await testCertificate();
  const other = await startOtherServer(() => undefined, certificate);
  try {
    const events = recorder();
    const failed = events.next('error');
    open(other.port, 'tls', events, { extra: { ca: certificate.cert } });
    await failed;
    expect(events.errors[0]).toBe(
      `No answer from the MQTT server at 127.0.0.1:${String(other.port)} within 1 s: the connection is open, but the server sent no answer to the connect request (CONNACK).`,
    );
  } finally {
    await other.close();
  }
});

it('reports a refused connection at once, not as a timeout', async () => {
  await brokerRefusing(() => 5);
  const events = recorder();
  const started = performance.now();
  const failed = events.next('error');
  open(broker.port, 'plain', events);
  await failed;
  expect(performance.now() - started).toBeLessThan(500);
  expect(events.log.slice(0, 2)).toEqual(['refused: not authorized', 'error']);
  expect(events.errors[0]).toBe('Connection refused: Not authorized');
});

it('gets a retained notification at QoS 1 when it subscribes at QoS 1', async () => {
  const notifyBroker = await startTestBroker({
    extraUserTopicRoots: ['notification'],
  });
  const filter = `notification/${TEST_USERNAME}/#`;
  const topic = `notification/${TEST_USERNAME}/system/devices`;
  try {
    const service = await notifyBroker.connectService();
    await service.publishRaw(topic, '{"revision":7}', { qos: 1, retain: true });
    const events = recorder();
    const connected = events.next('connect');
    const packets: { topic: string; qos: number; retain: boolean }[] = [];
    const opened = open(notifyBroker.port, 'plain', events, {
      onClient: (client) => {
        client.on('packetreceive', (packet) => {
          if (packet.cmd !== 'publish') return;
          packets.push({
            topic: packet.topic,
            qos: packet.qos,
            retain: packet.retain,
          });
        });
      },
    });
    await connected;
    const isGranted = new Promise<boolean>((resolve) => {
      opened.subscribe({ filter, qos: 1 }, resolve);
    });
    const received = events.next('message');
    await expect(isGranted).resolves.toBe(true);
    await received;
    expect(packets).toEqual([{ topic, qos: 1, retain: true }]);
  } finally {
    transport?.end();
    transport = undefined;
    await notifyBroker.close();
  }
});
