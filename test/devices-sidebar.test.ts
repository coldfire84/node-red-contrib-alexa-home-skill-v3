/**
 * The Devices sidebar's pure parts (src/editor/devices-sidebar/), run
 * from the built script as Node-RED serves it, and static checks on the
 * script and its locale file.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import sidebarParts from '../scripts/lib/sidebar-parts.json';
import { WRITE_PERMISSION } from '../src/nodes/admin-routes.js';
import { CHANGED_TOPIC } from '../src/nodes/config-node.js';

import { packageDir } from './harness.js';

const built = readFileSync(
  path.join(packageDir, 'resources', 'devices-sidebar.js'),
  'utf8',
);
const partsDir = path.join(packageDir, 'src', 'editor', 'devices-sidebar');
const parts = sidebarParts.map((name) => ({
  name,
  text: readFileSync(path.join(partsDir, `${name}.ts`), 'utf8'),
}));
const source = parts.map((part) => part.text).join('\n');
/** The most lines in one part. */
const MAX_PART_LINES = 400;
const localeText = readFileSync(
  path.join(packageDir, 'locales', 'en-US', 'alexa.json'),
  'utf8',
);
const locale = JSON.parse(localeText) as { devices: Record<string, unknown> };

interface Phrase {
  key: string;
  options?: Record<string, unknown>;
}

interface NodeRef {
  id: string;
  name: string;
}

interface Usage {
  commands: Map<string, NodeRef[]>;
  states: Map<string, NodeRef[]>;
  hasMessageDevice: boolean;
}

interface Row {
  id: string;
  mark: string;
  reason?: Phrase;
  isOnBridge: boolean;
  device: { name: string };
}

interface Model {
  usageOf(nodes: readonly object[], accountId: string): Usage;
  missingNodes(usage: Usage, missing: readonly string[]): NodeRef[];
  rowOf(device: object, usage: Usage, kept: object | undefined): Row;
  rowsOf(overview: object, usage: Usage): { onBridge: Row[]; elsewhere: Row[] };
  agePhrase(now: number, then: number): Phrase;
  durationPhrase(ms: number): Phrase;
  msPhrase(ms: number): Phrase;
  clockTime(now: number, then: number, browserNow: number): string;
  connectionLine(status: object): {
    mark: string;
    main: Phrase;
    extra?: Phrase;
  };
  secondLine(status: object): Phrase;
  detailLines(
    status: object,
    here: number,
    browserNow: number,
  ): { label: string; value: string }[];
  answerPhrases(stats: object): { value: Phrase; note: Phrase };
  needsRows(shown: object | undefined, status: object): boolean;
  nextDelay(failures: number): number;
  stateText(row: object): string | undefined;
  manageUrl(host: unknown): string | undefined;
  failurePhrase(xhr: { status: number }): Phrase;
  sendPhrase(answer: object): Phrase;
  createRequests(): { next(): number; isLatest(request: number): boolean };
  createLive(options: LiveOptions): {
    open(): void;
    switched(): void;
    sync(): void;
    stop(): void;
  };
  aged(reading: { now: number }, elapsedMs: number): { now: number };
}

type Outcome = 'done' | 'retry' | 'refused';
type Callback = (topic: string, data: unknown) => void;

interface LiveOptions {
  comms: {
    subscribe(topic: string, callback: Callback): void;
    unsubscribe(topic: string, callback: Callback): void;
    on(event: string, handler: () => void): void;
    off(event: string, handler: () => void): void;
  };
  isShown(): boolean;
  accountId(): string;
  read(kind: string, done: (outcome: Outcome) => void): void;
  after(ms: number, run: () => void): () => void;
  retryDelay(): number;
  tick(): void;
}

/** Looks a key up in the locale file, as i18next would (no plurals). */
function lookUp(key: string): string {
  const prefix = 'node-red-contrib-alexa-smart-home/alexa:devices.';
  let found: unknown = locale.devices;
  for (const part of key.slice(prefix.length).split('.')) {
    found = (found as Record<string, unknown>)[part];
  }
  return typeof found === 'string' ? found : key;
}

const asString = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

/** Runs the built script against a fake RED; answers the sidebar's model. */
function loadModel(): Model {
  const window = {} as { alexaSmartHomeV3Devices?: { model: Model } };
  const RED = {
    _: (key: string, options?: Record<string, unknown>) => {
      const found = lookUp(key);
      if (found === key) return asString(options?.defaultValue) || key;
      return found.replace(/__(\w+)__/gu, (_match, name: string) =>
        asString(options?.[name]),
      );
    },
  };
  // eslint-disable-next-line sonarjs/code-eval -- runs our own build output, not input
  runInNewContext(built, { window, RED, URL, Intl });
  const model = window.alexaSmartHomeV3Devices?.model;
  if (model === undefined) throw new Error('the sidebar set no model');
  // Answers made in the script's context, cloned into this one so that
  // toStrictEqual compares values, not contexts.
  const wrapped = Object.fromEntries(
    Object.entries(model).map(
      ([name, fn]: [string, (...args: unknown[]) => unknown]) => [
        name,
        name === 'createRequests' || name === 'createLive'
          ? fn
          : (...args: unknown[]) => structuredClone(fn(...args)),
      ],
    ),
  );
  return wrapped as unknown as Model;
}

const model = loadModel();
const ACCOUNT = 'acc-1';
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const command = (id: string, device: unknown, name = '') => ({
  id,
  type: 'alexa-smart-home-v3',
  conf: ACCOUNT,
  device,
  name,
});
const state = (id: string, device: unknown, extra = {}) => ({
  id,
  type: 'alexa-smart-home-v3-state',
  conf: ACCOUNT,
  device,
  ...extra,
});

describe('which nodes use which device', () => {
  it('groups command and state nodes of the account by device', () => {
    const usage = model.usageOf(
      [
        command('c1', '7', 'Lamp'),
        command('c2', 7),
        state('s1', '007'),
        { ...command('c3', '7'), conf: 'other-account' },
        { id: 'r1', type: 'alexa-smart-home-v3-resp', conf: ACCOUNT },
      ],
      ACCOUNT,
    );
    expect(usage.commands.get('7')).toStrictEqual([
      { id: 'c1', name: 'Lamp' },
      { id: 'c2', name: '7' },
    ]);
    expect(usage.states.get('7')).toStrictEqual([{ id: 's1', name: '7' }]);
    expect(usage.hasMessageDevice).toBe(false);
  });

  it('notes a state node that takes its device from each message', () => {
    const usage = model.usageOf(
      [state('s1', '', { deviceFromMessage: true })],
      ACCOUNT,
    );
    expect(usage.hasMessageDevice).toBe(true);
    expect(usage.states.size).toBe(0);
  });
});

describe('nodes whose device is not on the account', () => {
  const usage = model.usageOf(
    [
      command('c1', '1', 'Lamp'),
      command('c2', '9', 'Porch'),
      state('s1', '8', { name: 'Attic' }),
    ],
    ACCOUNT,
  );
  it('lists the nodes the runtime found missing, by name', () => {
    expect(model.missingNodes(usage, ['c2', 's1'])).toStrictEqual([
      { id: 's1', name: 'Attic' },
      { id: 'c2', name: 'Porch' },
    ]);
  });

  it('lists none when the runtime found none, whatever the rows', () => {
    expect(model.missingNodes(usage, [])).toStrictEqual([]);
  });

  it('skips a node the editor no longer has', () => {
    expect(model.missingNodes(usage, ['gone'])).toStrictEqual([]);
  });
});

const NOW = 1_000_000_000;
const kept = (endpointId: string, extra = {}) => ({
  endpointId,
  properties: ['power'],
  lastReportAt: NOW - MINUTE_MS,
  waiting: 0,
  fromServiceOnly: false,
  values: { power: 'ON' },
  ...extra,
});
const device = (
  endpointId: string,
  name: string,
  type = 'LIGHT',
  takesCommands = true,
) => ({
  endpointId,
  name,
  type,
  takesCommands,
  temperatureScale: null,
});

/** The editor smoke's fixture: 6 devices here, 3 elsewhere, 1 problem. */
const FIXTURE = {
  usage: model.usageOf(
    [
      command('c1', '1'),
      state('s1', '1'),
      command('c2', '2'),
      command('c3', '3'),
      state('s3', '3'),
      state('s5', '5'),
      state('sm', '', { deviceFromMessage: true }),
      command('c8', '8'),
      state('s8', '8'),
      command('c12', '12', 'Porch light'),
    ],
    ACCOUNT,
  ),
  overview: {
    now: NOW,
    listCurrent: true,
    devices: [
      device('1', 'Living room lamp'),
      device('2', 'Kitchen spots'),
      device('3', 'Hall thermostat', 'THERMOSTAT'),
      device('4', 'Office sensor', 'TEMPERATURE_SENSOR'),
      device('5', 'Front door', 'SMARTLOCK'),
      device('6', 'Garden plug', 'SMARTPLUG'),
      device('7', 'Lounge TV', 'TV'),
      device('8', 'Attic thermostat', 'THERMOSTAT'),
      device('9', 'Attic light'),
    ],
    kept: [
      kept('1', { waiting: 2 }),
      kept('2', { fromServiceOnly: true, lastReportAt: null }),
      kept('3'),
      kept('4'),
      kept('8'),
    ],
    missing: ['c12'],
  },
};

describe('the rows', () => {
  const rows = model.rowsOf(FIXTURE.overview, FIXTURE.usage);

  it('puts devices with a node or a report here first, each list by name', () => {
    expect(rows.onBridge.map((row) => row.device.name)).toStrictEqual([
      'Attic thermostat',
      'Front door',
      'Hall thermostat',
      'Kitchen spots',
      'Living room lamp',
      'Office sensor',
    ]);
    expect(rows.elsewhere.map((row) => row.device.name)).toStrictEqual([
      'Attic light',
      'Garden plug',
      'Lounge TV',
    ]);
  });

  it('gives each mark one meaning, with the reason in words', () => {
    expect(
      rows.onBridge.map(({ device: { name }, mark, reason }) => [
        name,
        mark,
        reason?.key,
      ]),
    ).toStrictEqual([
      ['Attic thermostat', 'ok', undefined],
      ['Front door', 'warn', 'reason.noCommandNode'],
      ['Hall thermostat', 'ok', undefined],
      // The service's values only: not reported since Node-RED started.
      ['Kitchen spots', 'none', undefined],
      // Values waiting to be sent are not a problem.
      ['Living room lamp', 'ok', undefined],
      // Reported through a state node set by message.
      ['Office sensor', 'ok', undefined],
    ]);
  });

  it('counts one problem device and one node with a missing device', () => {
    const problems = rows.onBridge.filter(({ mark }) => mark === 'warn');
    const missing = model.missingNodes(FIXTURE.usage, FIXTURE.overview.missing);
    expect(problems).toHaveLength(1);
    expect(missing).toStrictEqual([{ id: 'c12', name: 'Porch light' }]);
  });

  it.each([
    ['a sensor that only reports', false, ['ok', undefined]],
    ['a thermostat', true, ['warn', 'reason.noCommandNode']],
    ['a light with a motion sensor', true, ['warn', 'reason.noCommandNode']],
  ])(
    'with a state node and no command node, %s is marked %j',
    (_name, takesCommands, expected) => {
      const usage = model.usageOf([state('s1', '1')], ACCOUNT);
      const row = model.rowOf(
        device('1', 'Device', 'LIGHT', takesCommands),
        usage,
        kept('1'),
      );
      expect([row.mark, row.reason?.key]).toStrictEqual(expected);
    },
  );

  it('matches every spelling of a device ID', () => {
    const usage = model.usageOf([command('c1', '007')], ACCOUNT);
    expect(model.rowOf(device('7', 'Lamp'), usage, undefined)).toMatchObject({
      id: '7',
      isOnBridge: true,
    });
  });
});

describe('ages, durations and times', () => {
  it.each([
    [0, { key: 'age.now' }],
    [4 * MINUTE_MS, { key: 'age.minutes', options: { count: 4 } }],
    [2 * HOUR_MS + MINUTE_MS, { key: 'age.hours', options: { count: 2 } }],
    [50 * HOUR_MS, { key: 'age.days', options: { count: 2 } }],
    [-MINUTE_MS, { key: 'age.now' }],
  ])('words an age of %i ms', (age, expected) => {
    expect(model.agePhrase(NOW, NOW - age)).toStrictEqual(expected);
  });

  it.each([
    [30_000, { key: 'duration.short' }],
    [12 * MINUTE_MS, { key: 'duration.minutes', options: { count: 12 } }],
    [3 * HOUR_MS, { key: 'duration.hours', options: { count: 3 } }],
  ])('words a duration of %i ms', (ms, expected) => {
    expect(model.durationPhrase(ms)).toStrictEqual(expected);
  });

  it.each([
    [120, { key: 'duration.ms', options: { count: 120 } }],
    [1840, { key: 'duration.seconds', options: { count: '1.8' } }],
  ])('words an answer time of %i ms', (ms, expected) => {
    expect(model.msPhrase(ms)).toStrictEqual(expected);
  });

  it('gives a server time on the browser clock, from its age only', () => {
    const browserNow = new Date(2026, 0, 1, 12, 0).getTime();
    const time = model.clockTime(NOW, NOW - 2 * HOUR_MS, browserNow);
    expect(time).toBe(
      new Date(browserNow - 2 * HOUR_MS).toLocaleString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    );
    expect(model.clockTime(NOW, NOW - 30 * HOUR_MS, browserNow)).toContain(
      'Dec',
    );
  });
});

const STATS = {
  since: NOW - 3 * HOUR_MS,
  connectedAt: NOW - 3 * HOUR_MS,
  disconnectedAt: null,
  reconnects: 2,
  commands: 14,
  unanswered: 1,
  answers: { count: 12, kept: 50, medianMs: 120, slowestMs: 1800 },
};
const STATUS = {
  now: NOW,
  connection: 'connected',
  listFetchedAt: NOW - 4 * MINUTE_MS,
  listFailedAt: null,
  listCurrent: true,
  sending: false,
  deviceCount: 9,
  waiting: 2,
  lastReportAt: NOW - MINUTE_MS,
  stats: STATS,
};

describe('the summary', () => {
  it('says how long it has been connected, the service and the commands', () => {
    expect(model.connectionLine(STATUS)).toStrictEqual({
      mark: 'ok',
      main: {
        key: 'summary.connectedFor',
        options: { duration: '3 h' },
      },
      extra: { key: 'summary.available' },
    });
    expect(model.secondLine(STATUS)).toStrictEqual({
      key: 'summary.commands',
      options: { count: 14 },
    });
  });

  it.each([
    ['service-unavailable', 'warn', 'summary.connectedFor'],
    ['disconnected', 'err', 'summary.offlineForNow'],
    ['refused', 'err', 'summary.refused'],
    ['not-set', 'err', 'summary.not-set'],
    ['connecting', 'none', 'summary.connecting'],
  ])('marks %s as %s', (connection, mark, key) => {
    const status = {
      ...STATUS,
      connection,
      stats:
        connection === 'service-unavailable'
          ? STATS
          : { ...STATS, connectedAt: null },
    };
    expect(model.connectionLine(status)).toMatchObject({ mark, main: { key } });
  });

  it('says how long it has been offline, and how old the list is', () => {
    const status = {
      ...STATUS,
      connection: 'disconnected',
      stats: {
        ...STATS,
        connectedAt: null,
        disconnectedAt: NOW - 12 * MINUTE_MS,
      },
    };
    expect(model.connectionLine(status).main).toStrictEqual({
      key: 'summary.offlineFor',
      options: { duration: '12 min' },
    });
    expect(model.secondLine(status)).toStrictEqual({
      key: 'summary.listFrom',
      options: { age: '4 min ago' },
    });
    expect(model.secondLine({ ...status, listFetchedAt: null })).toStrictEqual({
      key: 'summary.noList',
    });
  });

  it('lists the details, with what the answer times cover', () => {
    const lines = model.detailLines(STATUS, 6, NOW);
    expect(lines.map(({ label }) => label)).toStrictEqual([
      'Connected since',
      'Reconnects',
      'Device list',
      'Devices',
      'Commands',
      'Answer time',
      'No answer in time',
      'Updates waiting',
      'Node-RED started',
    ]);
    expect(lines.slice(1, 8).map(({ value }) => value)).toStrictEqual([
      '2 since start',
      'fetched 4 min ago',
      '9 on the account, 6 here',
      '14 since start',
      '120 ms median, 1.8 s slowest',
      '1',
      '2',
    ]);
    expect(model.answerPhrases(STATS).note).toStrictEqual({
      key: 'details.noteSoFar',
      options: { count: 12 },
    });
  });

  it('says when no command has been answered yet, and a failed list fetch', () => {
    expect(model.answerPhrases({ ...STATS, answers: null })).toStrictEqual({
      value: { key: 'details.noAnswers' },
      note: { key: 'details.note' },
    });
    expect(
      model.answerPhrases({
        ...STATS,
        answers: { count: 50, kept: 50, medianMs: 1, slowestMs: 2 },
      }).note,
    ).toStrictEqual({ key: 'details.note' });
    const failed = { ...STATUS, listFailedAt: NOW - 2 * MINUTE_MS };
    expect(model.detailLines(failed, 0, NOW)[2]?.value).toBe(
      'refresh failed 2 min ago',
    );
  });
});

describe('when to read again', () => {
  const shown = { ...STATUS, devices: [], kept: [] };

  it('reads the devices again only when the status shows a change', () => {
    expect(model.needsRows(undefined, STATUS)).toBe(true);
    expect(model.needsRows(shown, STATUS)).toBe(false);
    expect(model.needsRows(shown, { ...STATUS, now: NOW + 30_000 })).toBe(
      false,
    );
    for (const change of [
      { listFetchedAt: NOW },
      { listCurrent: false },
      { deviceCount: 10 },
      { lastReportAt: NOW },
      { waiting: 0 },
    ]) {
      expect(model.needsRows(shown, { ...STATUS, ...change })).toBe(true);
    }
  });

  it('tries a failed read again after 5 s, twice as long after each failure in a row, up to 5 min', () => {
    expect(
      [0, 1, 2, 3, 9].map((failures) => model.nextDelay(failures)),
    ).toStrictEqual([5000, 5000, 10_000, 20_000, 300_000]);
  });
});

/** Node-RED's comms as the editors see it: one runtime, many editors. */
function fakeComms() {
  const subscribers = new Map<string, Set<Callback>>();
  const connectHandlers = new Set<() => void>();
  return {
    subscribers,
    port: {
      subscribe(topic: string, callback: Callback) {
        const set = subscribers.get(topic) ?? new Set<Callback>();
        set.add(callback);
        subscribers.set(topic, set);
      },
      unsubscribe(topic: string, callback: Callback) {
        subscribers.get(topic)?.delete(callback);
        if (subscribers.get(topic)?.size === 0) subscribers.delete(topic);
      },
      on: (_event: string, handler: () => void) => connectHandlers.add(handler),
      off: (_event: string, handler: () => void) =>
        connectHandlers.delete(handler),
    },
    publish(topic: string, data: unknown) {
      for (const callback of subscribers.get(topic) ?? [])
        callback(topic, data);
    },
    reconnect() {
      for (const handler of connectHandlers) handler();
    },
  };
}

/** One editor's sidebar reads, with its reads and timers held. */
function liveSidebar(comms: ReturnType<typeof fakeComms>) {
  const reads: { kind: string; done: (outcome: Outcome) => void }[] = [];
  const timers: { ms: number; run: () => void }[] = [];
  const shown = { isShown: true, accountId: ACCOUNT, ticks: 0 };
  const live = model.createLive({
    comms: comms.port,
    isShown: () => shown.isShown,
    accountId: () => shown.accountId,
    read: (kind, done) => reads.push({ kind, done }),
    after: (ms, run) => {
      const timer = { ms, run };
      timers.push(timer);
      return () => {
        timers.splice(timers.indexOf(timer), 1);
      };
    },
    retryDelay: () => 5000,
    tick: () => {
      shown.ticks += 1;
    },
  });
  /** Ends the reads so far, each with `outcome`. */
  const finish = (outcome: Outcome = 'done'): string[] =>
    reads.splice(0).map(({ kind, done }) => {
      done(outcome);
      return kind;
    });
  return { live, reads, timers, shown, finish };
}

const TOPIC = `alexa-smart-home/changed/${ACCOUNT}`;

describe('keeping the open sidebar current', () => {
  it('reads once on opening, and on each signal while shown, never on a timer', () => {
    const comms = fakeComms();
    const { live, reads, timers, finish } = liveSidebar(comms);
    live.open();
    expect(finish()).toStrictEqual(['list']);
    comms.publish(TOPIC, { what: 'status' });
    expect(finish()).toStrictEqual(['status']);
    comms.publish(`alexa-smart-home/changed/other`, { what: 'list' });
    expect(reads).toHaveLength(0);
    // The one timer is the clock that moves the ages on; it reads nothing.
    expect(timers.map(({ ms }) => ms)).toStrictEqual([MINUTE_MS]);
    timers[0]?.run();
    expect(reads).toHaveLength(0);
  });

  it('reads in each open editor', () => {
    const comms = fakeComms();
    const first = liveSidebar(comms);
    const second = liveSidebar(comms);
    first.live.open();
    second.live.open();
    first.finish();
    second.finish();
    comms.publish(TOPIC, { what: 'list' });
    expect([first.finish(), second.finish()]).toStrictEqual([
      ['list'],
      ['list'],
    ]);
  });

  it('reads again after the editor reconnects', () => {
    const comms = fakeComms();
    const { live, finish } = liveSidebar(comms);
    live.open();
    finish();
    comms.reconnect();
    expect(finish()).toStrictEqual(['list']);
  });

  it('subscribes only while shown, and lets go when hidden or stopped', () => {
    const comms = fakeComms();
    const { live, shown, reads, timers, finish } = liveSidebar(comms);
    live.open();
    finish();
    expect(comms.subscribers.get(TOPIC)?.size).toBe(1);
    live.open();
    expect(comms.subscribers.get(TOPIC)?.size).toBe(1);
    finish();
    shown.isShown = false;
    comms.publish(TOPIC, { what: 'status' });
    expect(reads).toHaveLength(0);
    expect(comms.subscribers.size).toBe(0);
    expect(timers).toHaveLength(0);
    shown.isShown = true;
    live.open();
    finish();
    live.stop();
    comms.reconnect();
    expect([comms.subscribers.size, timers.length, reads.length]).toStrictEqual(
      [0, 0, 0],
    );
  });

  it('runs one read at a time, with one waiting, a list over a status', () => {
    const comms = fakeComms();
    const { live, finish } = liveSidebar(comms);
    live.open();
    comms.publish(TOPIC, { what: 'status' });
    comms.publish(TOPIC, { what: 'list' });
    comms.publish(TOPIC, { what: 'status' });
    expect(finish()).toStrictEqual(['list']);
    expect(finish()).toStrictEqual(['list']);
    expect(finish()).toStrictEqual([]);
  });

  it('drops what the account it left still had running or waiting', () => {
    const comms = fakeComms();
    const { live, shown, reads, finish } = liveSidebar(comms);
    live.open();
    comms.publish(TOPIC, { what: 'status' });
    const [stale] = reads.splice(0);
    shown.accountId = 'acc-2';
    live.switched();
    expect(comms.subscribers.has(TOPIC)).toBe(false);
    expect(comms.subscribers.has('alexa-smart-home/changed/acc-2')).toBe(true);
    stale?.done('done');
    expect(finish()).toStrictEqual(['list']);
    expect(finish()).toStrictEqual([]);
  });

  it('tries a failed read again after the wait, keeping what came meanwhile', () => {
    const comms = fakeComms();
    const { live, reads, timers, finish } = liveSidebar(comms);
    live.open();
    finish('retry');
    comms.publish(TOPIC, { what: 'status' });
    expect(reads).toHaveLength(0);
    const retry = timers.find(({ ms }) => ms === 5000);
    retry?.run();
    expect(finish()).toStrictEqual(['list']);
    expect(finish()).toStrictEqual([]);
  });

  it('does not try a refused read again until the next signal', () => {
    const comms = fakeComms();
    const { live, reads, timers, finish } = liveSidebar(comms);
    live.open();
    finish('refused');
    expect(timers.map(({ ms }) => ms)).toStrictEqual([MINUTE_MS]);
    expect(reads).toHaveLength(0);
    comms.publish(TOPIC, { what: 'status' });
    expect(finish()).toStrictEqual(['status']);
  });

  it('moves the ages on by the time passed, never back', () => {
    expect(model.aged({ now: 1000 }, 500)).toStrictEqual({ now: 1500 });
    expect(model.aged({ now: 1000 }, -500)).toStrictEqual({ now: 1000 });
  });
});

describe('the state line', () => {
  const rowWith = (
    values: Record<string, unknown>,
    { fromServiceOnly = false, temperatureScale = 'CELSIUS' } = {},
  ) => ({
    device: { ...device('1', 'Device'), temperatureScale },
    kept: kept('1', { values, fromServiceOnly }),
  });

  it.each([
    [{ power: 'ON', brightness: 80 }, 'On · 80 %'],
    [{ power: 'OFF' }, 'Off'],
    [
      { temperature: 21.46, thermostatMode: 'HEAT', thermostatSetPoint: 20 },
      '21.5 °C · Heat to 20 °C',
    ],
    [{ thermostatSetPoint: 20 }, 'Set to 20 °C'],
    [{ lock: 'LOCKED' }, 'Locked'],
    [{ contact: 'NOT_DETECTED' }, 'Open'],
    [{ motion: 'DETECTED' }, 'Motion'],
    [{ humidity: 45 }, '45 % humidity'],
    [{ power: 'ON', colorHue: 230, colorSaturation: 1 }, 'On · Blue'],
    [{ colorHue: 230, colorSaturation: 0.02 }, 'White'],
    [{ colorTemperature: 2700 }, '2700 K'],
    [{ mute: true, volume: 20, input: 'HDMI 1' }, 'Muted · Volume 20 · HDMI 1'],
    [{ thermostatMode: 'SOMETHING_NEW' }, 'SOMETHING_NEW'],
  ])('words %j as %s', (values, expected) => {
    expect(model.stateText(rowWith(values))).toBe(expected);
  });

  it('uses the device scale, and says when the values are the service’s', () => {
    expect(
      model.stateText(
        rowWith(
          { temperature: 70 },
          {
            fromServiceOnly: true,
            temperatureScale: 'FAHRENHEIT',
          },
        ),
      ),
    ).toBe('70 °F · from the service');
  });

  it('says nothing when nothing is known', () => {
    expect(model.stateText(rowWith({}))).toBeUndefined();
    expect(
      model.stateText({ device: device('1', 'Device'), kept: undefined }),
    ).toBeUndefined();
  });
});

describe('the Manage devices link', () => {
  it.each([
    ['red.example.com', 'https://red.example.com/devices'],
    ['https://red.example.com/some/path', 'https://red.example.com/devices'],
    ['https://red.example.com:8443', 'https://red.example.com:8443/devices'],
  ])('points %s at its devices page', (host, expected) => {
    expect(model.manageUrl(host)).toBe(expected);
  });

  it.each([
    [''],
    [undefined],
    ['http://red.example.com'],
    ['https://user:secret@red.example.com'],
    ['javascript:alert(1)'],
    ['https://'],
  ])('shows no link for %s', (host) => {
    expect(model.manageUrl(host)).toBeUndefined();
  });
});

describe('what the answers mean', () => {
  it.each([
    [404, 'notice.undeployed'],
    [429, 'notice.busy'],
    [403, 'notice.readOnly'],
    [500, 'notice.failed'],
  ])('words a %i', (status, key) => {
    expect(model.failurePhrase({ status })).toStrictEqual({ key });
  });

  it.each([
    [
      { sending: true, devices: 7 },
      { key: 'notice.sending', options: { count: 7 } },
    ],
    [{ sending: false, devices: 0 }, { key: 'notice.nothingToSend' }],
    [
      { reason: 'too-soon', retryInMs: 19_200 },
      { key: 'notice.tooSoon', options: { seconds: 20 } },
    ],
    [{ reason: 'not-connected' }, { key: 'notice.notConnected' }],
    [{ reason: 'service-unavailable' }, { key: 'notice.serviceUnavailable' }],
  ])('words the Send now answer %j', (answer, expected) => {
    expect(model.sendPhrase(answer)).toStrictEqual(expected);
  });

  it('drops the answers to earlier requests', () => {
    const requests = model.createRequests();
    const first = requests.next();
    const second = requests.next();
    expect([requests.isLatest(first), requests.isLatest(second)]).toStrictEqual(
      [false, true],
    );
  });
});

describe('the sidebar script and its text', () => {
  it('has a text for every key it uses', () => {
    const keys = [...source.matchAll(/(?:\btr\(|key: )'([\w.-]+)'/gu)].map(
      (match) => match[1] ?? '',
    );
    const missing = keys.filter((key) =>
      lookUp(`node-red-contrib-alexa-smart-home/alexa:devices.${key}`).includes(
        ':devices.',
      ),
    );
    expect(keys.length).toBeGreaterThan(20);
    expect(missing).toStrictEqual([]);
  });

  it('has a text for every connection word the summary can show', () => {
    const words = locale.devices as Record<string, Record<string, string>>;
    for (const word of ['refused', 'not-set', 'connecting']) {
      expect(words.summary?.[word]).toBeDefined();
    }
  });

  it('puts text into the page only with .text(), never as HTML', () => {
    expect(source).not.toMatch(/\.html\(|innerHTML|\.append\(\s*`/u);
    expect(source).not.toMatch(/console\.\w+\(/u);
  });

  it('undoes everything it adds when the account node type goes', () => {
    expect(source).toContain('RED.sidebar.removeTab(SIDEBAR_ID)');
    expect(source).toContain('RED.actions.remove(ACTION_SHOW)');
    expect(source).toContain("RED.events.off('deploy', added.onDeploy)");
    expect(source).toContain(
      "RED.events.off('sidebar:resize', added.onResize)",
    );
    expect(source).toContain('added.stop()');
    expect(source).toContain('window.clearTimeout(timer)');
  });

  it('gives every icon button a name, and every disclosure its state', () => {
    expect(source).toMatch(/'aria-label': name/u);
    expect(source).toMatch(
      /'aria-expanded': String\(isOpen\),\s+'aria-controls': id/u,
    );
    expect(source).toContain("'aria-pressed': String(isOn)");
    expect(source).toContain("role: 'group'");
  });

  it('greys Send now and Clear for a user without the write permission the routes ask for', () => {
    expect(source).toContain(`const WRITE_PERMISSION = '${WRITE_PERMISSION}';`);
  });

  it('listens on the topic the account node signals on', () => {
    expect(source).toContain(`const CHANGED_TOPIC = '${CHANGED_TOPIC}';`);
  });

  it('joins every part, each small, inside one function', () => {
    expect(built.startsWith('(() => {\n"use strict";\n')).toBe(true);
    expect(built.endsWith('\n})();\n')).toBe(true);
    const files = readdirSync(partsDir).map((file) =>
      file.replace(/\.ts$/u, ''),
    );
    const byText = (left: string, right: string): number =>
      left.localeCompare(right);
    expect(files.toSorted(byText)).toStrictEqual(sidebarParts.toSorted(byText));
    for (const part of parts) {
      expect(part.text.split('\n').length, part.name).toBeLessThanOrEqual(
        MAX_PART_LINES,
      );
    }
  });

  it('uses every name a part declares at its top level', () => {
    const declared = [
      ...source.matchAll(
        /^(?:const|let|function|interface|type) ([A-Za-z_]\w*)/gmu,
      ),
    ].map((match) => match[1] ?? '');
    const unused = declared.filter(
      (name) =>
        [...source.matchAll(new RegExp(`\\b${name}\\b`, 'gu'))].length < 2,
    );
    expect(declared.length).toBeGreaterThan(50);
    expect(unused).toStrictEqual([]);
  });

  it('sends Send now and Clear as JSON POSTs', () => {
    expect(source).toMatch(
      /type: 'POST',\s+contentType: 'application\/json',\s+data: '\{\}'/u,
    );
  });
});
