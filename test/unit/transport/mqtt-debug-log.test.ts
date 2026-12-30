/**
 * The MQTT library's debug log never shows the password: mqtt dumps every
 * packet it writes (DEBUG=mqttjs*), and mqtt-packet every string it writes
 * (DEBUG=mqtt-packet*). A real client connects to a plain TCP server that
 * reads the CONNECT packet, with both logs captured.
 */
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { format } from 'node:util';

import { connect } from 'mqtt';
import { afterEach, expect, it } from 'vitest';

import type { ConnectPlan } from '../../../src/core/model.js';
import type { Transport } from '../../../src/core/ports.js';
import { createMqttTransport } from '../../../src/transport/mqtt-transport.js';

interface Debug {
  enable(namespaces: string): void;
  disable(): string;
  log: (...args: unknown[]) => void;
}

/** The debug package mqtt logs with (a dependency of mqtt, not of ours). */
const requireFromHere = createRequire(import.meta.url);
const debug = createRequire(requireFromHere.resolve('mqtt'))('debug') as Debug;

/** A made-up credential to look for in the log. */
const PASSWORD = ['made', 'up', 'credential'].join('-');

const events = {
  onConnect: (): void => undefined,
  onOffline: (): void => undefined,
  onReconnect: (): void => undefined,
  onError: (): void => undefined,
  onRefused: (): void => undefined,
  onMessage: (): void => undefined,
};

let transport: Transport | undefined;
const sockets: Socket[] = [];
const originalLog = debug.log;

afterEach(() => {
  transport?.terminate();
  transport = undefined;
  for (const socket of sockets) socket.destroy();
  debug.disable();
  debug.log = originalLog;
});

/**
 * Collects the debug lines of the given namespaces, and starts a TCP server
 * that accepts connections and says nothing.
 */
async function logAndListen(namespaces: string) {
  const lines: string[] = [];
  debug.log = (...args: unknown[]): void => {
    lines.push(format(...args));
  };
  debug.enable(namespaces);
  const server = createServer((socket) => {
    sockets.push(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return { lines, server, port };
}

it.each(['mqttjs*', 'mqtt-packet*', 'mqttjs*,mqtt-packet*'])(
  'logs no password with DEBUG=%s',
  async (namespaces) => {
    const { lines, server, port } = await logAndListen(namespaces);
    const received = new Promise<Buffer>((resolve) => {
      server.once('connection', (socket) => {
        socket.once('data', resolve);
      });
    });
    const plan: ConnectPlan = {
      host: '127.0.0.1',
      username: 'alice',
      password: PASSWORD,
      clientId: 'alice-nrash-test',
      subscriptions: [],
    };
    transport = createMqttTransport((options) =>
      connect({
        ...options,
        // A plain test server: the transport itself only speaks TLS.
        protocol: 'mqtt',
        host: '127.0.0.1',
        port,
      }),
    )(plan, events);
    const connectPacket = await received;
    server.close();

    // The password was sent, and the log was captured.
    expect(connectPacket.includes(PASSWORD)).toBe(true);
    expect(lines.length).toBeGreaterThan(0);
    const log = lines.join('\n');
    for (const form of [
      PASSWORD,
      Buffer.from(PASSWORD).toString('hex'),
      Buffer.from(PASSWORD).toString('hex').match(/../gu)?.join(' ') ?? '',
      Buffer.from(PASSWORD).toString('base64'),
    ]) {
      expect(log).not.toContain(form);
    }
  },
);

it('still logs the CONNECT packet, with the password replaced', async () => {
  const { lines, server, port } = await logAndListen('mqttjs:client');
  const received = once(server, 'connection');
  transport = createMqttTransport((options) =>
    connect({
      ...options,
      // A plain test server: the transport itself only speaks TLS.
      protocol: 'mqtt',
      host: '127.0.0.1',
      port,
    }),
  )(
    {
      host: '127.0.0.1',
      username: 'alice',
      password: PASSWORD,
      clientId: 'alice-nrash-test',
      subscriptions: [],
    },
    events,
  );
  await received;
  server.close();
  const packet = lines.find((line) => line.includes("cmd: 'connect'"));
  expect(packet).toContain("password: '[redacted]'");
});
