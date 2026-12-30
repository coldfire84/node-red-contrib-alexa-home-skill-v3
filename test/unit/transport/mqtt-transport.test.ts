import { EventEmitter } from 'node:events';

import type { IClientOptions, MqttClient } from 'mqtt';
import { describe, expect, it, vi } from 'vitest';

import type { ConnectPlan } from '../../../src/core/model.js';
import { STABLE_CONNECTION_MS } from '../../../src/core/takeover-watch.js';
import {
  RECONNECT_JITTER,
  brokerFor,
  createBackoff,
  createMqttTransport,
  explainedError,
  KEEPALIVE_SECONDS,
  refusalOf,
} from '../../../src/transport/mqtt-transport.js';

/** A fake socket: counts destroys and records setNoDelay. */
const fakeSocket = () => ({
  destroyed: 0,
  noDelay: [] as unknown[],
  destroy(): void {
    this.destroyed += 1;
  },
  setNoDelay(noDelay?: boolean): void {
    this.noDelay.push(noDelay);
  },
});

class FakeClient extends EventEmitter {
  connected = false;
  readonly options: { reconnectPeriod?: number } = {};
  readonly calls: unknown[][] = [];
  stream = fakeSocket();
  log = (): void => undefined;
  connects = 0;
  connect(): this {
    this.connects += 1;
    return this;
  }
  removeOutgoingMessage(messageId: number): this {
    this.calls.push(['removeOutgoingMessage', messageId]);
    return this;
  }
  subscribe(...args: unknown[]): this {
    this.calls.push(['subscribe', ...args]);
    return this;
  }
  publish(...args: unknown[]): this {
    this.calls.push(['publish', ...args]);
    return this;
  }
  end(...args: unknown[]): this {
    this.calls.push(['end', ...args]);
    return this;
  }
}

const plan: ConnectPlan = {
  host: 'mq.example',
  username: 'alice',
  password: 'secret',
  clientId: 'alice-1',
  subscriptions: [],
};

const fakeEvents = () => ({
  onConnect: vi.fn(),
  onOffline: vi.fn(),
  onReconnect: vi.fn(),
  onError: vi.fn(),
  onRefused: vi.fn(),
  onMessage: vi.fn(),
});

/** No jitter unless a test gives its own random source. */
function open(connectPlan: ConnectPlan = plan, random = () => 0) {
  const client = new FakeClient();
  const options: IClientOptions[] = [];
  const events = fakeEvents();
  const transport = createMqttTransport(
    (given) => {
      options.push(given);
      return client as unknown as MqttClient;
    },
    undefined,
    random,
  )(connectPlan, events);
  return { client, options, events, transport };
}

describe('brokerFor', () => {
  it('is TLS on port 8883, with the certificate checked, and nothing else', () => {
    expect(brokerFor('h')).toEqual({
      protocol: 'mqtts',
      host: 'h',
      port: 8883,
      rejectUnauthorized: true,
    });
  });
});

describe('createMqttTransport', () => {
  it('connects with the plan, reconnecting every 5 s, also after a refusal', () => {
    const { options, client } = open();
    expect(options).toEqual([
      {
        username: 'alice',
        password: Buffer.from('secret'),
        clientId: 'alice-1',
        manualConnect: true,
        keepalive: 30,
        reconnectPeriod: 5000,
        reconnectOnConnackError: true,
        resubscribe: false,
        protocol: 'mqtts',
        host: 'mq.example',
        port: 8883,
        rejectUnauthorized: true,
      },
    ]);
    expect(client.getMaxListeners()).toBe(0);
    expect(client.connects).toBe(1);
  });

  it('pings every 30 s, so a connection that died silently is noticed in about 45 s', () => {
    expect(KEEPALIVE_SECONDS).toBe(30);
    const { options } = open();
    expect(options[0]?.keepalive).toBe(30);
  });

  it('sets the Last Will that clears the availability message', () => {
    const offline = { topic: 'availability/alice/c', payload: '' };
    const { options } = open({
      ...plan,
      availability: {
        online: () => ({ topic: 'availability/alice/c', payload: '{}' }),
        listProblem: () => undefined,
        offline,
      },
    });
    expect(options[0]?.will).toEqual({
      topic: 'availability/alice/c',
      payload: '',
      qos: 1,
      retain: true,
    });
  });

  it('sets no Last Will without availability', () => {
    const { options } = open();
    expect(options[0]).not.toHaveProperty('will');
  });

  it('publishes with the QoS and retain flag a message asks for', () => {
    const { client, transport } = open();
    transport.publish({
      topic: 'availability/alice/c',
      payload: 'x',
      retain: true,
      qos: 1,
    });
    transport.publish({
      topic: 'availability/alice/c',
      payload: '',
      retain: true,
    });
    transport.publish({ topic: 'state/alice/1', payload: '{}', qos: 1 });
    expect(client.calls).toEqual([
      ['publish', 'availability/alice/c', 'x', { qos: 1, retain: true }],
      ['publish', 'availability/alice/c', '', { qos: 0, retain: true }],
      ['publish', 'state/alice/1', '{}', { qos: 1, retain: false }],
    ]);
  });

  it('leaves out an unset username and password', () => {
    const { options } = open({
      ...plan,
      username: undefined,
      password: undefined,
    });
    expect(options[0]).not.toHaveProperty('username');
    expect(options[0]).not.toHaveProperty('password');
  });

  it('passes on connection events', () => {
    const { client, events } = open();
    client.emit('offline');
    client.emit('reconnect');
    const error = new Error('x');
    client.emit('error', error);
    expect(events.onOffline).toHaveBeenCalledOnce();
    expect(events.onReconnect).toHaveBeenCalledOnce();
    expect(events.onError).toHaveBeenCalledWith(error);
  });

  it('passes on messages only after connecting, with one listener', () => {
    const { client, events } = open();
    client.emit('message', 'command/alice/1', Buffer.from('{}'), {
      retain: false,
    });
    expect(events.onMessage).not.toHaveBeenCalled();
    client.emit('connect');
    client.emit('connect');
    expect(events.onConnect).toHaveBeenCalledTimes(2);
    expect(client.listenerCount('message')).toBe(1);
    const payload = Buffer.from('{}');
    client.emit('message', 'command/alice/1', payload, { retain: false });
    expect(events.onMessage).toHaveBeenCalledExactlyOnceWith(
      'command/alice/1',
      payload,
      false,
    );
  });

  it('listens before the session subscribes on connect, so a retained message sent at once is not lost', () => {
    const { client, events } = open();
    events.onConnect.mockImplementation(() => {
      expect(client.listenerCount('message')).toBe(1);
    });
    client.emit('connect');
    expect(events.onConnect).toHaveBeenCalledOnce();
  });

  it('says when the broker delivered a retained message', () => {
    const { client, events } = open();
    client.emit('connect');
    const payload = Buffer.from('{}');
    client.emit('message', 'command/alice/1', payload, { retain: true });
    expect(events.onMessage).toHaveBeenCalledExactlyOnceWith(
      'command/alice/1',
      payload,
      true,
    );
  });

  it('subscribes, publishes and ends through the client', () => {
    const { client, transport } = open();
    expect(transport.connected).toBe(false);
    client.connected = true;
    expect(transport.connected).toBe(true);
    transport.subscribe({ filter: 'command/alice/#', qos: 0 });
    transport.subscribe({ filter: 'notification/alice/#', qos: 1 });
    transport.publish({ topic: 'state/alice/1', payload: '{}' });
    transport.end();
    expect(client.calls).toEqual([
      ['subscribe', 'command/alice/#', { qos: 0 }, expect.any(Function)],
      ['subscribe', 'notification/alice/#', { qos: 1 }, expect.any(Function)],
      ['publish', 'state/alice/1', '{}'],
      ['end', false, {}, expect.any(Function)],
    ]);
  });

  it('terminates at once, also while a graceful end is waiting', () => {
    const { client, transport } = open();
    transport.end();
    transport.terminate();
    expect(client.calls).toEqual([
      ['end', false, {}, expect.any(Function)],
      ['end', true],
    ]);
    expect(client.stream.destroyed).toBe(1);
    expect(client.options.reconnectPeriod).toBe(0);
  });

  it('drops an unacknowledged availability message when the connection closes, and nothing else', () => {
    const topic = 'availability/alice/c';
    const { client } = open({
      ...plan,
      availability: {
        online: () => ({ topic, payload: '{}' }),
        listProblem: () => undefined,
        offline: { topic, payload: '' },
      },
    });
    const publish = (messageId: number, onTopic: string, qos = 1) => {
      client.emit('packetsend', {
        cmd: 'publish',
        topic: onTopic,
        qos,
        messageId,
      });
    };
    publish(1, topic);
    publish(2, topic);
    publish(3, 'state/alice/1');
    publish(0, topic, 0);
    client.emit('packetsend', { cmd: 'subscribe', messageId: 4 });
    client.emit('packetreceive', { cmd: 'puback', messageId: 2 });
    client.emit('close');
    expect(client.calls).toEqual([['removeOutgoingMessage', 1]]);
    // Forgotten once dropped.
    client.emit('close');
    expect(client.calls).toHaveLength(1);
  });

  /** A client whose socket is closed or open, ended with a spy. */
  function endWithSocket(isClosed: boolean) {
    const { client, transport } = open();
    const socket = Object.assign(new EventEmitter(), {
      closed: isClosed,
      destroy: (): void => undefined,
      setNoDelay: (): void => undefined,
    });
    client.stream = socket as never;
    const ended = vi.fn();
    transport.end(ended);
    return { client, socket, ended };
  }

  it('calls back only once the socket has closed too, as during a CONNECT handshake', () => {
    const { client, socket, ended } = endWithSocket(false);
    // mqtt has ended, but the socket is still open.
    (client.calls[0]?.[3] as () => void)();
    expect(ended).not.toHaveBeenCalled();
    socket.closed = true;
    socket.emit('close');
    expect(ended).toHaveBeenCalledOnce();
  });

  it('calls back at once when the socket had already closed', () => {
    const { client, ended } = endWithSocket(true);
    (client.calls[0]?.[3] as () => void)();
    expect(ended).toHaveBeenCalledOnce();
  });

  it('calls back once the client has ended', () => {
    const { client, transport } = open();
    const ended = vi.fn();
    transport.end(ended);
    expect(ended).not.toHaveBeenCalled();
    const callback = client.calls[0]?.[3] as () => void;
    callback();
    expect(ended).toHaveBeenCalledOnce();
  });

  it.each([
    ['granted', null, [{ topic: 'command/alice/#', qos: 0 }], true],
    ['granted at QoS 1', null, [{ topic: 'command/alice/#', qos: 1 }], true],
    ['granted at QoS 2', null, [{ topic: 'command/alice/#', qos: 2 }], true],
    ['refused (128)', null, [{ topic: 'command/alice/#', qos: 128 }], false],
    [
      'refused (MQTT 5, 135)',
      null,
      [{ topic: 'command/alice/#', qos: 135 }],
      false,
    ],
    ['failed', new Error('connection closed'), undefined, false],
    ['answered with no grant', null, [], false],
    [
      'granted for another filter',
      null,
      [{ topic: 'command/bob/#', qos: 0 }],
      false,
    ],
    [
      'answered with two grants',
      null,
      [
        { topic: 'command/alice/#', qos: 0 },
        { topic: 'command/alice/#', qos: 0 },
      ],
      false,
    ],
  ])('reports a subscription as %s', (_name, error, grants, isGranted) => {
    const { client, transport } = open();
    const granted = vi.fn();
    transport.subscribe({ filter: 'command/alice/#', qos: 0 }, granted);
    const callback = client.calls[0]?.[3] as (
      error: Error | null,
      grants?: { topic: string; qos: number }[],
    ) => void;
    callback(error, grants);
    expect(granted).toHaveBeenCalledExactlyOnceWith(isGranted);
  });
});

/** The error mqtt emits for a refused CONNACK. */
const refusal = (code: number, reason: string): Error =>
  Object.assign(new Error(`Connection refused: ${reason}`), { code });

describe('refusalOf', () => {
  it.each([
    [4, 'Bad username or password', true],
    [5, 'Not authorized', true],
    [134, 'Bad User Name or Password', true],
    [135, 'Not authorized', true],
    [3, 'Server unavailable', false],
    [136, 'Server unavailable', false],
  ])('code %i is a refusal; credentials: %s', (code, reason, isCredentials) => {
    expect(refusalOf(refusal(code, reason))).toEqual({
      reason: reason.toLowerCase(),
      isCredentials,
    });
  });

  it('is undefined for other errors', () => {
    expect(refusalOf(new Error('connect ECONNREFUSED'))).toBeUndefined();
    expect(
      refusalOf(
        Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
      ),
    ).toBeUndefined();
  });
});

describe('createBackoff', () => {
  it('doubles from the period up to the cap, and starts again after reset', () => {
    const backoff = createBackoff({ periodMs: 5000, maxBackoffMs: 60_000 });
    const waits = Array.from({ length: 6 }, () => backoff.next());
    expect(waits).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
    backoff.reset();
    expect(backoff.next()).toBe(5000);
  });
});

describe('reconnect timing', () => {
  /** mqtt starts a new attempt: the period is then the wait after it. */
  function attempt(client: FakeClient): unknown {
    client.emit('reconnect');
    return client.options.reconnectPeriod;
  }

  it('waits the period after the first attempt', () => {
    const { options } = open();
    expect(options[0]?.reconnectPeriod).toBe(5000);
  });

  it('backs off once per failed attempt, whatever the failure, up to the cap', () => {
    const { client, events } = open();
    const periods: unknown[] = [];
    // Unreachable, refused credentials, server unavailable, no CONNACK.
    client.emit('error', new Error('connect ECONNREFUSED'));
    periods.push(attempt(client));
    client.emit('error', refusal(5, 'Not authorized'));
    periods.push(attempt(client));
    client.emit('error', refusal(3, 'Server unavailable'));
    for (let more = 0; more < 4; more += 1) periods.push(attempt(client));
    expect(periods).toEqual([10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
    expect(events.onRefused).toHaveBeenLastCalledWith('server unavailable');
    expect(events.onReconnect).toHaveBeenCalledTimes(6);
  });

  it('leaves the period alone for errors and refusals: the attempt sets it', () => {
    const { client } = open();
    client.emit('error', new Error('connect ECONNREFUSED'));
    client.emit('error', refusal(5, 'Not authorized'));
    client.emit('offline');
    expect(client.options.reconnectPeriod).toBeUndefined();
  });

  it('starts again from the period once a connection has lasted 90 s', () => {
    vi.useFakeTimers();
    try {
      const { client } = open();
      for (let more = 0; more < 5; more += 1) attempt(client);
      expect(client.options.reconnectPeriod).toBe(60_000);
      client.emit('connect');
      vi.advanceTimersByTime(STABLE_CONNECTION_MS - 1);
      expect(client.options.reconnectPeriod).toBe(60_000);
      vi.advanceTimersByTime(1);
      // Lost now: 5 s, then 10 s if that attempt fails.
      expect(client.options.reconnectPeriod).toBe(5000);
      client.emit('offline');
      expect(attempt(client)).toBe(10_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('backs off when connections keep ending soon after they start (a copy taking over)', () => {
    vi.useFakeTimers();
    try {
      const { client, events } = open();
      const periods: unknown[] = [];
      client.emit('connect');
      for (let takeover = 0; takeover < 6; takeover += 1) {
        vi.advanceTimersByTime(5000);
        client.emit('offline');
        // The wait mqtt now schedules.
        periods.push(client.options.reconnectPeriod ?? 5000);
        attempt(client);
        client.emit('connect');
      }
      expect(periods).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
      expect(events.onOffline).toHaveBeenCalledTimes(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the same stability threshold as the takeover warning, above the longest wait', () => {
    vi.useFakeTimers();
    try {
      const { client } = open();
      attempt(client);
      client.emit('connect');
      vi.advanceTimersByTime(STABLE_CONNECTION_MS - 1);
      client.emit('offline');
      // Still short: the wait keeps growing.
      expect(client.options.reconnectPeriod).toBe(10_000);
      vi.advanceTimersByTime(1);
      expect(client.options.reconnectPeriod).toBe(10_000);
      // Above the longest wait, its random part included.
      expect(STABLE_CONNECTION_MS).toBeGreaterThan(
        60_000 * (1 + RECONNECT_JITTER),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('adds up to a fifth at random to every wait, so two copies drift apart', () => {
    // The largest random part: each wait is a fifth longer.
    const { client, options } = open(plan, () => 1);
    expect(options[0]?.reconnectPeriod).toBe(6000);
    const periods = Array.from({ length: 5 }, () => attempt(client));
    expect(periods).toEqual([12_000, 24_000, 48_000, 72_000, 72_000]);
    // A random part of a quarter of the fifth: 5 % longer, rounded.
    expect(open(plan, () => 0.25).options[0]?.reconnectPeriod).toBe(5250);
  });

  it('gives two copies different waits from their own random draws', () => {
    const waits = [0.1, 0.9].map((draw) =>
      attempt(open(plan, () => draw).client),
    );
    expect(waits).toEqual([10_200, 11_800]);
  });

  it('stops the stability timer when ended or the connection is lost', () => {
    vi.useFakeTimers();
    try {
      const { client, transport } = open();
      client.emit('connect');
      expect(vi.getTimerCount()).toBe(1);
      client.emit('offline');
      expect(vi.getTimerCount()).toBe(0);
      client.emit('connect');
      transport.end();
      expect(vi.getTimerCount()).toBe(0);
      client.emit('connect');
      transport.terminate();
      expect(vi.getTimerCount()).toBe(0);
      expect(client.options.reconnectPeriod).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TCP_NODELAY', () => {
  it('sets no-delay on the first socket at once, and on each new one as CONNECT goes out', () => {
    const { client } = open();
    const first = client.stream;
    // mqtt has already built the first socket and written CONNECT on it.
    expect(first.noDelay).toEqual([true]);
    // A reconnect: mqtt builds a new socket.
    client.stream = fakeSocket();
    client.emit('packetsend', { cmd: 'connect' });
    expect(client.stream.noDelay).toEqual([true]);
    expect(first.noDelay).toEqual([true]);
  });

  it('leaves the socket alone for other packets', () => {
    const { client } = open();
    client.emit('packetsend', { cmd: 'publish', topic: 't', qos: 0 });
    client.emit('packetsend', { cmd: 'pingreq' });
    expect(client.stream.noDelay).toEqual([true]);
  });

  it('copes with a stream that is not a socket', () => {
    const { client } = open();
    client.stream = { destroy: () => undefined } as never;
    expect(() => client.emit('packetsend', { cmd: 'connect' })).not.toThrow();
  });
});

describe('explainedError', () => {
  type Attempt = NonNullable<Parameters<typeof explainedError>[1]>;
  const attempt = (fields: Partial<Attempt> = {}): Attempt => ({
    isOpen: true,
    isTls: true,
    isHandshaken: true,
    firstBytes: undefined,
    isAnswered: false,
    port: 8883,
    ...fields,
  });
  const malformed = Object.assign(
    new Error('Malformed Packet: Invalid header flag bits'),
    { code: 129 },
  );
  const timeout = new Error('connack timeout');

  it('says no connection could be opened when the attempt never got that far', () => {
    expect(
      explainedError(timeout, attempt({ isOpen: false }), 'mq.example', 30_000)
        .message,
    ).toBe(
      'No answer from the MQTT server at mq.example:8883 within 30 s: no connection could be opened (the name lookup or the TCP connect did not finish).',
    );
    expect(
      explainedError(timeout, undefined, 'mq.example', 30_000).message,
    ).toBe(
      'No answer from the MQTT server at mq.example within 30 s: no connection could be opened (the name lookup or the TCP connect did not finish).',
    );
  });

  it('shows the first bytes in hex when they are not text, and keeps the cause', () => {
    const explained = explainedError(
      malformed,
      attempt({
        firstBytes: Buffer.from([0x16, 0x03, 0x01, 0, 0, 0, 0, 0, 9]),
      }),
      'mq.example',
      30_000,
    );
    expect(explained.message).toBe(
      'The server at mq.example:8883 did not answer in MQTT (it sent 0x16 0x03 0x01 0x00 0x00 0x00 0x00 0x00): the MQTT host name or port leads to another kind of server. Check the MQTT Hostname, and any DNS entry or proxy in between.',
    );
    expect(explained.cause).toBe(malformed);
  });

  it('shows at most 60 characters of an HTTP status line', () => {
    const long = `HTTP/1.1 400 ${'x'.repeat(100)}\r\n`;
    expect(
      explainedError(
        malformed,
        attempt({ firstBytes: Buffer.from(long) }),
        'mq.example',
        30_000,
      ).message,
    ).toContain(`("${long.slice(0, 60)}")`);
  });

  it('leaves other errors, and a malformed packet after the CONNACK, as they are', () => {
    const refused = Object.assign(
      new Error('Connection refused: Not authorized'),
      {
        code: 5,
      },
    );
    expect(explainedError(refused, attempt(), 'mq.example', 30_000)).toBe(
      refused,
    );
    expect(
      explainedError(
        malformed,
        attempt({ isAnswered: true, firstBytes: Buffer.from('HTTP/1.1') }),
        'mq.example',
        30_000,
      ),
    ).toBe(malformed);
    expect(explainedError(malformed, attempt(), 'mq.example', 30_000)).toBe(
      malformed,
    );
  });
});
