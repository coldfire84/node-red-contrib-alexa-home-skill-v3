import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import type {
  AccountConfig,
  ConnectionStatus,
  ConnectPlan,
  Outbound,
} from '../../../src/core/model.js';
import type {
  Clock,
  DeviceDirectory,
  Transport,
  TransportEvents,
} from '../../../src/core/ports.js';
import {
  createDeviceStates,
  type DeviceStates,
} from '../../../src/core/state/device-state.js';
import { leaseStates } from '../../../src/core/state/state-lease.js';
import {
  RECOVERY_JITTER_MS,
  SEND_NOW_COOLDOWN_MS,
  SNAPSHOT_GAP_MS,
} from '../../../src/core/state/snapshot-sender.js';
import {
  AVAILABILITY_SETTLE_MS,
  SHUTDOWN_WAIT_MS,
  SUBSCRIBE_RETRY_MAX_MS,
  SUBSCRIBE_RETRY_MS,
  UNLISTED_WARNING_INTERVAL_MS,
  UNLISTED_WARNINGS_PER_HOUR,
  createAccountSession,
  type SessionMember,
} from '../../../src/core/session.js';
import { createSessionStats } from '../../../src/core/session/stats.js';
import { mqttAdapter } from '../../../src/protocol/adapter.js';

const account: AccountConfig = {
  username: 'alice',
  password: 'secret',
  host: 'mq.example',
  installId: '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
  addInVersion: '0.5.0',
};

const AVAILABILITY_TOPIC =
  'availability/alice/0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908';

const PLATFORM = 'availability/platform';
const ONLINE =
  '{"schema":1,"status":"online","since":"2026-12-30T12:00:00.000Z"}';
const OFFLINE = '{"schema":1,"status":"offline"}';

interface FakeTransport extends Transport {
  /** Everything published, availability included, as "topic payload". */
  readonly order: string[];
  connected: boolean;
  readonly plan: ConnectPlan;
  readonly events: TransportEvents;
  readonly subscribed: string[];
  /** The QoS each subscription asked for, in the same order. */
  readonly subscribedQos: number[];
  /** What it published, availability messages apart. */
  readonly published: { topic: string; payload: string }[];
  readonly availability: Outbound[];
  ends: number;
  terminated: number;
}

function setup(
  accountConfig: AccountConfig = account,
  /** How the fake broker answers subscriptions; 'later' keeps the answers. */
  grants: 'granted' | 'refused' | 'later' = 'granted',
  /** 'later' keeps the transport's end callbacks. */
  endMode: 'now' | 'later' = 'now',
  {
    devices,
    platformRecord = ONLINE,
    states,
    changed,
  }: {
    /** Told what the Devices sidebar shows changed. */
    readonly changed?: (what: 'status' | 'list') => void;
    /** The account's device list, when the test needs one. */
    readonly devices?: DeviceDirectory;
    /** A known state that outlives the session, as across a deploy. */
    readonly states?: DeviceStates;
    /**
     * The service's retained availability record, delivered once the
     * broker grants the subscription for it; null: there is none.
     */
    readonly platformRecord?: string | null;
  } = {},
) {
  let ids = 0;
  /** The record the fake broker keeps on the service's topic. */
  const retained = { record: platformRecord };
  /** What the random source returns: 0, no wait before a drain, by default. */
  const random = { value: 0 };
  const pendingGrants: ((isGranted: boolean) => void)[] = [];
  const pendingEnds: (() => void)[] = [];
  const transports: FakeTransport[] = [];
  const timers: (() => void)[] = [];
  const delays: number[] = [];
  let now = 0;
  const clock: Clock = {
    now: () => now,
    after: (delayMs, run) => {
      delays.push(delayMs);
      timers.push(run);
      return () => {
        timers.splice(timers.indexOf(run), 1);
      };
    },
  };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const session = createAccountSession({
    account: accountConfig,
    adapter: mqttAdapter,
    log,
    clock,
    version: '9.9.9',
    newId: () => {
      ids += 1;
      return `id-${String(ids)}`;
    },
    random: () => random.value,
    ...(devices === undefined ? {} : { devices }),
    ...(states === undefined ? {} : { states }),
    ...(changed === undefined ? {} : { changed }),
    connectTransport: (plan, events) => {
      const transport: FakeTransport = {
        connected: false,
        plan,
        events,
        subscribed: [],
        subscribedQos: [],
        published: [],
        availability: [],
        order: [],
        ends: 0,
        terminated: 0,
        subscribe({ filter, qos }, granted) {
          this.subscribed.push(filter);
          this.subscribedQos.push(qos);
          // The broker answers, then sends the retained record.
          const answer = (isGranted: boolean): void => {
            granted?.(isGranted);
            if (isGranted && filter === PLATFORM && retained.record !== null) {
              this.events.onMessage(PLATFORM, bytes(retained.record), true);
            }
          };
          if (grants === 'later') {
            pendingGrants.push(answer);
          } else {
            answer(grants === 'granted');
          }
        },
        publish(message) {
          this.order.push(`${message.topic} ${message.payload}`);
          if (message.topic.startsWith('availability/')) {
            this.availability.push(message);
          } else {
            this.published.push({ ...message });
          }
        },
        end(ended) {
          this.ends += 1;
          this.connected = false;
          if (endMode === 'later') {
            if (ended) pendingEnds.push(ended);
          } else {
            ended?.();
          }
        },
        terminate() {
          this.terminated += 1;
        },
      };
      transports.push(transport);
      return transport;
    },
  });
  const connect = (): FakeTransport => {
    const transport = transports.at(-1);
    if (!transport) throw new Error('not started');
    transport.connected = true;
    transport.events.onConnect();
    // Waits from before, and those the connect itself set and stopped
    // (confirming the service's availability), are not what tests look at.
    delays.length = 0;
    return transport;
  };
  return {
    session,
    transports,
    log,
    connect,
    timers,
    delays,
    pendingGrants,
    pendingEnds,
    random,
    retained,
    setNow: (time: number): void => {
      now = time;
    },
  };
}

function member(
  id: string,
  device: unknown = '42',
  isCommandNode = true,
): SessionMember & {
  readonly statuses: ConnectionStatus[];
  readonly commands: unknown[];
} {
  const statuses: ConnectionStatus[] = [];
  const commands: unknown[] = [];
  return {
    id,
    device,
    statuses,
    commands,
    status: (status) => statuses.push(status),
    ...(isCommandNode ? { command: (message) => commands.push(message) } : {}),
  };
}

const bytes = (value: unknown): Uint8Array =>
  new TextEncoder().encode(
    typeof value === 'string' ? value : JSON.stringify(value),
  );

const directive = (endpointId: string) => ({
  directive: {
    header: { name: 'TurnOn', messageId: 'm-1' },
    endpoint: { endpointId },
    payload: {},
  },
});

const CONNECTED = { text: 'connected', shape: 'dot', fill: 'green' };

/** Registers devices 1, 2 and 3 with their power known, then connects. */
function connectThree(context: ReturnType<typeof setup>): FakeTransport {
  for (const device of ['1', '2', '3']) {
    context.session.register(member(`n${device}`, device));
    context.session.recordState(device, { power: 'ON' }, 1);
  }
  return context.connect();
}

/** A recovered state message, as the transport saw it. */
const stateLine = (endpointId: string, id: number, value: unknown) =>
  `state/alice/${endpointId} ${JSON.stringify({
    messageId: `id-${String(id)}`,
    installId: account.installId,
    payload: { state: value },
  })}`;

describe('AccountSession', () => {
  it('connects when the first node registers, with the MQTT plan', () => {
    const { session, transports, log } = setup();
    expect(transports).toHaveLength(0);
    session.register(member('a'));
    session.register(member('b'));
    expect(transports).toHaveLength(1);
    expect(transports[0]?.plan).toEqual({
      host: 'mq.example',
      username: 'alice',
      password: 'secret',
      clientId: 'alice-nrash-0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
      subscriptions: [
        { filter: 'command/alice/#', qos: 0 },
        { filter: 'notification/alice/#', qos: 1 },
      ],
      platform: { filter: 'availability/platform', qos: 1 },
      availability: {
        online: expect.any(Function) as unknown,
        listProblem: expect.any(Function) as unknown,
        offline: mqttAdapter.connectPlan(account).availability?.offline,
      },
    });
    expect(log.info.mock.calls).toEqual([
      ['Node-RED contrib version: v9.9.9'],
      [
        'Connecting to Alexa/ Google Home Skill MQTT server: mq.example, account username: alice',
      ],
    ]);
  });

  it('subscribes and shows "connected" on every node when connected', () => {
    const { session, connect, log } = setup();
    const first = member('a');
    const second = member('b', '43', false);
    session.register(first);
    session.register(second);
    const transport = connect();
    expect(transport.subscribed).toEqual([
      'command/alice/#',
      'notification/alice/#',
      'availability/platform',
    ]);
    expect(transport.subscribedQos).toEqual([0, 1, 1]);
    expect(first.statuses).toEqual([CONNECTED]);
    expect(second.statuses).toEqual([CONNECTED]);
    expect(log.info).toHaveBeenLastCalledWith(
      'Successfully connected to Alexa/ Google Home Skill MQTT server: mq.example, account username: alice',
    );
  });

  it('shows the connection status to a node that registers later', () => {
    const { session, connect } = setup();
    session.register(member('a'));
    const early = member('early');
    session.register(early);
    expect(early.statuses).toEqual([]);
    connect();
    const late = member('late');
    session.register(late);
    expect(late.statuses).toEqual([CONNECTED]);
  });

  it('reports offline, reconnecting and errors', () => {
    const { session, connect, log } = setup();
    const first = member('a');
    session.register(first);
    const transport = connect();
    transport.events.onOffline();
    transport.events.onReconnect();
    const error = new Error('refused');
    transport.events.onError(error);
    expect(first.statuses.slice(1)).toEqual([
      { text: 'disconnected', shape: 'dot', fill: 'red' },
      { text: 'reconnecting', shape: 'ring', fill: 'red' },
      { text: 'disconnected', shape: 'dot', fill: 'red' },
    ]);
    expect(log.info).toHaveBeenLastCalledWith(
      'Re-connecting to Alexa/ Google Home Skill MQTT server: mq.example, account username: alice',
    );
    expect(log.error).toHaveBeenCalledWith(error);
  });

  it('routes a command to the command nodes for its device only', () => {
    const { session, connect } = setup();
    const first = member('a', '42');
    const second = member('b', '42');
    const other = member('c', '43');
    const state = member('s', '42', false);
    for (const node of [first, second, other, state]) session.register(node);
    connect().events.onMessage('command/alice/42', bytes(directive('42')));
    const reading = mqttAdapter.readCommand(directive('42'));
    expect(first.commands).toEqual([reading]);
    expect(second.commands).toEqual([reading]);
    expect(other.commands).toEqual([]);
  });

  it('does not act on a retained command, and answers nothing', () => {
    const { session, connect, log } = setup();
    const node = member('a', '42');
    session.register(node);
    const transport = connect();
    transport.events.onMessage(
      'command/alice/42',
      bytes(directive('42')),
      true,
    );
    expect(node.commands).toEqual([]);
    expect(transport.published).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('retained MQTT message on command topic'),
    );
    // The same command published now is acted on.
    transport.events.onMessage(
      'command/alice/42',
      bytes(directive('42')),
      false,
    );
    expect(node.commands).toHaveLength(1);
  });

  it('waits for a retired client to close before opening the next', () => {
    const { session, transports, connect, pendingEnds } = setup(
      account,
      'granted',
      'later',
    );
    session.register(member('a'));
    connect();
    session.deregister('a');
    const next = member('b', '43');
    session.register(next);
    expect(transports).toHaveLength(1);
    pendingEnds.shift()?.();
    expect(transports).toHaveLength(2);
  });

  it('closes a retired client at the deadline, then opens the next', () => {
    const { session, transports, connect, timers, delays } = setup(
      account,
      'granted',
      'later',
    );
    session.register(member('a'));
    const old = connect();
    session.deregister('a');
    session.register(member('b'));
    expect(transports).toHaveLength(1);
    const deadline = timers[delays.lastIndexOf(SHUTDOWN_WAIT_MS)];
    expect(deadline).toBeDefined();
    deadline?.();
    expect(old.terminated).toBe(1);
    expect(transports).toHaveLength(2);
  });

  it('closes the account only once a client it retired earlier has closed', () => {
    const { session, connect, pendingEnds } = setup(
      account,
      'granted',
      'later',
    );
    session.register(member('a'));
    connect();
    session.deregister('a');
    const closed = vi.fn();
    session.close(closed);
    expect(closed).not.toHaveBeenCalled();
    pendingEnds.shift()?.();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('opens nothing for a start that was ended while it waited', () => {
    const { session, transports, connect, pendingEnds } = setup(
      account,
      'granted',
      'later',
    );
    session.register(member('a'));
    connect();
    session.deregister('a');
    session.register(member('b'));
    session.deregister('b');
    pendingEnds.shift()?.();
    expect(transports).toHaveLength(1);
  });

  it('ignores what a retired client reports', () => {
    const { session, transports, connect, pendingEnds } = setup(
      account,
      'granted',
      'later',
    );
    session.register(member('a'));
    const old = connect();
    session.deregister('a');
    const next = member('b', '42');
    session.register(next);
    old.events.onMessage('command/alice/42', bytes(directive('42')), false);
    old.connected = true;
    old.events.onConnect();
    old.events.onOffline();
    expect(next.commands).toEqual([]);
    expect(next.statuses).toEqual([]);
    expect(old.subscribed).toEqual([
      'command/alice/#',
      'notification/alice/#',
      'availability/platform',
    ]);
    pendingEnds.shift()?.();
    expect(transports).toHaveLength(2);
  });

  it('stops routing to a node once it deregisters', () => {
    const { session, connect } = setup();
    const first = member('a');
    session.register(first);
    session.register(member('b'));
    const transport = connect();
    session.deregister('a');
    transport.events.onMessage('command/alice/42', bytes(directive('42')));
    expect(first.commands).toEqual([]);
  });

  it('keeps one connection when its only node registers again', () => {
    const { session, transports } = setup();
    const first = member('a');
    session.register(first);
    session.register(first);
    expect(transports).toHaveLength(1);
    session.deregister('a');
    expect(transports[0]?.ends).toBe(1);
  });

  it('routes a node that registers again for another device only there', () => {
    const { session, connect } = setup();
    session.register(member('keep'));
    const moved = member('a', '42');
    session.register(moved);
    session.register({ ...moved, device: '43' });
    const transport = connect();
    transport.events.onMessage('command/alice/42', bytes(directive('42')));
    expect(moved.commands).toEqual([]);
    transport.events.onMessage('command/alice/43', bytes(directive('43')));
    expect(moved.commands).toHaveLength(1);
  });

  it('routes a re-registered node once', () => {
    const { session, connect } = setup();
    const first = member('a');
    session.register(first);
    session.register(first);
    connect().events.onMessage('command/alice/42', bytes(directive('42')));
    expect(first.commands).toHaveLength(1);
  });

  it('logs notices and invalid messages', () => {
    const { session, connect, log } = setup();
    session.register(member('a'));
    const transport = connect();
    transport.events.onMessage(
      'notification/alice/user/42',
      bytes({ schema: 1, severity: 'warn', message: 'slow down' }),
    );
    transport.events.onMessage(
      'notification/alice/user/account',
      bytes({ schema: 1, severity: 'error', message: 'bad state' }),
    );
    transport.events.onMessage('command/alice/42', bytes('nope'));
    expect(log.warn).toHaveBeenNthCalledWith(1, 'slow down');
    expect(log.error).toHaveBeenCalledWith('bad state');
    expect(log.warn).toHaveBeenLastCalledWith(
      expect.stringMatching(
        /^Ignoring malformed MQTT message on topic command\/alice\/42: /,
      ),
    );
  });

  it.each(['42/43', '#', '+', ''])(
    'sends nothing for a device ID %j that is not one topic level',
    (endpointId) => {
      const { session, connect, log } = setup();
      session.register(member('a'));
      const transport = connect();
      transport.published.length = 0;
      session.acknowledge({ messageId: 'm-1', endpointId, success: true });
      session.publishState(
        { messageId: 's-1', endpointId, state: { power: 'ON' } },
        'x',
      );
      expect(transport.published).toEqual([]);
      expect(log.error).toHaveBeenCalledTimes(2);
      expect(log.error).toHaveBeenCalledWith(expect.any(TypeError));
    },
  );

  it('leaves a debug line for what it cannot send while disconnected', () => {
    const { session, connect, log } = setup();
    session.register(member('a'));
    const transport = connect();
    transport.connected = false;
    session.acknowledge({ messageId: 'm-1', endpointId: '42', success: true });
    expect(transport.published).toEqual([]);
    expect(log.debug).toHaveBeenLastCalledWith(
      'Not connected: the response on response/alice/42 was not sent',
    );
  });

  it('answers a command no node supports as failed, once', () => {
    const { session, connect, log } = setup();
    const first = member('a', '42');
    const second = member('b', '42');
    session.register(first);
    session.register(second);
    const transport = connect();
    const unsupported = {
      directive: {
        header: { name: 'ReportState', messageId: 'm-9' },
        endpoint: { endpointId: '42' },
        payload: {},
      },
    };
    transport.events.onMessage('command/alice/42', bytes(unsupported));
    const reading = mqttAdapter.readCommand(unsupported);
    expect(first.commands).toEqual([reading]);
    expect(second.commands).toEqual([reading]);
    expect(transport.published).toEqual([
      {
        topic: 'response/alice/42',
        payload: JSON.stringify({
          messageId: 'm-9',
          success: false,
          reason: 'unsupported',
          installId: account.installId,
          handledMs: 0,
        }),
      },
    ]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('does not answer an unsupported command without a message ID', () => {
    const { session, connect } = setup();
    session.register(member('a', '42'));
    const transport = connect();
    transport.events.onMessage(
      'command/alice/42',
      bytes({
        directive: {
          header: { name: 'ReportState' },
          endpoint: { endpointId: '42' },
        },
      }),
    );
    expect(transport.published).toEqual([]);
  });

  it('leaves a command for a device without a command node unanswered', () => {
    const { session, connect, log } = setup();
    session.register(member('a', '42'));
    session.register(member('s', '43', false));
    const transport = connect();
    transport.events.onMessage('command/alice/43', bytes(directive('43')));
    expect(transport.published).toEqual([]);
    expect(log.debug).toHaveBeenLastCalledWith(
      'No command node for device 43: command not handled here',
    );
  });

  it.each([[''], ['  '], [undefined], [42]])(
    'does not connect without an MQTT host (%j)',
    (host) => {
      const { session, transports, log } = setup({ ...account, host });
      const first = member('a');
      session.register(first);
      session.register(first);
      const later = member('b');
      session.register(later);
      const noHost = { text: 'MQTT host not set', shape: 'ring', fill: 'red' };
      expect(transports).toEqual([]);
      // Registering again shows the status again.
      expect(first.statuses).toEqual([noHost, noHost]);
      expect(later.statuses).toEqual([noHost]);
      expect(log.warn).toHaveBeenCalledExactlyOnceWith(
        "MQTT Hostname is empty for account alice: open the account configuration and enter the MQTT server's host name.",
      );
      session.close();
      session.deregister('a');
    },
  );

  it('logs an outage once, not every retry', () => {
    const { session, connect, log } = setup();
    session.register(member('a'));
    const transport = connect();
    transport.events.onOffline();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      transport.events.onReconnect();
      transport.events.onError(new Error('connect ECONNREFUSED'));
    }
    transport.events.onError(new Error('getaddrinfo ENOTFOUND'));
    expect(
      log.error.mock.calls.map(([error]) => (error as Error).message),
    ).toEqual(['connect ECONNREFUSED', 'getaddrinfo ENOTFOUND']);
    const reconnecting =
      'Re-connecting to Alexa/ Google Home Skill MQTT server: mq.example, account username: alice';
    expect(log.info).toHaveBeenLastCalledWith(reconnecting);
    expect(log.debug.mock.calls).toEqual(
      [
        ['Connection error again: connect ECONNREFUSED'],
        [`${reconnecting} (attempt 2)`],
        ['Connection error again: connect ECONNREFUSED'],
        [`${reconnecting} (attempt 3)`],
        ['Connection error again: connect ECONNREFUSED'],
      ].slice(1),
    );
    transport.connected = true;
    transport.events.onConnect();
    expect(log.info).toHaveBeenLastCalledWith(
      'Successfully connected to Alexa/ Google Home Skill MQTT server: mq.example, account username: alice after 3 attempt(s)',
    );
    transport.events.onError(new Error('connect ECONNREFUSED'));
    expect(log.error).toHaveBeenCalledTimes(3);
  });

  it('publishes acknowledgements and state only while connected', () => {
    const { session, connect, log } = setup();
    session.register(member('a'));
    session.acknowledge({ messageId: 'm-0', endpointId: '42', success: true });
    const transport = connect();
    session.acknowledge({ messageId: 'm-1', endpointId: '42', success: false });
    session.publishState(
      { messageId: 's-1', endpointId: '42', state: { power: 'ON' } },
      'Lamp',
    );
    expect(transport.published.map(({ topic }) => topic)).toEqual([
      'response/alice/42',
      'state/alice/42',
    ]);
    expect(JSON.parse(transport.published[0]?.payload ?? '')).toEqual({
      messageId: 'm-1',
      success: false,
      installId: account.installId,
    });
    expect(JSON.parse(transport.published[1]?.payload ?? '')).toMatchObject({
      messageId: 's-1',
      installId: account.installId,
    });
    session.acknowledge({ messageId: 'm-2', endpointId: '42', success: true });
    expect(JSON.parse(transport.published[2]?.payload ?? '')).toEqual({
      messageId: 'm-2',
      success: true,
      installId: account.installId,
    });
    expect(log.debug).toHaveBeenLastCalledWith(
      expect.stringMatching(
        /^Lamp : sending state update, topic:state\/alice\/42 message:\{"messageId":"s-1"/,
      ),
    );
  });

  it('reports availability after subscribing, on every connect', () => {
    const { session, connect, transports } = setup();
    session.register(member('a'));
    const transport = connect();
    expect(transport.subscribed).toHaveLength(3);
    expect(transport.availability).toEqual([
      {
        topic: AVAILABILITY_TOPIC,
        payload:
          '{"status":"online","schema":1,"type":"node-red","version":"0.5.0","devices":["42"]}',
        retain: true,
        qos: 1,
      },
    ]);
    expect(transports[0]?.plan.availability?.offline).toEqual({
      topic: AVAILABILITY_TOPIC,
      payload: '',
      retain: true,
      qos: 0,
    });
    transport.events.onOffline();
    transport.events.onReconnect();
    transport.events.onConnect();
    // The broker may have lost it: every connect sends it, changed or not.
    expect(transport.availability.map(({ payload }) => payload)).toEqual([
      '{"status":"online","schema":1,"type":"node-red","version":"0.5.0","devices":["42"]}',
      '{"status":"online","schema":1,"type":"node-red","version":"0.5.0","devices":["42"]}',
    ]);
  });

  it('clears availability before ending a connected session', () => {
    const { session, connect } = setup();
    session.register(member('a'));
    const transport = connect();
    const ends: number[] = [];
    const end = transport.end.bind(transport);
    transport.end = () => {
      ends.push(transport.availability.length);
      end();
    };
    session.close();
    expect(transport.availability.at(-1)).toEqual({
      topic: AVAILABILITY_TOPIC,
      payload: '',
      retain: true,
      qos: 0,
    });
    // The clear went out before the end.
    expect(ends).toEqual([2]);
  });

  it('leaves clearing to the Last Will when not connected', () => {
    const { session, connect } = setup();
    session.register(member('a'));
    const transport = connect();
    transport.connected = false;
    session.close();
    expect(transport.availability).toHaveLength(1);
    expect(transport.ends).toBe(1);
  });

  it.each([
    ['no username', { username: undefined }, 'username'],
    ['an empty username', { username: '' }, 'username'],
    ['no password', { password: undefined }, 'password'],
    ['an empty password', { password: '' }, 'password'],
    ['neither', { username: undefined, password: undefined }, 'username'],
  ])(
    'does not connect with %s: warns once and shows why on every node',
    (_case, missing, name) => {
      const { session, transports, log, timers } = setup({
        ...account,
        ...missing,
      });
      const first = member('a');
      session.register(first);
      const later = member('b', '7');
      session.register(later);
      const notSet = {
        text: 'username or password not set',
        shape: 'ring',
        fill: 'red',
      };
      expect(transports).toEqual([]);
      expect(first.statuses).toEqual([notSet]);
      expect(later.statuses).toEqual([notSet]);
      expect(log.warn).toHaveBeenCalledExactlyOnceWith(
        `The ${name} is not set for this account, so it will not connect: open the account configuration and enter the username and password of your account.`,
      );
      expect(log.error).not.toHaveBeenCalled();
      expect(log.info.mock.calls).toEqual([
        ['Node-RED contrib version: v9.9.9'],
      ]);
      // Nothing to publish to, nothing scheduled.
      expect(timers).toEqual([]);
      session.publishState(
        { messageId: 's', endpointId: '42', state: {} },
        'x',
      );
      session.close();
      session.deregister('a');
    },
  );

  it('says the host is missing first when both the host and credentials are', () => {
    const { session, log } = setup({
      ...account,
      host: '',
      username: undefined,
    });
    const node = member('a');
    session.register(node);
    expect(node.statuses).toEqual([
      { text: 'MQTT host not set', shape: 'ring', fill: 'red' },
    ]);
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it('ends the connection once, when the last node deregisters', () => {
    const { session, transports, connect } = setup();
    session.register(member('a'));
    session.register(member('b'));
    const transport = connect();
    session.deregister('a');
    expect(transport.ends).toBe(0);
    session.deregister('b');
    session.deregister('b');
    session.deregister('unknown');
    expect(transport.ends).toBe(1);
    expect(transports).toHaveLength(1);
  });

  it('opens a new connection, without the old status, when a node registers again', () => {
    const { session, transports, connect } = setup();
    session.register(member('a'));
    connect();
    session.deregister('a');
    const second = member('b');
    session.register(second);
    expect(transports).toHaveLength(2);
    const later = member('c');
    session.register(later);
    expect(later.statuses).toEqual([]);
  });

  it.each([
    ['connecting', () => undefined],
    [
      'connected',
      (transport: FakeTransport) => {
        transport.connected = true;
        transport.events.onConnect();
      },
    ],
    [
      'reconnecting',
      (transport: FakeTransport) => {
        transport.events.onConnect();
        transport.events.onOffline();
        transport.events.onReconnect();
      },
    ],
  ])('close() leaves no client running when %s', (_state, reach) => {
    const { session, transports } = setup();
    session.register(member('a'));
    const [transport] = transports;
    if (!transport) throw new Error('not started');
    reach(transport);
    session.close();
    expect(transport.ends).toBe(1);
    session.close();
    session.deregister('a');
    expect(transport.ends).toBe(1);
  });

  it('shows a refusal until the connection is accepted', () => {
    const { session, transports } = setup();
    const node = member('a');
    session.register(node);
    const [transport] = transports;
    if (!transport) throw new Error('not started');
    transport.events.onRefused('not authorized');
    transport.events.onError(new Error('Connection refused: Not authorized'));
    transport.events.onOffline();
    transport.events.onReconnect();
    const refusedStatus = {
      text: 'refused: not authorized',
      shape: 'ring',
      fill: 'red',
    };
    expect(node.statuses.slice(-3)).toEqual([
      refusedStatus,
      refusedStatus,
      refusedStatus,
    ]);
    session.register(member('late'));
    transport.connected = true;
    transport.events.onConnect();
    transport.events.onOffline();
    expect(node.statuses.slice(-2)).toEqual([
      { text: 'connected', shape: 'dot', fill: 'green' },
      { text: 'disconnected', shape: 'dot', fill: 'red' },
    ]);
  });

  it('reports a command node error on that node and still routes to the others', () => {
    const { session, connect } = setup();
    const errors: Error[] = [];
    session.register({
      ...member('broken'),
      command: () => {
        throw new Error('flow bug');
      },
      reportError: (error) => errors.push(error),
    });
    const working = member('working');
    session.register(working);
    connect().events.onMessage('command/alice/42', bytes(directive('42')));
    expect(errors.map(({ message }) => message)).toEqual([
      '[command] flow bug',
    ]);
    expect(working.commands).toHaveLength(1);
  });

  it('logs a command error on the account when the node has no reporter', () => {
    const { session, connect, log } = setup();
    session.register({
      ...member('broken'),
      command: () => {
        throw new Error('flow bug');
      },
    });
    connect().events.onMessage('command/alice/42', bytes(directive('42')));
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: '[command] flow bug' }),
    );
  });

  it('logs a message it cannot route instead of throwing', () => {
    const { session, connect, log } = setup();
    session.register(member('a-node'));
    const transport = connect();
    expect(() => {
      transport.events.onMessage('command/alice/42', bytes({ directive: {} }));
    }).not.toThrow();
    expect(log.warn).toHaveBeenCalledWith(
      'Ignoring a command on topic command/alice/42: the directive has no header with a name',
    );
  });

  it('logs an error in a connection event instead of throwing', () => {
    const { session, connect, log } = setup();
    session.register({
      ...member('a-node'),
      status: () => {
        throw new Error('status failed');
      },
    });
    expect(() => connect()).not.toThrow();
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: '[mqtt-event] status failed' }),
    );
  });
});

describe('robustness', () => {
  const encoder = new TextEncoder();
  const topics = fc.oneof(
    fc.string(),
    fc
      .tuple(
        fc.constantFrom('command', 'message', 'alert', 'response', 'state'),
        fc.constantFrom('alice', 'bob', ''),
        fc.string(),
      )
      .map((parts) => parts.join('/')),
  );
  const shapes = fc.oneof(
    fc.jsonValue(),
    fc.record({ directive: fc.jsonValue() }, { requiredKeys: [] }),
    fc.record({
      directive: fc.record(
        {
          header: fc.record({ name: fc.string(), namespace: fc.string() }),
          endpoint: fc.record({ endpointId: fc.constantFrom('42', 42, null) }),
          payload: fc.jsonValue(),
        },
        { requiredKeys: [] },
      ),
    }),
    fc.record({
      id: fc.constantFrom('42', 'x'),
      execution: fc.record(
        { devices: fc.jsonValue(), execution: fc.jsonValue() },
        { requiredKeys: [] },
      ),
    }),
  );
  const payloads = fc.oneof(
    fc.uint8Array({ maxLength: 64 }),
    shapes.map((value) => encoder.encode(JSON.stringify(value))),
  );

  it('never throws on any topic and payload, and keeps routing', async () => {
    const { session, connect } = setup();
    const node = member('a-node');
    session.register(node);
    const transport = connect();
    await fc.assert(
      fc.property(topics, payloads, (topic, payload) => {
        transport.events.onMessage(topic, payload);
      }),
    );
    const before = node.commands.length;
    transport.events.onMessage('command/alice/42', bytes(directive('42')));
    expect(node.commands).toHaveLength(before + 1);
  });

  it('keeps the password out of everything a whole session logs', () => {
    const { session, connect, log } = setup();
    session.register(member('a-node'));
    const transport = connect();
    transport.events.onOffline();
    transport.events.onReconnect();
    transport.events.onError(new Error('connection refused'));
    transport.connected = true;
    transport.events.onConnect();
    transport.events.onMessage('command/alice/42', bytes(directive('42')));
    transport.events.onMessage(
      'notification/alice',
      bytes({ severity: 'warn' }),
    );
    session.acknowledge({ messageId: 'm', endpointId: '42', success: true });
    session.publishState(
      { messageId: 'm', endpointId: '42', state: { power: 'ON' } },
      'Lamp',
    );
    session.deregister('a-node');
    const logged = JSON.stringify(
      [log.debug, log.info, log.warn, log.error].flatMap(
        (level) => level.mock.calls,
      ),
      (_key, value: unknown) =>
        value instanceof Error ? value.message : value,
    );
    expect(logged).toContain('alice');
    expect(logged).not.toContain(account.password);
  });
});

describe('device state', () => {
  it('keeps the known state of each device, with no connection needed', () => {
    const { session, transports } = setup();
    session.recordState('42', { power: 'ON', volumeDelta: 5 }, 1_000);
    expect(session.deviceState('42')).toStrictEqual({
      power: {
        value: 'ON',
        sampledAt: 1_000,
        recorded: 1,
        isUnsent: true,
        source: 'flow',
      },
    });
    expect(session.deviceState('43')).toBeUndefined();
    expect(transports).toHaveLength(0);
  });
});

describe('state reports', () => {
  const update = (messageId: string, state: Record<string, unknown>) => ({
    messageId,
    endpointId: '42',
    state,
  });

  it('sends the first change at once and merges the rest of the window', () => {
    const first = {
      messageId: 'm1',
      installId: account.installId,
      payload: { state: { brightness: 10 } },
    };
    const { session, connect, timers } = setup();
    session.register(member('a'));
    const transport = connect();
    session.reportState(update('m1', { brightness: 10 }), 'Lamp');
    session.reportState(update('m2', { brightness: 20 }), 'Lamp');
    session.reportState(update('m3', { power: 'ON' }), 'Lamp');
    expect(
      transport.published.map(({ payload }) => JSON.parse(payload) as unknown),
    ).toStrictEqual([first]);
    timers.shift()?.();
    expect(
      transport.published.map(({ payload }) => JSON.parse(payload) as unknown),
    ).toStrictEqual([
      first,
      {
        messageId: 'm3',
        installId: account.installId,
        payload: { state: { brightness: 20, power: 'ON' } },
      },
    ]);
  });

  it('logs merges at debug and a failed merged send as an error', () => {
    const { session, connect, timers, log } = setup();
    session.register(member('a'));
    const transport = connect();
    session.reportState(update('m1', { power: 'ON' }), 'Lamp');
    session.reportState(update('m2', { power: 'OFF' }), 'Lamp');
    session.reportState(update('m3', { power: 'ON' }), 'Lamp');
    expect(log.debug).toHaveBeenCalledWith('State update m2 merged with m3');
    transport.publish = () => {
      throw new Error('publish failed');
    };
    timers.shift()?.();
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: '[state-report] publish failed' }),
    );
  });

  it('drops a merged change when the session ends', () => {
    const { session, connect, timers } = setup();
    session.register(member('a'));
    connect();
    session.reportState(update('m1', { power: 'ON' }), 'Lamp');
    session.reportState(update('m2', { power: 'OFF' }), 'Lamp');
    session.close();
    expect(timers).toHaveLength(0);
  });
});

describe('availability: the deployed devices', () => {
  const payloads = (transport: FakeTransport): unknown[] =>
    transport.availability.map(({ payload }) =>
      payload === '' ? '' : (JSON.parse(payload) as unknown),
    );
  const online = (devices: readonly string[]) => ({
    status: 'online',
    schema: 1,
    type: 'node-red',
    version: '0.5.0',
    devices,
  });

  it('lists each device with a command node once, sorted; other nodes do not count', () => {
    const { session, connect } = setup();
    session.register(member('a', 'lamp'));
    session.register(member('b', '42'));
    // Two command nodes for one device.
    session.register(member('c', 'lamp'));
    // A state node (no commands) for another device.
    session.register(member('d', 'fan', false));
    // No device, or one that no command can name.
    session.register({ ...member('e'), device: undefined });
    session.register(member('f', ''));
    session.register(member('g', 42));
    expect(payloads(connect())).toEqual([online(['42', 'lamp'])]);
  });

  it('reports an empty list when no command node is deployed', () => {
    const { session, connect } = setup();
    session.register(member('s', '42', false));
    expect(payloads(connect())).toEqual([online([])]);
  });

  it('publishes added devices on the next turn, in one message for the nodes a deploy starts together', () => {
    const { session, connect, timers, delays, log } = setup();
    session.register(member('a', '42'));
    const transport = connect();
    session.register(member('b', '7'));
    session.register(member('c', '9'));
    expect(delays).toEqual([0]);
    expect(transport.availability).toHaveLength(1);
    timers.shift()?.();
    expect(payloads(transport)).toEqual([
      online(['42']),
      online(['42', '7', '9']),
    ]);
    expect(log.debug).toHaveBeenCalledWith(
      'Command nodes added: reporting availability',
    );
  });

  it('publishes a removal once the list has had no removal for the settle time', () => {
    const { session, connect, timers, delays, log } = setup();
    session.register(member('a', '42'));
    session.register(member('b', '7'));
    session.register(member('c', '9'));
    const transport = connect();
    session.deregister('b');
    session.deregister('c');
    // One pending report, restarted by each removal.
    expect(timers).toHaveLength(1);
    expect(delays).toEqual([AVAILABILITY_SETTLE_MS, AVAILABILITY_SETTLE_MS]);
    expect(transport.availability).toHaveLength(1);
    timers.shift()?.();
    expect(payloads(transport)).toEqual([
      online(['42', '7', '9']),
      online(['42']),
    ]);
    expect(log.debug).toHaveBeenCalledWith(
      'Deployed devices changed: reporting availability again',
    );
  });

  /** Connected with devices 42 and 7, then the node for 7 removed. */
  function withoutSeven() {
    const started = setup();
    started.session.register(member('a', '42'));
    started.session.register(member('b', '7'));
    const transport = started.connect();
    started.session.deregister('b');
    return { ...started, transport };
  }

  it('keeps a removed device listed while an added one is published, until the list settles', () => {
    // A deploy that replaces device 7 with device 1.
    const { session, transport, timers, delays } = withoutSeven();
    session.register(member('c', '1'));
    // The addition does not wait, and does not put off the removal.
    expect(delays).toEqual([AVAILABILITY_SETTLE_MS, 0]);
    timers.pop()?.(); // the addition first
    timers.shift()?.();
    expect(payloads(transport)).toEqual([
      online(['42', '7']),
      online(['1', '42', '7']),
      online(['1', '42']),
    ]);
  });

  it('reports online once the broker has granted the command subscription', () => {
    const { session, connect, pendingGrants } = setup(account, 'later');
    const node = member('a', '42');
    session.register(node);
    const transport = connect();
    // Added meanwhile: carried by the first message, not sent on its own.
    session.register(member('b', '7'));
    expect(transport.availability).toEqual([]);
    // Not shown as connected before the grant.
    expect(node.statuses).toEqual([]);
    pendingGrants.shift()?.(true);
    expect(payloads(transport)).toEqual([online(['42', '7'])]);
    expect(node.statuses).toEqual([CONNECTED]);
    // The notices' answer changes nothing.
    pendingGrants.shift()?.(true);
    expect(payloads(transport)).toEqual([online(['42', '7'])]);
  });

  it('shows a refused command subscription and asks again, waiting longer each time', () => {
    const { session, connect, log, pendingGrants, timers, delays } = setup(
      account,
      'later',
    );
    const node = member('a', '42');
    session.register(node);
    const transport = connect();
    // The service's record first, then the refusal and the notifications.
    pendingGrants.pop()?.(true);
    pendingGrants.shift()?.(false);
    pendingGrants.shift()?.(true);
    const refusedStatus = {
      text: 'refused: subscription for commands',
      shape: 'ring',
      fill: 'red',
    };
    expect(transport.availability).toEqual([]);
    expect(node.statuses).toEqual([refusedStatus]);
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('refused the subscription for commands'),
    );
    expect(delays.at(-1)).toBe(SUBSCRIBE_RETRY_MS);
    timers.at(-1)?.();
    expect(transport.subscribed).toEqual([
      'command/alice/#',
      'notification/alice/#',
      'availability/platform',
      'command/alice/#',
    ]);
    pendingGrants.shift()?.(false);
    expect(delays.at(-1)).toBe(SUBSCRIBE_RETRY_MS * 2);
    // Warned once; later refusals go to the debug log.
    expect(log.warn).toHaveBeenCalledOnce();
    timers.at(-1)?.();
    pendingGrants.shift()?.(true);
    expect(payloads(transport)).toEqual([online(['42'])]);
    expect(node.statuses.at(-1)).toEqual(CONNECTED);
  });

  it('caps the wait between requests for the command subscription', () => {
    const { session, connect, timers, delays } = setup(account, 'refused');
    session.register(member('a', '42'));
    connect();
    for (let index = 0; index < 6; index += 1) timers.at(-1)?.();
    expect(delays.slice(-3)).toEqual([
      SUBSCRIBE_RETRY_MAX_MS,
      SUBSCRIBE_RETRY_MAX_MS,
      SUBSCRIBE_RETRY_MAX_MS,
    ]);
  });

  it('stops asking once the connection has gone', () => {
    const { session, connect, pendingGrants, timers } = setup(account, 'later');
    session.register(member('a', '42'));
    const transport = connect();
    pendingGrants.shift()?.(false);
    transport.connected = false;
    transport.events.onOffline();
    timers.at(-1)?.();
    expect(transport.subscribed).toEqual([
      'command/alice/#',
      'notification/alice/#',
      'availability/platform',
    ]);
  });

  it('keeps commands working when only the notifications are refused, and says so once', () => {
    const { session, connect, log, pendingGrants } = setup(account, 'later');
    const node = member('a', '42');
    session.register(node);
    const transport = connect();
    pendingGrants.shift()?.(true);
    pendingGrants.shift()?.(false);
    pendingGrants.shift()?.(true);
    expect(payloads(transport)).toEqual([online(['42'])]);
    expect(node.statuses).toEqual([CONNECTED]);
    const refusal =
      'The MQTT server refused the subscription notification/alice/#, so messages from the service are not shown here and the device list is not kept current. Commands still work.';
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenLastCalledWith(refusal);
    // Asked again on the next connection: refused again, logged at debug.
    transport.connected = false;
    transport.events.onOffline();
    connect();
    pendingGrants.shift()?.(true);
    pendingGrants.shift()?.(false);
    pendingGrants.shift()?.(true);
    expect(
      log.info.mock.calls.filter(([text]) => text === refusal),
    ).toHaveLength(1);
    expect(log.debug).toHaveBeenCalledWith(refusal);
  });

  it('ignores a grant for an earlier connection', () => {
    const { session, connect, pendingGrants } = setup(account, 'later');
    session.register(member('a', '42'));
    const transport = connect();
    const earlier = pendingGrants.splice(0);
    transport.connected = false;
    transport.events.onOffline();
    connect();
    for (const grant of earlier) grant(true);
    expect(transport.availability).toEqual([]);
    for (const grant of pendingGrants.splice(0)) grant(true);
    expect(payloads(transport)).toEqual([online(['42'])]);
  });

  it('holds changes after a reconnect until the new subscriptions are granted', () => {
    const { session, connect, pendingGrants, delays } = setup(account, 'later');
    session.register(member('a', '42'));
    const transport = connect();
    for (const grant of pendingGrants.splice(0)) grant(true);
    transport.connected = false;
    transport.events.onOffline();
    connect();
    session.register(member('b', '7'));
    expect(delays).toEqual([]);
    expect(payloads(transport)).toEqual([online(['42'])]);
    for (const grant of pendingGrants.splice(0)) grant(true);
    expect(payloads(transport)).toEqual([online(['42']), online(['42', '7'])]);
  });

  it('calls back on close once the client has ended, or at once without one', () => {
    const { session, connect } = setup();
    const closedEarly = vi.fn();
    session.close(closedEarly);
    expect(closedEarly).toHaveBeenCalledOnce();
    session.register(member('a', '42'));
    const transport = connect();
    const closed = vi.fn();
    session.close(closed);
    expect(transport.ends).toBe(1);
    expect(closed).toHaveBeenCalledOnce();
  });

  it('ends the client even when clearing availability throws', () => {
    const { session, connect } = setup();
    session.register(member('a', '42'));
    const transport = connect();
    transport.publish = () => {
      throw new Error('publish failed');
    };
    const closed = vi.fn();
    expect(() => {
      session.close(closed);
    }).toThrow('publish failed');
    expect(transport.ends).toBe(1);
    expect(closed).toHaveBeenCalledOnce();
  });

  it('terminates a client still ending, once, and calls back only when it has ended', () => {
    const { session, connect, pendingEnds } = setup(
      account,
      'granted',
      'later',
    );
    session.register(member('a', '42'));
    const transport = connect();
    const closed = vi.fn();
    session.close(closed);
    expect(closed).not.toHaveBeenCalled();
    session.terminate();
    session.terminate();
    expect(transport.terminated).toBe(1);
    // A late end callback still arrives once.
    pendingEnds.shift()?.();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('has nothing to terminate once the client has ended', () => {
    const { session, connect } = setup();
    session.register(member('a', '42'));
    const transport = connect();
    session.close();
    session.terminate();
    expect(transport.terminated).toBe(0);
  });

  it('restarts the removal wait for a new removal only', () => {
    const { session, connect, delays, timers } = setup();
    for (const [id, device] of [
      ['a', '42'],
      ['b', '7'],
      ['c', '9'],
    ] as const) {
      session.register(member(id, device));
    }
    const transport = connect();
    session.deregister('b');
    session.register(member('d', '1'));
    timers.pop()?.(); // the addition
    session.register(member('e', '2'));
    timers.pop()?.(); // the next addition
    // Additions never restarted the wait; removing 9 does.
    expect(delays).toEqual([AVAILABILITY_SETTLE_MS, 0, 0]);
    session.deregister('c');
    expect(delays).toEqual([
      AVAILABILITY_SETTLE_MS,
      0,
      0,
      AVAILABILITY_SETTLE_MS,
    ]);
    expect(timers).toHaveLength(1);
    timers.shift()?.();
    expect(payloads(transport).at(-1)).toEqual(online(['1', '2', '42']));
  });

  it('sends nothing for a node added and removed again within one turn', () => {
    const { session, connect, timers } = setup();
    session.register(member('a', '42'));
    const transport = connect();
    session.register(member('b', '7'));
    session.deregister('b');
    for (const run of timers.splice(0)) run();
    expect(payloads(transport)).toEqual([online(['42'])]);
  });

  it('waits between one and two seconds for the list to settle', () => {
    expect(AVAILABILITY_SETTLE_MS).toBeGreaterThanOrEqual(1000);
    expect(AVAILABILITY_SETTLE_MS).toBeLessThanOrEqual(2000);
  });

  it('sends nothing when the list ends up the same', () => {
    // A deploy removes the node and adds it again.
    const { session, transport, timers, log } = withoutSeven();
    session.register(member('b2', '7'));
    // A node for a device already listed.
    session.register(member('c', '42'));
    expect(timers).toHaveLength(0);
    expect(payloads(transport)).toEqual([online(['42', '7'])]);
    expect(log.debug).not.toHaveBeenCalledWith(
      expect.stringContaining('Deployed devices changed'),
    );
  });

  it('sends nothing for a node that was not registered', () => {
    const { session, connect, timers } = setup();
    session.register(member('a', '42'));
    connect();
    session.deregister('nobody');
    expect(timers).toHaveLength(0);
  });

  it('reports a change on the next connect when not connected', () => {
    const { session, connect, timers } = setup();
    session.register(member('a', '42'));
    const transport = connect();
    transport.connected = false;
    transport.events.onOffline();
    session.register(member('b', '7'));
    expect(timers).toHaveLength(0);
    expect(transport.availability).toHaveLength(1);
    connect();
    expect(payloads(transport)).toEqual([online(['42']), online(['42', '7'])]);
  });

  it('reports a change made before the first connect when it connects', () => {
    const { session, connect, timers } = setup();
    session.register(member('a', '42'));
    session.register(member('b', '7'));
    expect(timers).toHaveLength(0);
    const transport = connect();
    expect(payloads(transport)).toEqual([online(['42', '7'])]);
  });

  it('drops a pending report when the session ends', () => {
    const { session, connect, timers } = setup();
    session.register(member('a', '42'));
    session.register(member('b', '7'));
    const transport = connect();
    session.register(member('c', '9'));
    session.deregister('b');
    session.close();
    expect(timers).toHaveLength(0);
    expect(payloads(transport)).toEqual([online(['42', '7']), '']);
  });

  it('starts afresh after the last node leaves and a new one comes', () => {
    // A deploy that replaces every node of the account.
    const { session, connect, transports, timers } = setup();
    session.register(member('a', '42'));
    connect();
    session.deregister('a');
    expect(timers).toHaveLength(0);
    session.register(member('b', '7'));
    expect(transports).toHaveLength(2);
    expect(payloads(connect())).toEqual([online(['7'])]);
  });

  it('keeps the accounts apart: each session lists its own nodes', () => {
    const first = setup();
    const second = setup({ ...account, username: 'bob' });
    first.session.register(member('a', '42'));
    second.session.register(member('b', '7'));
    expect(payloads(first.connect())).toEqual([online(['42'])]);
    expect(payloads(second.connect())).toEqual([online(['7'])]);
  });

  it('schedules nothing without an availability topic', () => {
    const { session, connect, timers, log } = setup({
      ...account,
      username: 'a/b',
    });
    session.register(member('a', '42'));
    const transport = connect();
    session.register(member('b', '7'));
    expect(timers).toHaveLength(0);
    expect(transport.availability).toEqual([]);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('always reports the sorted, de-duplicated list of command-node devices', () => {
    void fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.string(), fc.boolean()), { maxLength: 20 }),
        (nodes) => {
          const { session, connect } = setup();
          nodes.forEach(([device, isCommandNode], index) => {
            session.register(
              member(`n${String(index)}`, device, isCommandNode),
            );
          });
          if (nodes.length === 0) return;
          const transport = connect();
          const expected = [
            ...new Set(
              nodes
                .filter(
                  ([device, isCommandNode]) => isCommandNode && device !== '',
                )
                .map(([device]) => device),
            ),
          ].sort((left, right) => (left < right ? -1 : Number(left > right)));
          expect(payloads(transport)).toEqual([online(expected)]);
        },
      ),
    );
  });

  it('logs clearly, once, when availability cannot list every device', () => {
    const { session, connect, timers, log } = setup();
    const tooLong = 'x'.repeat(257);
    session.register(member('a', tooLong));
    const transport = connect();
    // No list at all, never a partial one.
    expect(payloads(transport)).toEqual([
      { status: 'online', schema: 1, type: 'node-red', version: '0.5.0' },
    ]);
    expect(log.error).toHaveBeenCalledOnce();
    expect(String(log.error.mock.calls[0]?.[0])).toMatch(
      /^This Node-RED cannot report which devices it handles: the device ID "x{40}…" is longer than 256 characters\. It reports itself online without a device list, never a partial one/,
    );
    // Still too long after another device is added: not logged again.
    session.register(member('b', '7'));
    timers.shift()?.();
    expect(log.error).toHaveBeenCalledOnce();
    // Fixed, then broken again: logged again.
    session.deregister('a');
    for (const run of timers.splice(0)) run();
    expect(payloads(transport).at(-1)).toEqual(online(['7']));
    session.register(member('c', tooLong));
    timers.shift()?.();
    expect(log.error).toHaveBeenCalledTimes(2);
  });
});

describe('command IDs', () => {
  const google = (id: string, command = 'action.devices.commands.OnOff') => ({
    requestId: 'r-1',
    id,
    execution: {
      devices: [{ id: '42' }, { id: '43' }],
      execution: [{ command, params: { on: true } }],
    },
  });

  /** A connected session with one command node, for device 42. */
  function withNode() {
    const context = setup();
    const node = member('a', '42');
    context.session.register(node);
    const transport = context.connect();
    const send = (message: unknown): void => {
      transport.events.onMessage('command/alice/42', bytes(message));
    };
    return { ...context, node, transport, send };
  }

  it('passes a repeated command on once, silently', () => {
    const { node, transport, send, log } = withNode();
    send(directive('42'));
    send(directive('42'));
    expect(node.commands).toHaveLength(1);
    expect(transport.published).toEqual([]);
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenCalledWith(
      'Command m-1 for device 42 already received: ignored',
    );
  });

  it('answers an unsupported command as failed each time: its ID is not recorded', () => {
    const { session, connect } = setup();
    session.register(member('a', '42'));
    const transport = connect();
    const unsupported = {
      directive: {
        header: { name: 'Nope', messageId: 'm-9' },
        endpoint: { endpointId: '42' },
        payload: {},
      },
    };
    transport.events.onMessage('command/alice/42', bytes(unsupported));
    transport.events.onMessage('command/alice/42', bytes(unsupported));
    const failed = {
      topic: 'response/alice/42',
      payload: JSON.stringify({
        messageId: 'm-9',
        success: false,
        reason: 'unsupported',
        installId: account.installId,
        handledMs: 0,
      }),
    };
    expect(transport.published).toEqual([failed, failed]);
  });

  it('acts on a corrected retry of a refused command with the same ID', () => {
    const { session, connect } = setup();
    const node = member('a', '42');
    session.register(node);
    const transport = connect();
    const brightness = (value: unknown) => ({
      directive: {
        header: { name: 'SetBrightness', messageId: 'm-10' },
        endpoint: { endpointId: '42' },
        payload: { brightness: value },
      },
    });
    transport.events.onMessage('command/alice/42', bytes(brightness('high')));
    transport.events.onMessage('command/alice/42', bytes(brightness(60)));
    expect(
      node.commands.map((reading) => (reading as { kind: string }).kind),
    ).toEqual(['unsupported', 'command']);
  });

  it('keeps one Google request for several devices and commands apart', () => {
    const { session, connect } = setup();
    const first = member('a', '42');
    const second = member('b', '43');
    session.register(first);
    session.register(second);
    const transport = connect();
    transport.events.onMessage('command/alice/42', bytes(google('42')));
    transport.events.onMessage('command/alice/43', bytes(google('43')));
    transport.events.onMessage(
      'command/alice/42',
      bytes(google('42', 'action.devices.commands.BrightnessAbsolute')),
    );
    transport.events.onMessage('command/alice/43', bytes(google('43')));
    expect(first.commands).toHaveLength(2);
    expect(second.commands).toHaveLength(1);
  });

  it('passes on two values of one command under one request ID, once each', () => {
    const { node, send } = withNode();
    const brightness = (value: number) => ({
      requestId: 'r-1',
      id: '42',
      execution: {
        devices: [{ id: '42' }],
        execution: [
          {
            command: 'action.devices.commands.BrightnessAbsolute',
            params: { brightness: value },
          },
        ],
      },
    });
    send(brightness(20));
    send(brightness(80));
    send(brightness(80));
    send(brightness(20));
    expect(node.commands).toEqual([
      mqttAdapter.readCommand(brightness(20)),
      mqttAdapter.readCommand(brightness(80)),
    ]);
  });

  it('stops forgetting old IDs when the session ends', () => {
    const { session, send, timers } = withNode();
    for (let index = 0; index <= 1000; index += 1) {
      send({
        directive: {
          header: { name: 'TurnOn', messageId: `m-${String(index)}` },
          endpoint: { endpointId: '42' },
          payload: {},
        },
      });
    }
    // The forgetting of old IDs, and the end of the answer window.
    expect(timers).toHaveLength(2);
    session.close();
    expect(timers).toHaveLength(0);
  });

  it('remembers IDs across a reconnect', () => {
    const { node, transport, send } = withNode();
    send(directive('42'));
    transport.events.onOffline();
    transport.events.onConnect();
    send(directive('42'));
    expect(node.commands).toHaveLength(1);
  });

  it('does not record a command no node here handles', () => {
    const { session, connect } = setup();
    const node = member('a', '42');
    session.register(node);
    const transport = connect();
    transport.events.onMessage('command/alice/43', bytes(directive('43')));
    session.register(member('b', '43'));
    const late = member('c', '43');
    session.register(late);
    transport.events.onMessage('command/alice/43', bytes(directive('43')));
    expect(late.commands).toHaveLength(1);
  });

  it('passes on every command without a usable ID, as before', () => {
    const { node, send } = withNode();
    const noId = {
      directive: {
        header: { name: 'TurnOn' },
        endpoint: { endpointId: '42' },
        payload: {},
      },
    };
    send(noId);
    send(noId);
    expect(node.commands).toHaveLength(2);
  });
});

/** A store the session before a deploy left: brightness sent, power not. */
/** Records and reports device 1's brightness, as a state node does. */
const reporter =
  (session: ReturnType<typeof createAccountSession>) =>
  (messageId: string, brightness: number, at: number): void => {
    session.recordState('1', { brightness }, at);
    session.reportState(
      { messageId, endpointId: '1', state: { brightness } },
      'Lamp',
    );
  };

function carriedStore(): DeviceStates {
  const store = createDeviceStates();
  store.recordState('42', { brightness: 50 }, 1);
  store.markSent('42', { brightness: 50 });
  store.recordState('42', { power: 'ON' }, 2);
  return store;
}

describe('known state carried over a deploy', () => {
  const states = (transport: FakeTransport): string[] =>
    transport.order.filter((line) => line.startsWith('state/'));

  it('sends on the first connect only what the earlier session left unsent', () => {
    const { session, connect, timers } = setup(account, 'granted', 'now', {
      states: carriedStore(),
    });
    session.register(member('a', '42'));
    const transport = connect();
    for (const run of timers.splice(0)) run();
    expect(states(transport)).toStrictEqual([
      stateLine('42', 1, { power: 'ON' }),
    ]);
  });

  it('sends again on a later connect what this session recorded or sent, never what the earlier session sent', () => {
    const { session, connect, timers } = setup(account, 'granted', 'now', {
      states: carriedStore(),
    });
    session.register(member('a', '42'));
    const first = connect();
    for (const run of timers.splice(0)) run();
    session.recordState('42', { volume: 5 }, 3);
    first.connected = false;
    first.events.onOffline();
    const before = states(first).length;
    const second = connect();
    for (const run of timers.splice(0)) run();
    expect(states(second).slice(before)).toStrictEqual([
      stateLine('42', 2, { power: 'ON', volume: 5 }),
    ]);
  });

  it('keeps a newer value unsent when an older one is flushed, so the next session sends it', () => {
    const store = createDeviceStates();
    const before = setup(account, 'granted', 'now', { states: store });
    before.session.register(member('a', '42'));
    before.connect();
    for (const run of before.timers.splice(0)) run();
    const report = (id: number, brightness: number, sampledAt: number) => {
      before.session.recordState('42', { brightness }, sampledAt);
      before.session.reportState(
        {
          messageId: `id-${String(id)}`,
          endpointId: '42',
          state: { brightness },
        },
        'Lamp',
      );
    };
    report(101, 50, 5);
    report(102, 60, 10);
    // Sampled before 60 (the clock went back): merged last, so flushed.
    report(103, 40, 7);
    for (const run of before.timers.splice(0)) run();
    expect(store.deviceState('42')?.brightness).toMatchObject({
      value: 60,
      isUnsent: true,
    });
    const after = setup(account, 'granted', 'now', { states: store });
    after.session.register(member('a', '42'));
    const transport = after.connect();
    for (const run of after.timers.splice(0)) run();
    expect(states(transport)).toStrictEqual([
      stateLine('42', 1, { brightness: 60 }),
    ]);
  });

  it('drops from the open state window what a new device list makes out of date', () => {
    const thermostat = (temperatureScale: string) => ({
      endpointId: '42',
      capabilities: ['ThermostatController'],
      bridge: { temperatureScale },
    });
    const lamp = (capabilities: readonly string[]) => ({
      endpointId: '43',
      capabilities,
    });
    const { session, connect, timers } = setup(account, 'granted', 'now', {
      states: createDeviceStates(),
    });
    session.register(member('a', '42'));
    session.applyDeviceList([
      thermostat('CELSIUS'),
      lamp(['PowerController', 'BrightnessController']),
      { endpointId: '44', capabilities: ['PowerController'] },
    ]);
    const transport = connect();
    for (const run of timers.splice(0)) run();
    let id = 100;
    const report = (endpointId: string, state: Record<string, unknown>) => {
      id += 1;
      session.recordState(endpointId, state, id);
      session.reportState(
        { messageId: `id-${String(id)}`, endpointId, state },
        'Device',
      );
    };
    report('42', { thermostatMode: 'HEAT' });
    report('43', { power: 'ON' });
    report('44', { power: 'ON' });
    report('42', { thermostatMode: 'AUTO', thermostatSetPoint: 21 });
    report('43', { power: 'OFF', brightness: 40 });
    report('44', { power: 'OFF' });
    session.applyDeviceList([
      thermostat('FAHRENHEIT'),
      lamp(['PowerController']),
    ]);
    for (const run of timers.splice(0)) run();
    expect(states(transport)).toStrictEqual([
      stateLine('42', 101, { thermostatMode: 'HEAT' }),
      stateLine('43', 102, { power: 'ON' }),
      stateLine('44', 103, { power: 'ON' }),
      stateLine('42', 104, { thermostatMode: 'AUTO' }),
      stateLine('43', 105, { power: 'OFF' }),
    ]);
  });

  it('sends on the first connect what this session recorded, sent or not', () => {
    const store = carriedStore();
    const { session, connect, timers } = setup(account, 'granted', 'now', {
      states: store,
    });
    session.register(member('a', '42'));
    session.recordState('42', { brightness: 70 }, 3);
    const transport = connect();
    for (const run of timers.splice(0)) run();
    expect(states(transport)).toStrictEqual([
      stateLine('42', 1, { brightness: 70, power: 'ON' }),
    ]);
  });

  it('marks what it sends, live or in the snapshot, as sent', () => {
    const store = createDeviceStates();
    const { session, connect, timers } = setup(account, 'granted', 'now', {
      states: store,
    });
    session.register(member('a', '42'));
    session.recordState('42', { power: 'ON' }, 1);
    connect();
    for (const run of timers.splice(0)) run();
    expect(store.deviceState('42')?.power?.isUnsent).toBe(false);
    session.recordState('42', { brightness: 20 }, 2);
    session.reportState(
      { messageId: 'm1', endpointId: '42', state: { brightness: 20 } },
      'Lamp',
    );
    expect(store.deviceState('42')?.brightness?.isUnsent).toBe(false);
  });

  it("never sends a value restored from the service's device list", () => {
    const store = createDeviceStates();
    store.applyList([
      {
        endpointId: '42',
        capabilities: ['BrightnessController'],
        bridge: { state: { brightness: 50 } },
      },
    ]);
    const { session, connect, timers } = setup(account, 'granted', 'now', {
      states: store,
    });
    session.register(member('a', '42'));
    const transport = connect();
    for (const run of timers.splice(0)) run();
    transport.connected = false;
    transport.events.onOffline();
    connect();
    for (const run of timers.splice(0)) run();
    expect(states(transport)).toStrictEqual([]);
  });

  it('keeps a value unsent while it is not connected', () => {
    const store = createDeviceStates();
    const { session } = setup(account, 'granted', 'now', { states: store });
    session.register(member('a', '42'));
    session.recordState('42', { power: 'ON' }, 1);
    session.reportState(
      { messageId: 'm1', endpointId: '42', state: { power: 'ON' } },
      'Lamp',
    );
    expect(store.deviceState('42')?.power?.isUnsent).toBe(true);
  });
});

describe('state snapshot after availability', () => {
  /** Every message the transport sent, availability included, in order. */
  function sent(transport: FakeTransport): string[] {
    return transport.order;
  }

  const setupOrdered = (grants: 'granted' | 'later' | 'refused' = 'granted') =>
    setup(account, grants);

  it('sends availability, then the known state of every device with a node here', () => {
    const { session, connect, timers } = setupOrdered();
    session.register(member('a', '42'));
    // A sensor: a state node only, so not in availability, but in the snapshot.
    session.register(member('s', '7', false));
    session.register(member('u', '9'));
    session.recordState('42', { power: 'ON', brightness: 40 }, 1);
    session.recordState('7', { contact: 'DETECTED' }, 1);
    // Known, but no node here any more: not sent.
    session.recordState('5', { power: 'OFF' }, 1);
    const transport = connect();
    for (const run of timers.splice(0)) run();
    expect(sent(transport)).toEqual([
      `${AVAILABILITY_TOPIC} {"status":"online","schema":1,"type":"node-red","version":"0.5.0","devices":["42","9"]}`,
      // In the wire's property order.
      stateLine('42', 1, { brightness: 40, power: 'ON' }),
      stateLine('7', 2, { contact: 'DETECTED' }),
    ]);
  });

  it('leaves out of the snapshot a property sent live between CONNACK and the grant', () => {
    const { session, connect, pendingGrants, timers } = setupOrdered('later');
    session.register(member('a', '42'));
    session.recordState('42', { volume: 40, power: 'ON' }, 1);
    const transport = connect();
    // The service's record comes first: it is online.
    pendingGrants.pop()?.(true);
    // Live, before the command subscription is granted: newer than 40.
    session.publishState(
      { messageId: 'live', endpointId: '42', state: { volumeDelta: 5 } },
      'speaker',
    );
    for (const grant of pendingGrants.splice(0)) grant(true);
    for (const run of timers.splice(0)) run();
    const states = sent(transport).filter((line) => line.startsWith('state/'));
    expect(states).toHaveLength(2);
    expect(states[0]).toContain('"volumeDelta":5');
    // The snapshot after it has the power only, not the older volume.
    expect(states[1]).toBe(stateLine('42', 1, { power: 'ON' }));
  });

  it('holds state sent while mqtt replays, before it emits connect, and sends the known state after', () => {
    const { session, connect, timers } = setupOrdered();
    session.register(member('a', '42'));
    session.recordState('42', { volume: 40, power: 'ON' }, 1);
    const transport = connect();
    for (const run of timers.splice(0)) run();
    transport.connected = false;
    transport.events.onOffline();
    // mqtt is connected again and replaying, and has not emitted connect:
    // the service's availability is not confirmed yet.
    transport.connected = true;
    session.recordState('42', { power: 'OFF' }, 2);
    session.reportState(
      { messageId: 'replayed', endpointId: '42', state: { power: 'OFF' } },
      'lamp',
    );
    connect();
    for (const run of timers.splice(0)) run();
    const lines = sent(transport).filter((line) => line.startsWith('state/'));
    expect(lines.join('\n')).not.toContain('"replayed"');
    expect(lines.at(-1)).toBe(stateLine('42', 2, { power: 'OFF', volume: 40 }));
  });

  /**
   * A connected speaker at volume 40, and the steps that change it to 45
   * live, drop the connection and connect again.
   */
  function speakerAt40() {
    const { session, connect, timers } = setupOrdered();
    session.register(member('a', '42'));
    session.recordState('42', { volume: 40 }, 1);
    const runTimers = (): void => {
      for (const run of timers.splice(0)) run();
    };
    const transport = connect();
    runTimers();
    return {
      transport,
      changeLive() {
        session.publishState(
          { messageId: 'live', endpointId: '42', state: { volume: 45 } },
          'speaker',
        );
        session.recordState('42', { volume: 45 }, 2);
      },
      drop() {
        transport.connected = false;
        transport.events.onOffline();
      },
      reconnect() {
        connect();
        runTimers();
      },
    };
  }

  it('still sends a newer value that could not be sent while disconnected', () => {
    const speaker = speakerAt40();
    speaker.drop();
    // Dropped: not connected. Its value is known, so the snapshot sends it.
    speaker.changeLive();
    speaker.reconnect();
    expect(sent(speaker.transport).at(-1)).toBe(
      stateLine('42', 2, { volume: 45 }),
    );
  });

  it('forgets what was sent live on an earlier connection', () => {
    const speaker = speakerAt40();
    speaker.changeLive();
    speaker.drop();
    speaker.reconnect();
    expect(sent(speaker.transport).at(-1)).toBe(
      stateLine('42', 2, { volume: 45 }),
    );
  });

  /** A connected session with three devices whose state is known. */
  function threeDevices() {
    const context = setupOrdered();
    const transport = connectThree(context);
    const states = (): string[] =>
      sent(transport).filter((line) => line.startsWith('state/'));
    return { ...context, transport, states };
  }

  it('paces the snapshot: one device at a time, SNAPSHOT_GAP_MS apart', () => {
    const { timers, delays, states, log } = threeDevices();
    expect(states()).toEqual([stateLine('1', 1, { power: 'ON' })]);
    expect(timers).toHaveLength(1);
    timers.shift()?.();
    expect(delays).toEqual([SNAPSHOT_GAP_MS]);
    expect(states()).toHaveLength(2);
    timers.shift()?.();
    expect(states()).toEqual([
      stateLine('1', 1, { power: 'ON' }),
      stateLine('2', 2, { power: 'ON' }),
      stateLine('3', 3, { power: 'ON' }),
    ]);
    expect(timers).toHaveLength(0);
    expect(log.debug).toHaveBeenCalledWith(
      'Sent the known state of 3 device(s)',
    );
  });

  it('stops the snapshot when the connection goes', () => {
    const { transport, timers, states } = threeDevices();
    transport.connected = false;
    transport.events.onOffline();
    expect(timers).toHaveLength(0);
    expect(states()).toHaveLength(1);
  });

  it('stops at the next step if the connection went unnoticed', () => {
    const { transport, timers, states } = threeDevices();
    transport.connected = false;
    timers.shift()?.();
    expect(timers).toHaveLength(0);
    expect(states()).toHaveLength(1);
  });

  it('stops the snapshot when the session closes', () => {
    const { session, timers, states } = threeDevices();
    session.close();
    expect(timers).toHaveLength(0);
    expect(states()).toHaveLength(1);
  });

  it('leaves out a device whose only property was sent live after it started', () => {
    const { session, timers, states } = threeDevices();
    session.recordState('2', { power: 'OFF' }, 2);
    session.reportState(
      { messageId: 'live', endpointId: '2', state: { power: 'OFF' } },
      'lamp',
    );
    for (const run of timers.splice(0)) run();
    // The live message, then the snapshot goes on without device 2.
    expect(states()).toEqual([
      stateLine('1', 1, { power: 'ON' }),
      `state/alice/2 ${JSON.stringify({
        messageId: 'live',
        installId: account.installId,
        payload: { state: { power: 'OFF' } },
      })}`,
      stateLine('3', 2, { power: 'ON' }),
    ]);
  });

  /** Device 7 known in full, one live message sent mid-snapshot. */
  function liveDuringSnapshot(
    known: Record<string, unknown>,
    sentLive: Record<string, unknown>,
  ): string[] {
    const { session, connect, timers } = setupOrdered();
    session.register(member('a', '1'));
    session.register(member('b', '7'));
    session.recordState('1', { power: 'ON' }, 1);
    session.recordState('7', known, 1);
    const transport = connect();
    session.reportState(
      { messageId: 'live', endpointId: '7', state: sentLive },
      'lamp',
    );
    for (const run of timers.splice(0)) run();
    return sent(transport).filter((line) => line.startsWith('state/alice/7'));
  }

  it('still sends the other properties of a device with a live update', () => {
    const lines = liveDuringSnapshot(
      { power: 'ON', brightness: 40 },
      { brightness: 60 },
    );
    expect(lines.at(-1)).toBe(stateLine('7', 2, { power: 'ON' }));
  });

  it('leaves out the property a live change changes', () => {
    const lines = liveDuringSnapshot(
      { power: 'ON', percentage: 40 },
      { percentageDelta: 10 },
    );
    expect(lines.at(-1)).toBe(stateLine('7', 2, { power: 'ON' }));
  });

  it('leaves out the whole colour mode after a live colour or temperature', () => {
    const lines = liveDuringSnapshot(
      { power: 'ON', colorTemperature: 3000 },
      { colorHue: 10, colorSaturation: 0.5, colorBrightness: 1 },
    );
    expect(lines.at(-1)).toBe(stateLine('7', 2, { power: 'ON' }));
  });

  it('goes on with the pending devices on a new connection, and adds every device again', () => {
    const { transport, timers, states } = threeDevices();
    transport.events.onConnect();
    // One drain: devices 2 and 3 were still pending; 1 joins again.
    expect(timers).toHaveLength(1);
    for (let index = 0; index < 5 && timers.length > 0; index += 1) {
      timers.shift()?.();
    }
    expect(states().map((line) => line.split(' ')[0])).toEqual([
      'state/alice/1',
      'state/alice/2',
      'state/alice/3',
      'state/alice/1',
    ]);
  });

  it('sends it again on every reconnect, with what changed while offline', () => {
    const { session, connect } = setupOrdered();
    session.register(member('a', '42'));
    session.recordState('42', { power: 'ON' }, 1);
    const transport = connect();
    transport.events.onOffline();
    transport.connected = false;
    // Reported while offline: not sent then, but known.
    session.recordState('42', { power: 'OFF' }, 2);
    session.reportState(
      { messageId: 'x', endpointId: '42', state: { power: 'OFF' } },
      'lamp',
    );
    transport.connected = true;
    transport.events.onConnect();
    expect(sent(transport).slice(-2)).toEqual([
      `${AVAILABILITY_TOPIC} {"status":"online","schema":1,"type":"node-red","version":"0.5.0","devices":["42"]}`,
      stateLine('42', 2, { power: 'OFF' }),
    ]);
  });

  it('waits for the subscriptions, like availability', () => {
    const { session, connect, pendingGrants } = setupOrdered('later');
    session.register(member('a', '42'));
    session.recordState('42', { power: 'ON' }, 1);
    const transport = connect();
    expect(sent(transport)).toEqual([]);
    for (const grant of pendingGrants.splice(0)) grant(true);
    expect(sent(transport)).toHaveLength(2);
  });

  it('sends nothing when a subscription is refused', () => {
    const { session, connect } = setupOrdered('refused');
    session.register(member('a', '42'));
    session.recordState('42', { power: 'ON' }, 1);
    expect(sent(connect())).toEqual([]);
  });

  it('sends nothing for devices with no known state', () => {
    const { session, connect, log } = setupOrdered();
    session.register(member('a', '42'));
    expect(sent(connect())).toHaveLength(1);
    expect(log.debug).not.toHaveBeenCalledWith(
      expect.stringContaining('Sent the known state'),
    );
  });
});

describe('a connection that keeps being taken over', () => {
  /** A session whose connection was taken over three times in 15 s. */
  function takenOver() {
    const context = setup();
    const node = member('a', '42');
    context.session.register(node);
    let transport = context.connect();
    for (let takeover = 1; takeover <= 3; takeover += 1) {
      context.setNow(takeover * 5000);
      transport.connected = false;
      transport.events.onOffline();
      transport = context.connect();
    }
    return { ...context, node, transport };
  }

  const TAKEN = {
    text: 'taken over: stop the other copy with this install ID',
    shape: 'ring',
    fill: 'red',
  };

  it('tells the user, shows it on the nodes, and clears once a connection lasts', () => {
    const { node, transport, log, timers } = takenOver();
    expect(log.error).toHaveBeenCalledWith(
      expect.stringContaining('another Node-RED with the same install ID'),
    );
    expect(node.statuses.at(-1)).toEqual(TAKEN);
    transport.events.onReconnect();
    expect(node.statuses.at(-1)).toEqual(TAKEN);
    // The connection lasts 90 s: back to "connected".
    timers.at(-1)?.();
    expect(node.statuses.at(-1)).toEqual(CONNECTED);
  });

  it('stops the takeover timer when the session closes', () => {
    const { session, timers } = takenOver();
    expect(timers).toHaveLength(1);
    session.close();
    expect(timers).toHaveLength(0);
  });
});

describe('what the Devices sidebar is told', () => {
  it('tells connection, state and list changes, and which kind', () => {
    const told: string[] = [];
    const { session, connect } = setup(account, 'granted', 'now', {
      states: createDeviceStates(),
      changed: (what) => told.push(what),
    });
    session.register(member('a', '42'));
    connect();
    expect(told).toContain('status');
    told.length = 0;
    session.recordState('42', { power: 'ON' }, 1);
    expect(told).toStrictEqual(['status']);
    told.length = 0;
    session.applyDeviceList([
      { endpointId: '42', capabilities: ['PowerController'] },
    ]);
    expect(told).toContain('list');
    told.length = 0;
    session.clearKnownState();
    session.forgetState('42');
    session.reportState(
      { messageId: 'r1', endpointId: '42', state: { power: 'ON' } },
      'Lamp',
    );
    session.publishState(
      { messageId: 'r2', endpointId: '42', state: { power: 'OFF' } },
      'Lamp',
    );
    session.deregister('a');
    expect(told.every((what) => what === 'status')).toBe(true);
    expect(told.length).toBeGreaterThanOrEqual(5);
  });
});

describe('the device list', () => {
  /** A device list that lacks the given devices, recording what it is told. */
  function directory(missing: readonly string[]) {
    const told: string[] = [];
    const devices: DeviceDirectory = {
      announced: (revision) => told.push(`announced ${String(revision)}`),
      disconnected: () => told.push('disconnected'),
      isMissing: (endpointId) => missing.includes(endpointId),
      isCurrent: () => true,
      lacks: (endpointId) => missing.includes(endpointId),
    };
    return { devices, told };
  }

  const stateTopics = (transport: FakeTransport): string[] =>
    transport.published
      .map(({ topic }) => topic)
      .filter((topic) => topic.startsWith('state/'));

  it('passes the announced revision on, and says when announcements may be missed', () => {
    const { devices, told } = directory([]);
    const { session, connect } = setup(account, 'granted', 'now', { devices });
    session.register(member('a', '42'));
    const transport = connect();
    transport.events.onMessage(
      'notification/alice/system/devices',
      bytes({
        schema: 1,
        type: 'devices.changed',
        revision: 4,
        time: '2026-12-29T15:00:00.000Z',
      }),
      true,
    );
    transport.connected = false;
    transport.events.onOffline();
    expect(told).toEqual(['disconnected', 'announced 4', 'disconnected']);
  });

  it('ignores a notification it does not read, at debug level only', () => {
    const { devices, told } = directory([]);
    const { session, connect, log } = setup(account, 'granted', 'now', {
      devices,
    });
    session.register(member('a', '42'));
    const transport = connect();
    transport.events.onMessage(
      'notification/alice/system/devices',
      bytes({ schema: 9, type: 'devices.changed', revision: 4 }),
    );
    expect(told).toEqual(['disconnected']);
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenCalledWith(
      expect.stringContaining('schema 9 is newer'),
    );
  });

  it('passes on a clear of the retained revision as no revision', () => {
    const listed = directory([]);
    const context = setup(account, 'granted', 'now', {
      devices: listed.devices,
    });
    context.session.register(member('a', '42'));
    const { events } = context.connect();
    for (const user of ['alice', 'bob']) {
      events.onMessage(`notification/${user}/system/devices`, bytes(''));
    }
    const { log } = context;
    expect(listed.told).toEqual(['disconnected', 'announced undefined']);
    expect(log.debug).toHaveBeenCalledWith(
      "The service's device list revision was cleared",
    );
  });

  it('keeps a live update held back by the list in the snapshot', () => {
    const missing = ['42'];
    const context = setup(account, 'later', 'now', {
      devices: directory(missing).devices,
    });
    const { session, pendingGrants, timers } = context;
    const speaker = member('a', '42');
    session.register(speaker);
    const known = { volume: 40, power: 'ON' };
    session.recordState('42', known, 1);
    const transport = context.connect();
    // Held back: device 42 is not in the list yet.
    session.publishState(
      { messageId: 'held', endpointId: '42', state: { volume: known.volume } },
      'speaker',
    );
    // A newer list has the device after all: the snapshot sends it in full.
    missing.length = 0;
    for (const grant of pendingGrants.splice(0)) grant(true);
    for (const run of timers.splice(0)) run();
    const states = transport.order.filter((line) => line.startsWith('state/'));
    expect(states).toHaveLength(1);
    expect(states[0]).toContain('"state":{"power":"ON","volume":40}');
  });

  it('warns once a day per device in any spelling, and at most 20 an hour per account', () => {
    const { devices } = directory(
      Array.from({ length: 30 }, (_, index) => String(index + 100)).concat([
        '7',
        '007',
      ]),
    );
    const { session, connect, log, setNow } = setup(account, 'granted', 'now', {
      devices,
    });
    session.register(member('a', '42'));
    connect();
    const update = (endpointId: string) => ({
      messageId: endpointId,
      endpointId,
      state: { power: 'ON' },
    });
    session.publishState(update('7'), 'Lamp');
    session.publishState(update('007'), 'Lamp');
    expect(log.warn).toHaveBeenCalledOnce();
    for (let index = 100; index < 130; index += 1) {
      session.publishState(update(String(index)), 'Lamp');
    }
    expect(log.warn).toHaveBeenCalledTimes(UNLISTED_WARNINGS_PER_HOUR);
    // An hour on, the devices not warned about yet are.
    setNow(3_600_000);
    session.publishState(update('129'), 'Lamp');
    session.publishState(update('100'), 'Lamp');
    expect(log.warn).toHaveBeenCalledTimes(UNLISTED_WARNINGS_PER_HOUR + 1);
  });

  it('holds back state for a device missing from the list, warning once a day', () => {
    const { devices } = directory(['9']);
    const { session, connect, log, setNow } = setup(account, 'granted', 'now', {
      devices,
    });
    session.register(member('a', '42'));
    const transport = connect();
    const update = (endpointId: string, id: string) => ({
      messageId: id,
      endpointId,
      state: { power: 'ON' },
    });
    session.publishState(update('9', 'm-1'), 'Old lamp');
    session.publishState(update('42', 'm-2'), 'Lamp');
    setNow(UNLISTED_WARNING_INTERVAL_MS - 1);
    session.publishState(update('9', 'm-3'), 'Old lamp');
    expect(stateTopics(transport)).toEqual(['state/alice/42']);
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(
      'State for Old lamp (device 9) was not sent. The device is not on this account. If you have just added it on the service website, open its node and press Refresh device list. Otherwise add the device on the website, or change or delete the node.',
    );
    setNow(UNLISTED_WARNING_INTERVAL_MS);
    session.publishState(update('9', 'm-4'), 'Old lamp');
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(stateTopics(transport)).toEqual(['state/alice/42']);
  });

  it('holds back a missing device in the snapshot too', () => {
    const { devices } = directory(['7']);
    const { session, connect, timers } = setup(account, 'granted', 'now', {
      devices,
    });
    session.register(member('a', '42'));
    session.register(member('s', '7', false));
    session.recordState('42', { power: 'ON' }, 1);
    session.recordState('7', { contact: 'DETECTED' }, 1);
    const transport = connect();
    for (const run of timers.splice(0)) run();
    expect(stateTopics(transport)).toEqual(['state/alice/42']);
  });

  it('sends every state when it has no device list', () => {
    const { session, connect } = setup();
    session.register(member('a', '42'));
    const transport = connect();
    session.publishState(
      { messageId: 'm', endpointId: '9', state: { power: 'ON' } },
      'Lamp',
    );
    expect(stateTopics(transport)).toEqual(['state/alice/9']);
  });
});

describe('Send now, Clear and the overview', () => {
  const states = (transport: FakeTransport): string[] =>
    transport.order.filter((line) => line.startsWith('state/'));

  /** Runs the timers until none is left: a whole paced drain. */
  const flush = (timers: (() => void)[]): void => {
    while (timers.length > 0) for (const run of timers.splice(0)) run();
  };

  /** Devices 1, 2 and 3 connected, with the first drain sent. */
  function drained(options: Parameters<typeof setup>[3] = {}) {
    const context = setup(account, 'granted', 'now', options);
    const transport = connectThree(context);
    flush(context.timers);
    return { ...context, transport };
  }

  it('answers why it cannot send: not connected, or the service unavailable', () => {
    const idle = setup();
    idle.session.register(member('a', '1'));
    expect(idle.session.sendNow()).toStrictEqual({
      ok: false,
      reason: 'not-connected',
    });
    const held = setup(account, 'granted', 'now', { platformRecord: OFFLINE });
    connectThree(held);
    expect(held.session.sendNow()).toStrictEqual({
      ok: false,
      reason: 'service-unavailable',
    });
  });

  it('sends the known state of every device with a node here at once, paced, live values included', () => {
    const { session, transport, timers, setNow } = drained();
    session.publishState(
      { messageId: 'live', endpointId: '1', state: { power: 'ON' } },
      'Lamp',
    );
    const before = states(transport).length;
    setNow(SEND_NOW_COOLDOWN_MS);
    expect(session.sendNow()).toStrictEqual({
      ok: true,
      sending: true,
      devices: 3,
    });
    expect(states(transport).slice(before)).toHaveLength(1);
    flush(timers);
    expect(
      states(transport)
        .slice(before)
        .map((line) => line.split(' ')[0]),
    ).toStrictEqual(['state/alice/1', 'state/alice/2', 'state/alice/3']);
  });

  it('answers too soon, with the wait, within the cooldown of the last drain', () => {
    const { session, transport, setNow } = drained();
    const before = states(transport).length;
    setNow(SEND_NOW_COOLDOWN_MS - 20_000);
    expect(session.sendNow()).toStrictEqual({
      ok: false,
      reason: 'too-soon',
      retryInMs: 20_000,
    });
    expect(states(transport)).toHaveLength(before);
  });

  it('starts a recovery drain still in its random wait at once, as a Send now', () => {
    const context = setup();
    context.random.value = 0.5;
    const transport = connectThree(context);
    expect(context.timers).toHaveLength(1);
    expect(context.session.sendNow()).toStrictEqual({
      ok: true,
      sending: true,
      devices: 3,
    });
    expect(states(transport)).toHaveLength(1);
    flush(context.timers);
    expect(states(transport)).toHaveLength(3);
  });

  it('changes nothing while a drain sends, and answers the devices pending', () => {
    const context = setup();
    context.random.value = 0.5;
    const transport = connectThree(context);
    context.timers.shift()?.();
    expect(states(transport)).toHaveLength(1);
    expect(context.session.sendNow()).toStrictEqual({
      ok: true,
      sending: true,
      devices: 2,
    });
    expect(context.timers).toHaveLength(1);
    expect(context.session.overview().sending).toBe(true);
  });

  it('answers nothing to send, and arms nothing, when no device has a value to send', () => {
    const context = setup();
    context.session.register(member('a', '42'));
    context.connect();
    flush(context.timers);
    context.setNow(SEND_NOW_COOLDOWN_MS);
    expect(context.session.sendNow()).toStrictEqual({
      ok: true,
      sending: false,
      devices: 0,
    });
    expect(context.timers).toStrictEqual([]);
  });

  it("never sends the service's restored values", () => {
    const store = createDeviceStates();
    store.applyList([
      {
        endpointId: '42',
        capabilities: ['BrightnessController'],
        bridge: { state: { brightness: 50 } },
      },
    ]);
    const context = setup(account, 'granted', 'now', { states: store });
    context.session.register(member('a', '42'));
    const transport = context.connect();
    context.setNow(SEND_NOW_COOLDOWN_MS);
    expect(context.session.sendNow()).toMatchObject({ devices: 0 });
    flush(context.timers);
    expect(states(transport)).toStrictEqual([]);
  });

  it('sends again what the session before a deploy reported, where a reconnect would not', () => {
    const context = setup(account, 'granted', 'now', {
      states: carriedStore(),
    });
    context.session.register(member('a', '42'));
    const transport = context.connect();
    flush(context.timers);
    context.setNow(SEND_NOW_COOLDOWN_MS);
    expect(context.session.sendNow()).toMatchObject({ devices: 1 });
    flush(context.timers);
    expect(states(transport)).toStrictEqual([
      stateLine('42', 1, { power: 'ON' }),
      stateLine('42', 2, { brightness: 50, power: 'ON' }),
    ]);
  });

  it('starts no cooldown with a drain that sent nothing', () => {
    const context = setup();
    context.session.register(member('a', '42'));
    context.connect();
    flush(context.timers);
    context.session.recordState('42', { power: 'ON' }, 1);
    expect(context.session.sendNow()).toMatchObject({
      ok: true,
      sending: true,
    });
  });

  it('leaves out a device the current list lacks', () => {
    const devices: DeviceDirectory = {
      announced: () => undefined,
      disconnected: () => undefined,
      isMissing: (endpointId) => endpointId === '2',
      isCurrent: () => true,
      lacks: (endpointId) => endpointId === '2',
    };
    const { session, setNow } = drained({ devices });
    setNow(SEND_NOW_COOLDOWN_MS);
    expect(session.sendNow()).toMatchObject({ devices: 2 });
  });

  it('clears the known state: nothing is kept, and Send now has nothing to send', () => {
    const { session, setNow } = drained();
    session.clearKnownState();
    expect(session.deviceState('1')).toBeUndefined();
    expect(session.overview().kept).toStrictEqual([]);
    setNow(SEND_NOW_COOLDOWN_MS);
    expect(session.sendNow()).toMatchObject({ devices: 0 });
  });

  /** Two brightness reports queued, then a Clear. */
  function clearedWithQueue() {
    const context = drained();
    const report = reporter(context.session);
    report('m-1', 10, 5);
    report('m-2', 20, 6);
    context.session.clearKnownState();
    return { ...context, report };
  }

  it('sends a change queued before a Clear once, and does not keep it', () => {
    const { session, transport, timers } = clearedWithQueue();
    const before = states(transport).length;
    flush(timers);
    expect(states(transport).slice(before)).toHaveLength(1);
    expect(states(transport).at(-1)).toContain('"brightness":20');
    expect(session.deviceState('1')).toBeUndefined();
  });

  it('keeps a fresh report made after a Clear, before the queued one goes out', () => {
    const { session, transport, timers, report } = clearedWithQueue();
    report('m-3', 30, 7);
    expect(session.deviceState('1')?.brightness).toMatchObject({
      value: 30,
      isUnsent: true,
    });
    flush(timers);
    expect(states(transport).at(-1)).toContain('"brightness":30');
    expect(session.deviceState('1')?.brightness).toMatchObject({
      value: 30,
      isUnsent: false,
    });
  });

  it("takes the service's values back after a Clear as a baseline only", () => {
    const { session, setNow } = drained();
    session.clearKnownState();
    session.applyDeviceList([
      {
        endpointId: '1',
        capabilities: ['BrightnessController'],
        bridge: { state: { brightness: 30 } },
      },
    ]);
    expect(session.deviceState('1')?.brightness).toMatchObject({
      value: 30,
      source: 'restored',
    });
    setNow(SEND_NOW_COOLDOWN_MS);
    expect(session.sendNow()).toMatchObject({ devices: 0 });
  });

  it('clears nothing through a session a deploy retired', () => {
    const store = createDeviceStates();
    const first = leaseStates(store);
    const retired = setup(account, 'granted', 'now', { states: first.states });
    retired.session.register(member('a', '42'));
    first.release();
    retired.session.close();
    const next = setup(account, 'granted', 'now', {
      states: leaseStates(store).states,
    });
    next.session.register(member('a', '42'));
    next.session.recordState('42', { power: 'ON' }, 1);
    retired.session.clearKnownState();
    expect(store.deviceState('42')?.power?.value).toBe('ON');
  });

  it('starts empty after a restart: nothing kept, nothing to send', () => {
    const context = setup(account, 'granted', 'now', {
      states: createDeviceStates(),
    });
    context.session.register(member('a', '42'));
    context.connect();
    flush(context.timers);
    expect(context.session.overview().kept).toStrictEqual([]);
    context.setNow(SEND_NOW_COOLDOWN_MS);
    expect(context.session.sendNow()).toMatchObject({ devices: 0 });
  });

  it('names the nodes whose device is missing, checked against the whole list of more than 500 devices', () => {
    const listed = new Set(
      Array.from({ length: 600 }, (_, index) => String(index)),
    );
    const devices: DeviceDirectory = {
      announced: () => undefined,
      disconnected: () => undefined,
      isMissing: () => false,
      isCurrent: () => true,
      lacks: (device) => !listed.has(device),
    };
    const { session } = setup(account, 'granted', 'now', { devices });
    session.register(member('late', '599'));
    session.register(member('gone', '700'));
    session.register(member('early', '1'));
    expect(session.overview().missing).toStrictEqual(['gone']);
  });

  it('gives an overview of the connection, the list and what is kept', () => {
    const devices: DeviceDirectory = {
      announced: () => undefined,
      disconnected: () => undefined,
      isMissing: () => false,
      isCurrent: () => true,
      lacks: () => false,
    };
    const { session } = drained({ devices });
    session.recordState('1', { lock: 'UNLOCKED' }, 7);
    expect(session.overview()).toStrictEqual({
      connection: 'connected',
      listCurrent: true,
      sending: false,
      stats: expect.objectContaining({ commands: 0 }) as unknown,
      missing: [],
      kept: [
        {
          endpointId: '1',
          properties: ['lock', 'power'],
          lastReportAt: 7,
          waiting: 1,
          fromServiceOnly: false,
          values: { lock: 'UNLOCKED', power: 'ON' },
        },
        {
          endpointId: '2',
          properties: ['power'],
          lastReportAt: 1,
          waiting: 0,
          fromServiceOnly: false,
          values: { power: 'ON' },
        },
        {
          endpointId: '3',
          properties: ['power'],
          lastReportAt: 1,
          waiting: 0,
          fromServiceOnly: false,
          values: { power: 'ON' },
        },
      ],
    });
  });

  it.each([
    ['disconnected', 'before any node registers', () => setup()],
    [
      'not-set',
      'without an MQTT host',
      () => {
        const context = setup({ ...account, host: '' });
        context.session.register(member('a'));
        return context;
      },
    ],
    [
      'connecting',
      'before the first connect',
      () => {
        const context = setup();
        context.session.register(member('a'));
        return context;
      },
    ],
    [
      'service-unavailable',
      'while the service is offline',
      () => {
        const context = setup(account, 'granted', 'now', {
          platformRecord: OFFLINE,
        });
        connectThree(context);
        return context;
      },
    ],
    [
      'refused',
      'when the broker refuses the connection',
      () => {
        const context = setup();
        context.session.register(member('a'));
        context.transports[0]?.events.onRefused('not authorised');
        return context;
      },
    ],
  ])('says %s %s', (connection, _when, make) => {
    expect(make().session.overview()).toMatchObject({
      connection,
      listCurrent: false,
    });
  });
});

describe('a device not on the account', () => {
  const NOT_FOUND = { text: 'device not found', shape: 'ring', fill: 'yellow' };
  const DISCONNECTED = { text: 'disconnected', shape: 'dot', fill: 'red' };

  /** A device list whose missing devices and freshness the test sets. */
  function list(missing: string[]) {
    const devices: DeviceDirectory = {
      announced: () => undefined,
      disconnected: () => undefined,
      isMissing: (endpointId) => missing.includes(endpointId),
      isCurrent: () => true,
      lacks: (endpointId) => missing.includes(endpointId),
    };
    return devices;
  }

  it('shows "device not found" on a node whose device is missing, and "connected" on the others', () => {
    const { session, connect } = setup(account, 'granted', 'now', {
      devices: list(['9']),
    });
    const gone = member('gone', '9');
    const sensor = member('sensor', '9', false);
    const here = member('here', '42');
    for (const node of [gone, sensor, here]) session.register(node);
    connect();
    expect(gone.statuses.at(-1)).toEqual(NOT_FOUND);
    expect(sensor.statuses.at(-1)).toEqual(NOT_FOUND);
    expect(here.statuses.at(-1)).toEqual(CONNECTED);
  });

  it('lets a connection problem win', () => {
    const { session, connect } = setup(account, 'granted', 'now', {
      devices: list(['9']),
    });
    const gone = member('gone', '9');
    session.register(gone);
    const transport = connect();
    transport.connected = false;
    transport.events.onOffline();
    expect(gone.statuses.at(-1)).toEqual(DISCONNECTED);
  });

  it('shows the service being unavailable first', () => {
    const { session, connect } = setup(account, 'granted', 'now', {
      devices: list(['9']),
      platformRecord: OFFLINE,
    });
    const gone = member('gone', '9');
    session.register(gone);
    connect();
    expect(gone.statuses.at(-1)).toMatchObject({
      text: 'Service unavailable',
    });
  });

  it('shows "connected" again once the next device list has the device', () => {
    const missing = ['9'];
    const { session, connect } = setup(account, 'granted', 'now', {
      devices: list(missing),
    });
    const gone = member('gone', '9');
    session.register(gone);
    connect();
    missing.length = 0;
    session.applyDeviceList([{ endpointId: '9' }]);
    expect(gone.statuses.at(-1)).toEqual(CONNECTED);
  });

  it('shows it once an announcement makes the list current again', () => {
    const missing: string[] = [];
    const { session, connect } = setup(account, 'granted', 'now', {
      devices: { ...list(missing), announced: () => missing.push('9') },
    });
    const gone = member('gone', '9');
    session.register(gone);
    const transport = connect();
    expect(gone.statuses.at(-1)).toEqual(CONNECTED);
    transport.events.onMessage(
      'notification/alice/system/devices',
      bytes({
        schema: 1,
        type: 'devices.changed',
        revision: 4,
        time: '2026-12-29T15:00:00.000Z',
      }),
      true,
    );
    expect(gone.statuses.at(-1)).toEqual(NOT_FOUND);
  });

  it('shows it on every node for a current empty list, as the sidebar does, though nothing is held back', () => {
    const devices: DeviceDirectory = {
      announced: () => undefined,
      disconnected: () => undefined,
      isMissing: () => false,
      isCurrent: () => true,
      lacks: () => true,
    };
    const { session, connect } = setup(account, 'granted', 'now', { devices });
    const node = member('a', '9');
    session.register(node);
    connect();
    session.applyDeviceList([]);
    expect(node.statuses.at(-1)).toEqual(NOT_FOUND);
  });

  it('never shows it while the list may be stale', () => {
    const { session, connect } = setup(account, 'granted', 'now', {
      devices: { ...list([]), isCurrent: () => false },
    });
    const node = member('a', '9');
    session.register(node);
    connect();
    session.applyDeviceList([]);
    expect(node.statuses).not.toContainEqual(NOT_FOUND);
  });

  it('never shows it on a "Device from message" state node', () => {
    const { session, connect } = setup(account, 'granted', 'now', {
      devices: list(['9']),
    });
    const fromMessage = member('msg', undefined, false);
    const perDevice = {
      ...member('msg/9', '9', false),
      isListed: () => true,
    };
    session.register(fromMessage);
    session.register(perDevice);
    connect();
    expect(fromMessage.statuses.at(-1)).toEqual(CONNECTED);
    expect(perDevice.statuses.at(-1)).toEqual(CONNECTED);
  });
});

describe("the service's availability", () => {
  const SERVICE_UNAVAILABLE = {
    text: 'Service unavailable',
    shape: 'ring',
    fill: 'yellow',
  };

  /** The service's record arrives now (not retained). */
  const report = (transport: FakeTransport, payload: string): void => {
    transport.events.onMessage(PLATFORM, bytes(payload), false);
  };

  const states = (transport: FakeTransport): string[] =>
    transport.order.filter((line) => line.startsWith('state/'));

  /** Runs every waiting timer, and those they start, in turn. */
  const runTimers = (timers: (() => void)[]): void => {
    for (let index = 0; index < 100 && timers.length > 0; index += 1) {
      timers.shift()?.();
    }
  };

  /**
   * Connected with three devices whose power is known, the reconnect
   * snapshot sent, then the service's record says `record`.
   */
  function connected(record?: string) {
    const context = setup();
    const transport = connectThree(context);
    runTimers(context.timers);
    context.delays.length = 0;
    if (record !== undefined) report(transport, record);
    return { ...context, transport, sent: () => states(transport) };
  }

  /** A live change: recorded as known state, then sent. */
  function change(
    session: ReturnType<typeof setup>['session'],
    endpointId: string,
    properties: Record<string, unknown>,
    at: number,
  ): void {
    session.recordState(endpointId, properties, at);
    session.publishState(
      { messageId: `live-${String(at)}`, endpointId, state: properties },
      'lamp',
    );
  }

  it('treats no record as online: state flows once confirming ends, 2 s after the grant', () => {
    const { session, connect, timers } = setup(account, 'granted', 'now', {
      platformRecord: null,
    });
    session.register(member('a', '42'));
    session.recordState('42', { power: 'ON' }, 1);
    const transport = connect();
    // Confirming: held.
    session.publishState(
      { messageId: 'early', endpointId: '42', state: { power: 'ON' } },
      'lamp',
    );
    expect(states(transport)).toEqual([]);
    expect(timers).toHaveLength(2);
    timers.pop()?.();
    // Unknown counts as online: the snapshot goes, and live state is sent.
    expect(states(transport)).toEqual([stateLine('42', 1, { power: 'ON' })]);
    expect(timers).toHaveLength(0);
    session.publishState(
      { messageId: 'later', endpointId: '42', state: { power: 'OFF' } },
      'lamp',
    );
    expect(states(transport).at(-1)).toContain('"later"');
  });

  /**
   * Connecting to a broker that keeps its answers, with no record for the
   * service; device 42's power is known.
   */
  function unanswered() {
    const context = setup(account, 'later', 'now', { platformRecord: null });
    context.session.register(member('a', '42'));
    context.session.recordState('42', { power: 'ON' }, 1);
    return { ...context, transport: context.connect() };
  }

  it('stays confirming at most 5 s after CONNACK when the broker never answers', () => {
    const { transport, timers, pendingGrants } = unanswered();
    // The command subscription is granted; the others never are.
    pendingGrants.shift()?.(true);
    expect(states(transport)).toEqual([]);
    expect(timers).toHaveLength(1);
    timers.shift()?.();
    expect(states(transport)).toHaveLength(1);
  });

  it('counts a refused subscription for the record as unknown, at once', () => {
    const { transport, pendingGrants, log } = unanswered();
    pendingGrants.shift()?.(true);
    pendingGrants.shift()?.(true);
    pendingGrants.shift()?.(false);
    expect(states(transport)).toHaveLength(1);
    expect(log.debug).toHaveBeenCalledWith(
      expect.stringContaining("The service's availability cannot be read"),
    );
  });

  it('holds live state while offline, and sends only the changed devices once online, after one random wait, paced', () => {
    const { session, transport, timers, delays, random, sent } =
      connected(OFFLINE);
    const before = sent().length;
    change(session, '2', { power: 'OFF' }, 2);
    change(session, '2', { power: 'ON' }, 3);
    change(session, '2', { power: 'OFF' }, 4);
    change(session, '3', { power: 'OFF' }, 5);
    expect(sent()).toHaveLength(before);
    random.value = 0.5;
    report(transport, ONLINE);
    expect(sent()).toHaveLength(before);
    expect(delays).toEqual([RECOVERY_JITTER_MS / 2]);
    timers.shift()?.();
    // The latest value of each changed device, one at a time.
    expect(sent().slice(before)).toEqual([stateLine('2', 4, { power: 'OFF' })]);
    expect(delays.at(-1)).toBe(SNAPSHOT_GAP_MS);
    runTimers(timers);
    expect(sent().slice(before)).toEqual([
      stateLine('2', 4, { power: 'OFF' }),
      stateLine('3', 5, { power: 'OFF' }),
    ]);
  });

  /** Offline, then a change of power on each of `devices`, in turn. */
  function changedWhileOffline(devices: readonly string[]) {
    const context = connected(OFFLINE);
    for (const [index, device] of devices.entries()) {
      change(context.session, device, { power: 'OFF' }, index + 2);
    }
    return context;
  }

  it('lets a live change during the catch-up win', () => {
    const { session, transport, timers, sent } = changedWhileOffline([
      '1',
      '2',
    ]);
    report(transport, ONLINE);
    expect(sent().at(-1)).toBe(stateLine('1', 4, { power: 'OFF' }));
    const before = sent().length;
    // Device 2 is still pending when its power changes live.
    change(session, '2', { power: 'ON' }, 9);
    runTimers(timers);
    expect(sent().slice(before)).toEqual([
      `state/alice/2 ${JSON.stringify({
        messageId: 'live-9',
        installId: account.installId,
        payload: { state: { power: 'ON' } },
      })}`,
    ]);
  });

  it('does not restart a waiting catch-up for a new trigger: the devices join it', () => {
    const { session, transport, timers, delays, random, sent } =
      connected(OFFLINE);
    change(session, '1', { power: 'OFF' }, 2);
    random.value = 1;
    report(transport, ONLINE);
    // Cleared, a change while unknown, then online again.
    report(transport, '');
    change(session, '3', { power: 'OFF' }, 3);
    report(transport, ONLINE);
    expect(delays).toEqual([RECOVERY_JITTER_MS]);
    expect(timers).toHaveLength(1);
    const before = sent().length;
    runTimers(timers);
    expect(sent().slice(before)).toEqual([
      stateLine('1', 4, { power: 'OFF' }),
      stateLine('3', 5, { power: 'OFF' }),
    ]);
  });

  it('keeps the pending devices through flaps, and sends each once it is reached', () => {
    const { transport, timers, sent } = changedWhileOffline(['1', '2', '3']);
    const before = sent().length;
    report(transport, ONLINE);
    // Device 1 went; the service goes again before the next step.
    expect(sent().slice(before)).toHaveLength(1);
    report(transport, OFFLINE);
    expect(timers).toHaveLength(0);
    report(transport, ONLINE);
    runTimers(timers);
    expect(
      sent()
        .slice(before)
        .map((line) => line.split(' ')[0]),
    ).toEqual(['state/alice/1', 'state/alice/2', 'state/alice/3']);
  });

  it('defers the reconnect snapshot while the retained record says offline', () => {
    const { session, connect, timers } = setup(account, 'granted', 'now', {
      platformRecord: OFFLINE,
    });
    const node = member('a', '42');
    session.register(node);
    session.recordState('42', { power: 'ON' }, 1);
    const transport = connect();
    runTimers(timers);
    expect(transport.availability).toHaveLength(1);
    expect(states(transport)).toEqual([]);
    expect(node.statuses.at(-1)).toEqual(SERVICE_UNAVAILABLE);
    report(transport, ONLINE);
    runTimers(timers);
    expect(states(transport)).toEqual([stateLine('42', 1, { power: 'ON' })]);
    expect(node.statuses.at(-1)).toEqual(CONNECTED);
  });

  it('releases held state when the record is cleared', () => {
    const { session, transport, timers, sent } = connected(OFFLINE);
    change(session, '2', { power: 'OFF' }, 2);
    report(transport, '');
    runTimers(timers);
    expect(sent().at(-1)).toBe(stateLine('2', 4, { power: 'OFF' }));
    change(session, '3', { power: 'OFF' }, 3);
    expect(sent().at(-1)).toContain('"live-3"');
  });

  it('ignores a malformed record: it changes nothing', () => {
    const { session, transport, timers, sent, log } = connected(OFFLINE);
    const before = sent().length;
    report(transport, '{"schema":1,"status":"maybe"}');
    report(transport, 'not json');
    change(session, '2', { power: 'OFF' }, 2);
    runTimers(timers);
    expect(sent()).toHaveLength(before);
    expect(log.debug).toHaveBeenCalledWith(
      expect.stringContaining("Ignoring the service's availability message"),
    );
  });

  it('sends again what was sent while unknown once the service confirms it is online', () => {
    const { session, transport, timers, sent } = connected('');
    change(session, '1', { power: 'OFF' }, 2);
    expect(sent().at(-1)).toContain('"live-2"');
    report(transport, ONLINE);
    runTimers(timers);
    // The service may not have taken it: it is sent again, and only it.
    expect(sent().at(-1)).toBe(stateLine('1', 4, { power: 'OFF' }));
    expect(sent().at(-2)).toContain('"live-2"');
  });

  it('sends a property sent before an outage and changed during it once the record is cleared', () => {
    const { session, transport, timers, sent } = connected();
    change(session, '1', { power: 'OFF' }, 2);
    expect(sent().at(-1)).toContain('"live-2"');
    report(transport, OFFLINE);
    change(session, '1', { power: 'ON' }, 3);
    // A rollback clears the record: unknown, so state flows again.
    report(transport, '');
    runTimers(timers);
    const last = sent().at(-1) ?? '';
    expect(last).toMatch(/^state\/alice\/1 /u);
    expect(last).not.toContain('"live-3"');
    expect(last).toContain('"state":{"power":"ON"}');
  });

  it('holds windowed updates as they come in, so a window that flushes after the return sends nothing held', () => {
    const { session, transport, timers, random, sent } = connected();
    session.recordState('1', { power: 'OFF' }, 2);
    session.reportState(
      { messageId: 'w-1', endpointId: '1', state: { power: 'OFF' } },
      'lamp',
    );
    // Sent at once; the window stays open for what follows.
    expect(sent().at(-1)).toContain('"w-1"');
    const before = sent().length;
    report(transport, OFFLINE);
    session.reportState(
      { messageId: 'w-2', endpointId: '1', state: { volumeDelta: 5 } },
      'lamp',
    );
    session.recordState('1', { power: 'ON' }, 3);
    session.reportState(
      { messageId: 'w-3', endpointId: '1', state: { power: 'ON' } },
      'lamp',
    );
    random.value = 0.5;
    report(transport, ONLINE);
    // The window flushes first, before the drain's wait is over.
    timers.shift()?.();
    expect(sent()).toHaveLength(before);
    runTimers(timers);
    const after = sent().slice(before);
    expect(after.join('\n')).not.toMatch(/volumeDelta|"w-2"|"w-3"/u);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatch(/^state\/alice\/1 .*"state":\{"power":"ON"\}/u);
  });

  it('drops a change still merging when the hold begins, so it cannot mask a newer held value', () => {
    const { session, transport, timers, random, sent } = connected();
    const window = (id: string, power: string, at: number): void => {
      session.recordState('1', { power }, at);
      session.reportState(
        { messageId: id, endpointId: '1', state: { power } },
        'lamp',
      );
    };
    window('w-1', 'OFF', 2);
    // Merging in the open window when the service goes.
    window('w-2', 'ON', 3);
    const before = sent().length;
    report(transport, OFFLINE);
    // Held: newer than the merged change.
    window('w-3', 'OFF', 4);
    random.value = 0.5;
    report(transport, ONLINE);
    runTimers(timers);
    const after = sent().slice(before);
    expect(after.join('\n')).not.toMatch(/"w-2"|"w-3"/u);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatch(/^state\/alice\/1 .*"state":\{"power":"OFF"\}/u);
  });

  it('never holds command responses', () => {
    const { session, transport } = connected(OFFLINE);
    session.acknowledge({ messageId: 'm-1', endpointId: '1', success: true });
    expect(transport.order.at(-1)).toMatch(/^response\/alice\/1 /u);
  });

  it('shows "Service unavailable" while offline, and logs once when it goes and once when it is back', () => {
    const { session, connect, transport, log, retained } = connected();
    const node = member('late', '1');
    session.register(node);
    report(transport, OFFLINE);
    retained.record = OFFLINE;
    expect(node.statuses.at(-1)).toEqual(SERVICE_UNAVAILABLE);
    // A reconnect that finds it still offline logs nothing new.
    transport.connected = false;
    transport.events.onOffline();
    connect();
    expect(node.statuses.at(-1)).toEqual(SERVICE_UNAVAILABLE);
    report(transport, ONLINE);
    expect(node.statuses.at(-1)).toEqual(CONNECTED);
    const serviceLines = [...log.warn.mock.calls, ...log.info.mock.calls]
      .map(([text]) => String(text))
      .filter((text) => text.startsWith('The service'));
    expect(serviceLines).toEqual([
      expect.stringContaining('The service says it is not available'),
      expect.stringContaining('The service is available again'),
    ]);
    // A node that registers while it is down sees it too.
    report(transport, OFFLINE);
    const later = member('later', '2');
    session.register(later);
    expect(later.statuses).toEqual([SERVICE_UNAVAILABLE]);
  });

  it('holds windowed state too, and keeps publishing its own availability', () => {
    const { session, transport, timers, sent } = connected(OFFLINE);
    const before = sent().length;
    session.recordState('1', { power: 'OFF' }, 2);
    session.reportState(
      { messageId: 'w-1', endpointId: '1', state: { power: 'OFF' } },
      'lamp',
    );
    session.register(member('new', '9'));
    runTimers(timers);
    expect(sent()).toHaveLength(before);
    expect(transport.availability.at(-1)?.payload).toContain('"9"');
  });
});

describe('handledMs', () => {
  it('says how long after the command its answer was sent, and when that is too late', () => {
    const { session, connect, setNow } = setup();
    session.register(member('a'));
    const transport = connect();
    setNow(1000);
    transport.events.onMessage('command/alice/42', bytes(directive('42')));
    setNow(1250);
    expect(
      session.acknowledge({
        messageId: 'm-1',
        endpointId: '42',
        success: true,
      }),
    ).toBeUndefined();
    expect(transport.published.at(-1)).toEqual({
      topic: 'response/alice/42',
      payload: JSON.stringify({
        messageId: 'm-1',
        success: true,
        installId: account.installId,
        handledMs: 250,
      }),
    });
    transport.events.onMessage(
      'command/alice/42',
      bytes({
        directive: {
          header: { name: 'TurnOff', messageId: 'm-2' },
          endpoint: { endpointId: '42' },
          payload: {},
        },
      }),
    );
    setNow(1250 + mqttAdapter.ackTimeoutMs + 1);
    expect(
      session.acknowledge({
        messageId: 'm-2',
        endpointId: '42',
        success: true,
      }),
    ).toBe(mqttAdapter.ackTimeoutMs + 1);
    expect(JSON.parse(transport.published.at(-1)?.payload ?? '')).toMatchObject(
      {
        messageId: 'm-2',
        handledMs: mqttAdapter.ackTimeoutMs + 1,
      },
    );
  });

  /** Nodes for devices 42 and 43, each sent command m-1 at 1000. */
  function twoCommands() {
    const context = setup();
    context.session.register(member('a', '42'));
    context.session.register(member('b', '43'));
    const transport = context.connect();
    context.setNow(1000);
    transport.events.onMessage('command/alice/42', bytes(directive('42')));
    transport.events.onMessage('command/alice/43', bytes(directive('43')));
    return { ...context, transport };
  }

  it('counts for the sidebar: commands routed here, answer times, those not answered in time and reconnects', () => {
    const { session, transport, setNow } = twoCommands();
    // No node here: left for another Node-RED, not counted.
    transport.events.onMessage('command/alice/99', bytes(directive('99')));
    setNow(1100);
    session.acknowledge({ messageId: 'm-1', endpointId: '42', success: true });
    setNow(1100 + mqttAdapter.ackTimeoutMs);
    expect(session.overview().stats).toMatchObject({
      connectedAt: 0,
      reconnects: 0,
      commands: 2,
      unanswered: 1,
      answers: { count: 1, kept: 50, medianMs: 100, slowestMs: 100 },
    });
    // Read again: the command is counted once.
    expect(session.overview().stats.unanswered).toBe(1);
    transport.events.onOffline();
    expect(session.overview().stats).toMatchObject({
      connectedAt: null,
      disconnectedAt: 1100 + mqttAdapter.ackTimeoutMs,
    });
    transport.events.onConnect();
    expect(session.overview().stats.reconnects).toBe(1);
  });

  it('keeps the stats it is given, as across a deploy', () => {
    const stats = createSessionStats({
      now: () => 0,
      after: () => () => undefined,
    });
    stats.routed();
    const session = createAccountSession({
      account,
      adapter: mqttAdapter,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      clock: { now: () => 0, after: () => () => undefined },
      version: '9.9.9',
      newId: () => 'id',
      random: () => 0,
      connectTransport: () => {
        throw new Error('not connected in this test');
      },
      stats,
    });
    expect(session.overview().stats.commands).toBe(1);
  });

  it('times each device of a command with one ID on its own', () => {
    const { session, transport, setNow } = twoCommands();
    setNow(1100);
    session.acknowledge({ messageId: 'm-1', endpointId: '42', success: true });
    setNow(1300);
    session.acknowledge({ messageId: 'm-1', endpointId: '43', success: true });
    const answers = transport.published
      .filter(({ topic }) => topic.startsWith('response/'))
      .map(
        ({ payload }) =>
          (JSON.parse(payload) as { handledMs?: number }).handledMs,
      );
    expect(answers).toEqual([100, 300]);
  });

  it('is left out of an answer to a command it has no record of', () => {
    const { session, connect } = setup();
    session.register(member('a'));
    const transport = connect();
    session.acknowledge({
      messageId: 'unknown',
      endpointId: '42',
      success: true,
    });
    expect(JSON.parse(transport.published.at(-1)?.payload ?? '')).toEqual({
      messageId: 'unknown',
      success: true,
      installId: account.installId,
    });
  });
});
