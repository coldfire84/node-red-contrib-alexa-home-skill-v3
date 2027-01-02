/**
 * Characterisation: config node (alexa-smart-home-v3-conf), MQTT connection,
 * message routing and the editor admin endpoints.
 */
import { validateAvailabilityPayload } from './contract/messages.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { version } from '../package.json';

import { KITCHEN_LIGHT } from './fixtures/devices.js';
import { httpsCalls, mqttClients, setDevicesResponse } from './harness.js';
import {
  ADMIN_TOKEN,
  alexaDirective,
  alexaNode,
  commandNode,
  account,
  credentials,
  helper,
  loadFlow,
  nextOutput,
  out,
  requestedPermissions,
  stateNode,
  tick,
  useNodeRed,
} from './red.js';

useNodeRed();

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/** A flow whose client has not connected yet, and the command node's status. */
async function unconnectedFlow() {
  const client = await loadFlow([account(), commandNode(), out()], {
    connect: false,
  });
  return { client, status: vi.spyOn(helper.getNode('cmd'), 'status') };
}

describe('a deploy that replaces every command node', () => {
  /** How many clients are open (not closed) at the same time, at most. */
  function watchOverlap() {
    let most = 0;
    const timer = setInterval(() => {
      const open = mqttClients.filter((client) => !client.isClosed).length;
      most = Math.max(most, open);
    }, 5);
    return {
      most: () => most,
      stop: () => {
        clearInterval(timer);
      },
    };
  }

  const replaced = [
    account(),
    commandNode({ id: 'cmd2', device: '43' }),
    out(),
  ];

  /** Deploys a changed flow while the old client is still closing. */
  async function replaceWhileClosing() {
    const client = await loadFlow([account(), commandNode(), out()]);
    client.holdsEnd = true;
    const overlap = watchOverlap();
    await helper.setFlows(replaced, 'nodes', credentials);
    return { client, overlap };
  }

  it('starts the new client only once the old one has closed', async () => {
    const { client, overlap } = await replaceWhileClosing();
    await tick();
    // The account node stays; its old client is still closing.
    expect(mqttClients).toHaveLength(1);
    client.releaseEnd();
    await vi.waitFor(() => {
      expect(mqttClients).toHaveLength(2);
    });
    overlap.stop();
    expect(overlap.most()).toBe(1);
  });

  it('closes an old client that never finishes at the deadline, then starts', async () => {
    const { client, overlap } = await replaceWhileClosing();
    await vi.waitFor(
      () => {
        expect(mqttClients).toHaveLength(2);
      },
      { timeout: 4000, interval: 20 },
    );
    overlap.stop();
    expect(client.isClosed).toBe(true);
    expect(overlap.most()).toBe(1);
  });
});

describe('MQTT connection', () => {
  it('connects with account credentials and a unique client id', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    expect(client.options).toMatchObject({
      username: 'user',
      // As bytes, which mqtt-packet's debug log does not show.
      password: Buffer.from('pw'),
      reconnectOnConnackError: true,
    });
    // Every 5 s, plus up to a fifth at random.
    expect(client.options.reconnectPeriod).toBeGreaterThanOrEqual(5000);
    expect(client.options.reconnectPeriod).toBeLessThanOrEqual(6000);
    expect(client.options.clientId).toBe(
      `user-nrash-${String(client.options.clientId).slice(-36)}`,
    );
    expect(client.options.clientId).toMatch(
      /-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/,
    );
    // One session per install: the version is reported in availability only.
    expect(client.options.clientId).not.toContain(version);
  });

  it('reports availability: a Last Will, online on connect, cleared on close', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    const topic = `availability/user/${String(client.options.clientId).slice(-36)}`;
    expect(client.options.will).toEqual({
      topic,
      payload: '',
      qos: 1,
      retain: true,
    });
    expect(client.availability).toEqual([
      {
        topic,
        payload: expect.any(String) as unknown,
        options: { qos: 1, retain: true },
      },
    ]);
    const online = JSON.parse(String(client.availability[0]?.payload)) as {
      runId: string;
    };
    expect(online).toEqual({
      status: 'online',
      schema: 1,
      type: 'node-red',
      version,
      runId: expect.stringMatching(UUID) as unknown,
      devices: ['42'],
    });
    // The run ID marks this process: not stored, so not the install ID.
    expect(online.runId).not.toBe(topic.slice(-36));
    expect(
      validateAvailabilityPayload(client.availability[0]?.payload ?? '').ok,
    ).toBe(true);
    await helper.unload();
    expect(client.availability.at(-1)).toEqual({
      topic,
      payload: '',
      options: { qos: 0, retain: true },
    });
    expect(client.ended).toBe(true);
  });

  it('uses a client id that starts with the username, unique per account node', async () => {
    await loadFlow(
      [
        account(),
        account({ id: 'conf2' }),
        commandNode(),
        commandNode({ id: 'cmd2', conf: 'conf2' }),
        out(),
      ],
      {
        creds: {
          conf: { username: 'user', password: 'pw' },
          conf2: { username: 'user', password: 'pw' },
        },
      },
    );
    const ids = mqttClients.map(({ options }) => String(options.clientId));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(id).toMatch(/^user-nrash-[\da-f-]{36}$/);
      expect(id.length).toBeLessThanOrEqual(80);
    }
    // One run ID for the whole process, whichever account node reports it.
    mqttClients[0]?.simulateConnect();
    await tick();
    const runIds = mqttClients.map(
      ({ availability }) =>
        (JSON.parse(String(availability[0]?.payload)) as { runId?: string })
          .runId,
    );
    expect(runIds[0]).toMatch(UUID);
    expect(runIds[1]).toBe(runIds[0]);
  });

  it.each([undefined, 'tls', 'plain', 'tls-then-plain'])(
    'connects with TLS on port 8883, checking the certificate, whatever an older flow saved (mqtttransport %j)',
    async (mqtttransport) => {
      const client = await loadFlow([
        account(mqtttransport === undefined ? {} : { mqtttransport }),
        commandNode(),
        out(),
      ]);
      expect(client.options).toMatchObject({
        protocol: 'mqtts',
        host: 'mq.example',
        port: 8883,
        rejectUnauthorized: true,
      });
      expect(client.options).not.toHaveProperty('servers');
      const logged = helper
        .log()
        .args.map((call) => JSON.stringify(call))
        .join('\n');
      expect(logged).not.toContain('MQTT security');
    },
  );

  it('creates one client per account however many nodes use it', async () => {
    await loadFlow([account(), commandNode(), stateNode(), out()]);
    expect(mqttClients).toHaveLength(1);
  });

  it('does not connect when no node uses the account', async () => {
    await helper.load(alexaNode, [account()], credentials);
    expect(mqttClients).toHaveLength(0);
  });

  it('does not connect without a password: no client, no retries, one warning and a status on every node', async () => {
    const prototype = (
      helper as unknown as { _NodePrototype: { status(status: unknown): void } }
    )._NodePrototype;
    const status = vi.spyOn(prototype, 'status');
    // The username comes from the flow (older flows keep it there).
    await helper.load(
      alexaNode,
      [account(), commandNode(), stateNode(), out()],
      { conf: {} },
    );
    await tick();
    expect(mqttClients).toHaveLength(0);
    // Nor is the device list fetched without credentials.
    expect(httpsCalls).toHaveLength(0);
    const notSet = {
      text: 'username or password not set',
      shape: 'ring',
      fill: 'red',
    };
    const shown = status.mock.calls.map(([value], index) => [
      (status.mock.contexts[index] as { id: string }).id,
      value,
    ]);
    expect(shown).toEqual([
      ['cmd', notSet],
      ['state', notSet],
    ]);
    const entries = helper
      .log()
      .args.map(
        ([entry]) => entry as { level: number; id?: string; msg: unknown },
      )
      .filter(({ id }) => id === 'conf');
    expect(
      entries.filter(({ level }) => level <= 30).map(({ msg }) => msg),
    ).toEqual([
      'The password is not set for this account, so it will not connect: open the account configuration and enter the username and password of your account.',
    ]);
  });

  it('subscribes to command/ at QoS 0, notification/ and the service availability at QoS 1 on connect, never message/', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    expect(client.subscriptions).toEqual([
      'command/user/#',
      'notification/user/#',
      'availability/platform',
    ]);
    expect(client.subscriptionQos).toEqual([0, 1, 1]);
  });

  it('fans connection status out to registered nodes', async () => {
    const { client, status } = await unconnectedFlow();
    client.simulateConnect();
    client.emit('offline');
    client.emit('reconnect');
    expect(status.mock.calls.map((call) => call[0])).toEqual([
      { text: 'connected', shape: 'dot', fill: 'green' },
      { text: 'disconnected', shape: 'dot', fill: 'red' },
      { text: 'reconnecting', shape: 'ring', fill: 'red' },
    ]);
  });

  it('reports client errors on the config node', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    const error = vi.spyOn(helper.getNode('conf'), 'error');
    const failure = new Error('boom');
    client.emit('error', failure);
    expect(error).toHaveBeenCalledWith(failure);
  });

  it('shows a refused connection on the nodes until it connects, and backs off', async () => {
    const { client, status } = await unconnectedFlow();
    const error = vi.spyOn(helper.getNode('conf'), 'error');
    const refusal = Object.assign(
      new Error('Connection refused: Not authorized'),
      { code: 5 },
    );
    client.emit('error', refusal);
    client.emit('offline');
    client.emit('error', refusal);
    client.emit('reconnect');
    expect(error).toHaveBeenCalledWith(refusal);
    // 10 s, plus up to a fifth at random.
    expect(client.options.reconnectPeriod).toBeGreaterThanOrEqual(10_000);
    expect(client.options.reconnectPeriod).toBeLessThanOrEqual(12_000);
    const refused = {
      text: 'refused: not authorized',
      shape: 'ring',
      fill: 'red',
    };
    expect(status.mock.calls.map((call) => call[0])).toEqual([
      refused,
      refused,
      refused,
      refused,
      refused,
      refused,
    ]);
    client.simulateConnect();
    expect(status).toHaveBeenLastCalledWith({
      text: 'connected',
      shape: 'dot',
      fill: 'green',
    });
    // Back to 5 s only once the connection has lasted 90 s.
    expect(client.options.reconnectPeriod).toBeGreaterThanOrEqual(10_000);
    expect(client.options.reconnectPeriod).toBeLessThanOrEqual(12_000);
  });

  it('ends the client when the flow is stopped', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    await helper.unload();
    expect(client.ended).toBe(true);
  });
});

describe('message routing', () => {
  it('ignores a command whose endpointId is not the one in its topic', async () => {
    const client = await loadFlow([
      account(),
      commandNode({ id: 'cmd42', device: '42', wires: [['out42']] }),
      commandNode({ id: 'cmd43', device: '43', wires: [['out43']] }),
      { id: 'out42', type: 'helper' },
      { id: 'out43', type: 'helper' },
    ]);
    const got: unknown[] = [];
    for (const id of ['out42', 'out43']) {
      helper.getNode(id).on('input', (message: unknown) => got.push(message));
    }
    const warn = vi.spyOn(helper.getNode('conf'), 'warn');
    client.deliver('command/user/42', alexaDirective('TurnOn', {}, '43'));
    await tick();
    expect(got).toEqual([]);
    expect(client.published).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "Ignoring a command on topic command/user/42: the directive's endpoint ID is not the topic's",
    );
  });

  it('relays user notifications as warnings and errors on the config node', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    const node = helper.getNode('conf');
    const warn = vi.spyOn(node, 'warn');
    const error = vi.spyOn(node, 'error');
    client.deliver('notification/user/user/42', {
      schema: 1,
      severity: 'warn',
      message: 'rate limited',
    });
    client.deliver('notification/user/user/account', {
      schema: 1,
      severity: 'error',
      message: 'bad state',
    });
    client.deliver('notification/user/user/42', {
      schema: 1,
      severity: 'info',
      message: 'ignored',
    });
    client.deliver('notification/user/system/devices', '');
    client.deliver('notification/user/system/advice', { schema: 1 });
    client.deliver('notification/user/user/42', {
      schema: 2,
      severity: 'warn',
      message: 'from a later service',
    });
    expect(warn).toHaveBeenCalledWith('rate limited');
    expect(error).toHaveBeenCalledWith('bad state');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('passes alert text on as plain text, markup and all, and not to the status', async () => {
    const { client, status } = await unconnectedFlow();
    client.simulateConnect();
    const warn = vi.spyOn(helper.getNode('conf'), 'warn');
    const markup = '<b>Update</b> <img src=x onerror="alert(1)"> &amp; more';
    client.deliver('notification/user/user/42', {
      schema: 1,
      severity: 'warn',
      message: markup,
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(markup);
    expect(JSON.stringify(status.mock.calls)).not.toContain('Update');
  });

  it.each([
    ['malformed JSON', 'not json', /malformed MQTT message.*command\/user\/42/],
    ['a JSON null', 'null', /non-object MQTT message.*command\/user\/42/],
  ])(
    'ignores %s with a warning and keeps processing',
    async (_label, raw, warning) => {
      const client = await loadFlow([account(), commandNode(), out()]);
      const warn = vi.spyOn(helper.getNode('conf'), 'warn');
      expect(() => {
        client.deliver('command/user/42', raw);
      }).not.toThrow();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(warning));
      const got = nextOutput();
      client.deliver('command/user/42', alexaDirective('TurnOn'));
      expect((await got).payload).toBe('ON');
    },
  );
});

const admin = {
  get: (url: string) =>
    helper.request().get(url).set('Authorization', ADMIN_TOKEN),
  post: (url: string) =>
    helper.request().post(url).set('Authorization', ADMIN_TOKEN),
};

describe('device list and admin endpoints', () => {
  // No random wait: the account fetches its device list as soon as it starts.
  beforeEach(() => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });

  it('fetches the device list with basic auth when the config node starts', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await vi.waitFor(() => {
      expect(httpsCalls).toHaveLength(1);
    });
    expect(httpsCalls[0]?.options).toEqual({
      hostname: 'web.example',
      port: 443,
      path: '/api/v1/devices',
      method: 'GET',
      auth: 'user:pw',
    });
  });

  it('fetches the device list without following redirects, within 10 s', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await loadFlow([account(), commandNode(), out()]);
    await vi.waitFor(() => {
      expect(httpsCalls).toHaveLength(1);
    });
    expect(httpsCalls[0]?.init?.redirect).toBe('error');
    expect(httpsCalls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledWith(10_000);
    timeout.mockRestore();
  });

  it('identifies the add-in in the device list request, and nothing more', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const headers = new Headers(httpsCalls[0]?.init?.headers);
    const nodeMajor = process.versions.node.split('.')[0] ?? '';
    expect(headers.get('user-agent')).toBe(
      `node-red-contrib-alexa-smart-home/${version} node-red/unknown node/${nodeMajor}`,
    );
    expect([...headers.keys()]).toEqual(['authorization', 'user-agent']);
  });

  it('GET devices/:id serves the cached list', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const response = await admin.get('/alexa-smart-home-v3/devices/conf');
    expect(response.status).toBe(200);
    expect(response.body).toEqual([KITCHEN_LIGHT]);
  });

  it("GET devices/:id and POST check-account leave out the devices' stored state", async () => {
    setDevicesResponse(200, [
      { ...KITCHEN_LIGHT, bridge: { state: { brightness: 50 } } },
    ]);
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const list = await admin.get('/alexa-smart-home-v3/devices/conf');
    expect(list.body).toEqual([KITCHEN_LIGHT]);
    const checked = await admin
      .post('/alexa-smart-home-v3/check-account')
      .send({
        id: 'conf',
        username: 'user',
        password: '__PWRD__',
        webapi: 'web.example',
      });
    expect(checked.body).toEqual({
      ok: true,
      count: 1,
      devices: [KITCHEN_LIGHT],
    });
  });

  it('GET overview/:id serves names, times and counts for the Devices sidebar', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const response = await admin.get('/alexa-smart-home-v3/overview/conf');
    expect(response.status).toBe(200);
    expect(Object.keys(response.body as object)).toStrictEqual([
      'now',
      'connection',
      'listFetchedAt',
      'listFailedAt',
      'listCurrent',
      'sending',
      'deviceCount',
      'waiting',
      'lastReportAt',
      'stats',
      'devices',
      'kept',
      'missing',
    ]);
    expect(response.body).toMatchObject({
      connection: 'connected',
      devices: [
        {
          endpointId: '42',
          name: 'Kitchen Light',
          type: 'LIGHT',
          takesCommands: true,
        },
      ],
      kept: [],
    });
  });

  it('GET status/:id serves the counts only, with the stats kept since start', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const response = await admin.get('/alexa-smart-home-v3/status/conf');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      connection: 'connected',
      deviceCount: 1,
      stats: { reconnects: 0, commands: 0, unanswered: 0, answers: null },
    });
    expect(response.body).not.toHaveProperty('devices');
  });

  it('POST send-now and clear act on the account, JSON only', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const sent = await admin
      .post('/alexa-smart-home-v3/send-now/conf')
      .send({});
    // Nothing was reported, so there is nothing to send and no cooldown.
    expect(sent.status).toBe(200);
    expect(sent.body).toStrictEqual({ sending: false, devices: 0 });
    const cleared = await admin
      .post('/alexa-smart-home-v3/clear/conf')
      .send({});
    expect(cleared.status).toBe(204);
    const form = await admin
      .post('/alexa-smart-home-v3/clear/conf')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('a=1');
    expect(form.status).toBe(415);
  });

  it('GET devices/:id is 404 for an unknown account', async () => {
    await loadFlow([account(), commandNode(), out()]);
    const response = await admin.get('/alexa-smart-home-v3/devices/nope');
    expect(response.status).toBe(404);
  });

  it('does not cache the list when the web API returns an error, and logs a warning', async () => {
    setDevicesResponse(401, 'Unauthorized');
    await loadFlow(
      [account({ id: 'conf401' }), commandNode({ conf: 'conf401' }), out()],
      {
        creds: { conf401: { username: 'user', password: 'bad' } },
      },
    );
    await tick();
    const response = await admin.get('/alexa-smart-home-v3/devices/conf401');
    expect(response.status).toBe(404);
    const logged = helper
      .log()
      .args.map((call) => JSON.stringify(call))
      .join('\n');
    expect(logged).toMatch(
      /Could not fetch the device list for account user: web\.example returned HTTP 401/,
    );
    expect(logged).not.toContain('bad');
  });

  const check = (body: Record<string, unknown>) =>
    admin.post('/alexa-smart-home-v3/check-account').send(body);

  it('POST check-account signs in with the settings of an undeployed account', async () => {
    await loadFlow([account(), commandNode(), out()]);
    const response = await check({
      id: 'new',
      username: 'u2',
      password: 'p2',
      webapi: 'web2.example',
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      ok: true,
      count: 1,
      devices: [KITCHEN_LIGHT],
    });
    expect(httpsCalls.at(-1)?.options).toMatchObject({
      hostname: 'web2.example',
      path: '/api/v1/devices',
      auth: 'u2:p2',
    });
    expect(httpsCalls.at(-1)?.init?.redirect).toBe('error');
  });

  it("POST check-account uses a deployed account's stored password for Node-RED's placeholder", async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const response = await check({
      id: 'conf',
      username: 'user',
      password: '__PWRD__',
      webapi: 'web.example',
    });
    expect(response.status).toBe(200);
    expect(httpsCalls.at(-1)?.options).toMatchObject({ auth: 'user:pw' });
  });

  it('POST check-account never uses the credentials of a node that is not an account', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const before = httpsCalls.length;
    const response = await check({ id: 'cmd', webapi: 'attacker.example' });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ reason: 'incomplete' });
    expect(httpsCalls).toHaveLength(before);
  });

  it('POST check-account says the password is wrong, and logs nothing about it', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    setDevicesResponse(401, 'Unauthorized');
    const response = await check({
      id: 'new',
      username: 'u2',
      password: 'wrong-secret',
      webapi: 'web2.example',
    });
    expect(response.status).toBe(502);
    expect(response.body).toEqual({
      ok: false,
      reason: 'credentials',
      message: 'Wrong username or password.',
    });
    const logged = helper
      .log()
      .args.map((call) => JSON.stringify(call))
      .join('\n');
    expect(logged).not.toContain('wrong-secret');
    expect(logged).not.toContain('u2');
  });

  it('POST check-account refuses a large body', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const before = httpsCalls.length;
    const response = await check({
      id: 'new',
      username: 'u2',
      password: 'p'.repeat(5000),
      webapi: 'web2.example',
    });
    expect(response.status).toBe(413);
    expect(httpsCalls).toHaveLength(before);
  });

  it('POST check-account allows one sign-in per account every 2 s', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const first = await check({
      id: 'new',
      username: 'u2',
      password: 'p2',
      webapi: 'web2.example',
    });
    const again = await check({
      id: 'new',
      username: 'u2',
      password: 'p2',
      webapi: 'web2.example',
    });
    // The same account from another node, with another password.
    const other = await check({
      id: 'another',
      username: 'u2',
      password: 'p3',
      webapi: 'web2.example',
    });
    expect(first.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(other.status).toBe(429);
    expect(
      httpsCalls.filter((call) => call.options.auth !== 'user:pw'),
    ).toHaveLength(1);
  });

  it('POST check-account answers with the list of an account not deployed, and keeps none', async () => {
    await loadFlow([account(), commandNode(), out()]);
    const checked = await check({
      id: 'later',
      username: 'u2',
      password: 'p2',
      webapi: 'web2.example',
    });
    expect(checked.status).toBe(200);
    const response = await admin.get('/alexa-smart-home-v3/devices/later');
    expect(response.status).toBe(404);
  });

  it('POST check-account takes JSON only', async () => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const before = httpsCalls.length;
    const response = await admin
      .post('/alexa-smart-home-v3/check-account')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('id=later&username=u2&password=p2&webapi=web2.example');
    expect(response.status).toBe(415);
    expect(httpsCalls).toHaveLength(before);
  });

  it.each([
    ['GET', 'devices/conf'],
    ['POST', 'check-account'],
  ])('%s %s requires an authenticated editor session', async (method, path) => {
    await loadFlow([account(), commandNode(), out()]);
    await tick();
    const before = httpsCalls.length;
    const url = '/alexa-smart-home-v3/' + path;
    const request = helper.request();
    const response = await (
      method === 'GET' ? request.get(url) : request.post(url)
    ).send({
      id: 'x',
      username: 'u',
      password: 'p',
      webapi: 'attacker.example',
    });
    expect(response.status).toBe(401);
    expect(response.body).not.toEqual([KITCHEN_LIGHT]);
    expect(httpsCalls).toHaveLength(before);
  });

  it('asks for read permission to list devices and write permission to check an account', () => {
    expect(new Set(requestedPermissions)).toEqual(
      new Set([
        'alexa-smart-home-v3-conf.read',
        'alexa-smart-home-v3-conf.write',
      ]),
    );
  });
});
