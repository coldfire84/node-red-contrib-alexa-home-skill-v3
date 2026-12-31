/**
 * Integration with a real Mosquitto, configured with the service's topic
 * rules (test/integration/mosquitto): an account session over the MQTT
 * transport connects, says it is online, takes a command and answers it,
 * and the broker's Last Will clears its availability when the connection
 * is lost. Another account's commands are out of its reach.
 *
 * Mosquitto listens with TLS only, as the service's broker does, and the
 * add-in's transport connects to it as it connects to the service: TLS on
 * the broker's port, with the certificate and its name checked. The test
 * certificate is trusted through MOSQUITTO_CA.
 *
 * Runs only when MOSQUITTO_URL is set, for example:
 *   node scripts/mosquitto.mjs start
 *   MOSQUITTO_URL=mqtts://127.0.0.1:18883 MOSQUITTO_CA=<file> npm run test:integration
 */
import { readFileSync } from 'node:fs';

import { connect, type MqttClient } from 'mqtt';
import { afterEach, describe, expect, it } from 'vitest';

import type { CommandReading, ConnectionStatus } from '../../src/core/model.js';
import type { Transport } from '../../src/core/ports.js';
import {
  createAccountSession,
  type AccountSession,
} from '../../src/core/session.js';
import { systemClock } from '../../src/nodes/system-clock.js';
import { mqttAdapter } from '../../src/protocol/adapter.js';
import { createMqttTransport } from '../../src/transport/mqtt-transport.js';

const url = process.env.MOSQUITTO_URL;
/** The test broker's certificate, made by scripts/mosquitto.mjs. */
const ca =
  process.env.MOSQUITTO_CA === undefined
    ? undefined
    : readFileSync(process.env.MOSQUITTO_CA, 'utf8');
const USERNAME = 'addin-user';
const INSTALL_ID = '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908';
const AVAILABILITY = `availability/${USERNAME}/${INSTALL_ID}`;
const TIMING = { periodMs: 100, maxBackoffMs: 400, stableMs: 600 };

const closers: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** An MQTT client over TLS, for the service or another account. */
async function client(username: string, password: string): Promise<MqttClient> {
  const mqtt = connect(url ?? '', {
    username,
    password,
    reconnectPeriod: 0,
    ...(ca === undefined ? {} : { ca }),
  });
  closers.push(() => mqtt.endAsync());
  await new Promise<void>((resolve, reject) => {
    mqtt.once('connect', () => {
      resolve();
    });
    mqtt.once('error', reject);
  });
  return mqtt;
}

/** The messages a client receives on a filter, as "topic payload". */
async function listen(mqtt: MqttClient, filter: string): Promise<string[]> {
  const received: string[] = [];
  mqtt.on('message', (topic, payload) => {
    received.push(`${topic} ${payload.toString()}`);
  });
  await mqtt.subscribeAsync(filter, { qos: 1 });
  return received;
}

/** An account session whose transport points at MOSQUITTO_URL. */
function session(): {
  readonly session: AccountSession;
  readonly commands: CommandReading[];
  readonly statuses: ConnectionStatus[];
  readonly transport: () => Transport | undefined;
} {
  const { hostname, port } = new URL(url ?? '');
  const commands: CommandReading[] = [];
  const statuses: ConnectionStatus[] = [];
  let transport: Transport | undefined;
  const connectTransport = createMqttTransport(
    (options) =>
      // The transport's own TLS options; only the test broker's port and
      // the CA that signed its certificate are added.
      connect({
        ...options,
        port: Number(port),
        ...(ca === undefined ? {} : { ca }),
      }),
    TIMING,
  );
  const account = createAccountSession({
    account: {
      username: USERNAME,
      password: 'addin-password',
      host: hostname,
      installId: INSTALL_ID,
      addInVersion: '0.5.0',
    },
    adapter: mqttAdapter,
    connectTransport: (plan, events) => {
      transport = connectTransport(plan, events);
      return transport;
    },
    log: {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
    clock: systemClock,
    version: '0.5.0',
    newId: () => crypto.randomUUID(),
    random: () => 0,
  });
  account.register({
    id: 'node-1',
    device: '42',
    status: (status) => statuses.push(status),
    command: (reading) => commands.push(reading),
  });
  return { session: account, commands, statuses, transport: () => transport };
}

const until = async (what: string, check: () => boolean): Promise<void> => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 10_000)
      throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

describe.skipIf(url === undefined)('the add-in with Mosquitto', () => {
  it('connects, reports itself online, and answers a command', async () => {
    const service = await client('service', 'service-password');
    const availability = await listen(service, `availability/${USERNAME}/+`);
    const responses = await listen(
      await client('service', 'service-password'),
      `response/${USERNAME}/#`,
    );
    const addIn = session();
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          addIn.session.close(resolve);
        }),
    );
    await until('the online message', () =>
      availability.some((line) => line.startsWith(`${AVAILABILITY} {`)),
    );
    const online = JSON.parse(
      availability
        .find((line) => line.startsWith(AVAILABILITY))
        ?.slice(AVAILABILITY.length + 1) ?? '',
    ) as Record<string, unknown>;
    expect(online).toMatchObject({
      status: 'online',
      schema: 1,
      devices: ['42'],
    });

    await service.publishAsync(
      `command/${USERNAME}/42`,
      JSON.stringify({
        directive: {
          header: {
            namespace: 'Alexa.PowerController',
            name: 'TurnOn',
            messageId: 'm-1',
          },
          endpoint: { endpointId: '42' },
          payload: {},
        },
      }),
    );
    await until('the command', () => addIn.commands.length > 0);
    addIn.session.acknowledge({
      messageId: 'm-1',
      endpointId: '42',
      success: true,
    });
    await until('the response', () => responses.length > 0);
    expect(
      JSON.parse(responses[0]?.slice(`response/${USERNAME}/42 `.length) ?? ''),
    ).toMatchObject({
      messageId: 'm-1',
      success: true,
      installId: INSTALL_ID,
    });
  });

  it('clears its availability through the Last Will when the connection is lost', async () => {
    const service = await client('service', 'service-password');
    const availability = await listen(service, AVAILABILITY);
    const addIn = session();
    await until('the online message', () => availability.length > 0);
    addIn.session.terminate();
    addIn.transport()?.terminate();
    await until('the Last Will', () =>
      availability.includes(`${AVAILABILITY} `),
    );
    expect(availability.at(-1)).toBe(`${AVAILABILITY} `);
  });

  it("keeps another account's commands out of reach", async () => {
    const other = await client('other-user', 'other-password');
    const received = await listen(other, 'command/#');
    const service = await client('service', 'service-password');
    await service.publishAsync(`command/${USERNAME}/42`, 'for addin-user', {
      qos: 1,
    });
    await service.publishAsync('command/other-user/7', 'for other-user', {
      qos: 1,
    });
    await until('its own command', () => received.length > 0);
    expect(received).toEqual(['command/other-user/7 for other-user']);
  });
});
