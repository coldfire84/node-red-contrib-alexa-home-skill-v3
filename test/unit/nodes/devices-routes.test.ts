import { describe, expect, it, vi } from 'vitest';

import { createDeviceStates } from '../../../src/core/state/device-state.js';
import { summariseStates } from '../../../src/core/state/state-summary.js';
import { createSessionStats } from '../../../src/core/session/stats.js';
import { MAX_DEVICE_ROWS } from '../../../src/nodes/devices-overview.js';
import { STATUS_REUSE_MS } from '../../../src/nodes/devices-routes.js';
import { discoveryEndpoint } from '../../fixtures/devices.js';
import type { SendNowResult } from '../../../src/core/session/types.js';
import {
  MAX_IN_FLIGHT,
  registerAdminRoutes,
} from '../../../src/nodes/admin-routes.js';
import {
  JSON_TYPE,
  call,
  fakeRed,
  lists,
  open,
} from '../../helpers/admin-routes.js';

const PASSWORD = 'canary-secret-7f3a';
const READING = 'canary-reading-91c2';
const NOW = 1_767_290_400_000;
const FETCHED_AT = 1_767_290_160_000;
const FAILED_AT = 1_767_290_300_000;
/** The stats a fresh account has. */
const STATS = createSessionStats({
  now: () => 5,
  after: () => () => undefined,
}).read();

/** The list the runtime holds for account 'a', bridge details included. */
const HELD = [
  {
    endpointId: '12',
    friendlyName: 'Porch light',
    displayCategories: ['LIGHT', 'SWITCH'],
    capabilities: ['PowerController', 'BrightnessController'],
    cookie: { room: 'porch' },
    bridge: { state: { brightness: 40 }, reading: READING },
  },
  { endpointId: 13, friendlyName: 'Lock' },
  'not a device',
];

/** An account node with a session whose answers the test sets. */
function account(
  id: string,
  sendNow: SendNowResult = { ok: true, sending: true, devices: 1 },
) {
  const states = createDeviceStates();
  states.recordState('12', { lock: 'UNLOCKED', brightness: 40 }, 100);
  return {
    id,
    type: 'alexa-smart-home-v3-conf',
    password: PASSWORD,
    session: {
      overview: vi.fn(() => ({
        connection: 'connected',
        listCurrent: true,
        sending: false,
        kept: summariseStates(states),
        stats: STATS,
        missing: ['c9'],
      })),
      sendNow: vi.fn(() => sendNow),
      clearKnownState: vi.fn(),
    },
  };
}

function setUp(
  nodes: Record<string, unknown> = { a: account('a') },
  load: (id: string) => Promise<unknown> = () => Promise.resolve(undefined),
  held: unknown = HELD,
) {
  const { red, routes, log } = fakeRed((id) => nodes[id] ?? null);
  const time = { now: NOW };
  const { inFlight } = registerAdminRoutes(
    red,
    {
      ...lists(),
      get: (id) => (id === 'a' ? held : undefined),
      fetchedAt: (id) => (id === 'a' ? FETCHED_AT : undefined),
      failedAt: (id) => (id === 'a' ? FAILED_AT : undefined),
      load,
    },
    () => time.now,
  );
  const route = (name: string) => routes.get(name)?.[1];
  const overview = (id: string) =>
    call(route('GET /alexa-smart-home-v3/overview/:id'), { params: { id } });
  const status = (id: string) =>
    call(route('GET /alexa-smart-home-v3/status/:id'), { params: { id } });
  const post = (
    name: string,
    id: string,
    headers: Record<string, unknown> = { 'content-type': JSON_TYPE },
  ) =>
    call(route(`POST /alexa-smart-home-v3/${name}/:id`), {
      params: { id },
      headers,
      body: {},
    });
  return { overview, status, post, log, inFlight, route, time };
}

describe('Devices sidebar routes', () => {
  it('answers the overview with the whitelisted fields only, and no-store', async () => {
    const { overview, status } = setUp();
    const answer = await overview('a');
    expect(answer).toStrictEqual({
      status: 200,
      headers: { 'cache-control': 'no-store' },
      body: {
        now: NOW,
        connection: 'connected',
        listFetchedAt: FETCHED_AT,
        listFailedAt: FAILED_AT,
        listCurrent: true,
        sending: false,
        deviceCount: 2,
        waiting: 2,
        lastReportAt: 100,
        stats: STATS,
        // By name.
        devices: [
          {
            endpointId: '13',
            name: 'Lock',
            type: '',
            takesCommands: true,
            temperatureScale: null,
          },
          {
            endpointId: '12',
            name: 'Porch light',
            type: 'LIGHT',
            takesCommands: true,
            temperatureScale: null,
          },
        ],
        kept: [
          {
            endpointId: '12',
            properties: ['brightness', 'lock'],
            lastReportAt: 100,
            waiting: 2,
            fromServiceOnly: false,
            values: { brightness: 40, lock: 'UNLOCKED' },
          },
        ],
        missing: ['c9'],
      },
    });
    const text = JSON.stringify(answer);
    for (const canary of [PASSWORD, READING, 'porch']) {
      expect(text).not.toContain(canary);
    }
    // The values go only in the overview, never in the status.
    expect(JSON.stringify(await status('a'))).not.toContain('UNLOCKED');
  });

  it('says which devices take commands, from their capabilities', async () => {
    const { overview } = setUp(undefined, undefined, [
      discoveryEndpoint('1', 'Hall sensor', [
        'TemperatureSensor',
        'HumiditySensor',
      ]),
      discoveryEndpoint('2', 'Thermostat', [
        'ThermostatController',
        'TemperatureSensor',
      ]),
      discoveryEndpoint('3', 'Lamp with sensor', [
        'PowerController',
        'MotionSensor',
      ]),
    ]);
    const body = (await overview('a')).body as {
      devices: { name: string; takesCommands: boolean }[];
    };
    expect(
      body.devices.map(({ name, takesCommands }) => [name, takesCommands]),
    ).toStrictEqual([
      ['Hall sensor', false],
      ['Lamp with sensor', true],
      ['Thermostat', true],
    ]);
  });

  it('answers an overview without a list yet', async () => {
    const { overview } = setUp({ b: account('b') });
    expect((await overview('b')).body).toMatchObject({
      listFetchedAt: null,
      listFailedAt: null,
      deviceCount: 0,
      devices: [],
    });
  });

  it('answers the status: the overview without devices and kept states', async () => {
    const { overview, status } = setUp();
    const full = (await overview('a')).body as Record<string, unknown>;
    const answer = await status('a');
    expect(answer).toStrictEqual({
      status: 200,
      headers: { 'cache-control': 'no-store' },
      body: Object.fromEntries(
        Object.entries(full).filter(
          ([key]) => !['devices', 'kept', 'missing'].includes(key),
        ),
      ),
    });
  });

  it('reuses a status for a short while, and drops it after Send now or Clear', async () => {
    const first = account('a');
    const { status, post, time } = setUp({ a: first });
    await status('a');
    time.now += STATUS_REUSE_MS - 1;
    expect((await status('a')).body).toMatchObject({ now: NOW });
    expect(first.session.overview).toHaveBeenCalledOnce();
    time.now += 1;
    expect((await status('a')).body).toMatchObject({
      now: NOW + STATUS_REUSE_MS,
    });
    for (const action of ['send-now', 'clear']) {
      await post(action, 'a');
      await status('a');
    }
    expect(first.session.overview).toHaveBeenCalledTimes(4);
  });

  it(`lists at most ${String(MAX_DEVICE_ROWS)} devices, by name, and counts them all`, async () => {
    const many = Array.from({ length: MAX_DEVICE_ROWS + 2 }, (_, index) => ({
      endpointId: String(index),
      friendlyName: `Device ${String(MAX_DEVICE_ROWS + 2 - index)}`,
    }));
    const { overview } = setUp(undefined, undefined, many);
    const body = (await overview('a')).body as {
      deviceCount: number;
      devices: { name: string }[];
    };
    expect(body.deviceCount).toBe(MAX_DEVICE_ROWS + 2);
    expect(body.devices).toHaveLength(MAX_DEVICE_ROWS);
    expect(body.devices[0]?.name).toBe('Device 1');
    // Missing nodes come from the runtime's check of the whole list.
    expect(body).toMatchObject({ missing: ['c9'] });
  });

  it.each([
    ['an unknown ID', 'nobody'],
    ['a node that is not an account', 'inject'],
  ])('answers 404 with no body for %s', async (_name, id) => {
    const { overview, post } = setUp({
      a: account('a'),
      inject: { id: 'inject', type: 'inject' },
    });
    for (const answer of [
      await overview(id),
      await post('send-now', id),
      await post('clear', id),
    ]) {
      expect(answer).toMatchObject({ status: 404, body: undefined });
    }
  });

  it('sends now for the named account only, and says how many devices', async () => {
    const first = account('a');
    const second = account('b');
    const { post } = setUp({ a: first, b: second });
    expect(await post('send-now', 'a')).toStrictEqual({
      status: 200,
      headers: { 'cache-control': 'no-store' },
      body: { sending: true, devices: 1 },
    });
    expect(first.session.sendNow).toHaveBeenCalledOnce();
    expect(second.session.sendNow).not.toHaveBeenCalled();
  });

  it.each([
    [{ ok: false, reason: 'not-connected' }, { reason: 'not-connected' }],
    [
      { ok: false, reason: 'service-unavailable' },
      { reason: 'service-unavailable' },
    ],
    [
      { ok: false, reason: 'too-soon', retryInMs: 20_000 },
      { reason: 'too-soon', retryInMs: 20_000 },
    ],
  ] as const)('answers 409 when it cannot send: %j', async (result, body) => {
    const { post } = setUp({ a: account('a', result) });
    expect(await post('send-now', 'a')).toStrictEqual({
      status: 409,
      headers: { 'cache-control': 'no-store' },
      body,
    });
  });

  it('clears the named account only, with 204', async () => {
    const first = account('a');
    const second = account('b');
    const { post } = setUp({ a: first, b: second });
    expect(await post('clear', 'a')).toStrictEqual({
      status: 204,
      headers: { 'cache-control': 'no-store' },
      body: undefined,
    });
    expect(first.session.clearKnownState).toHaveBeenCalledOnce();
    expect(second.session.clearKnownState).not.toHaveBeenCalled();
  });

  it.each([
    ['no content type', {}],
    ['a form', { 'content-type': 'application/x-www-form-urlencoded' }],
  ])(
    'takes JSON only: refuses %s with 415, changing nothing',
    async (_name, headers) => {
      const first = account('a');
      const { post } = setUp({ a: first });
      for (const name of ['send-now', 'clear']) {
        expect((await post(name, 'a', headers)).status).toBe(415);
      }
      expect(first.session.sendNow).not.toHaveBeenCalled();
      expect(first.session.clearKnownState).not.toHaveBeenCalled();
    },
  );

  it('answers 500 with a coded error when the session throws', async () => {
    const first = account('a');
    first.session.overview.mockImplementation(() => {
      throw new Error('broken');
    });
    const { overview, log } = setUp({ a: first });
    expect((await overview('a')).status).toBe(500);
    expect(log.error).toHaveBeenCalledWith('[admin-route] broken');
  });

  it('shares the cap on requests in flight with the other routes', async () => {
    const { route, inFlight, overview, post } = setUp(
      { a: account('a') },
      () => new Promise<unknown>(() => undefined),
    );
    for (let index = 0; index < MAX_IN_FLIGHT; index += 1) {
      open(route('GET /alexa-smart-home-v3/devices/:id'), {
        params: { id: 'a' },
      });
    }
    expect(inFlight()).toBe(MAX_IN_FLIGHT);
    expect((await overview('a')).status).toBe(429);
    expect((await post('send-now', 'a')).status).toBe(429);
    expect((await post('clear', 'a')).status).toBe(429);
  });
});
