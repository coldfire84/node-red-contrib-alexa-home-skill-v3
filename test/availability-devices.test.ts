/**
 * Characterisation: which devices the availability message lists, for flows as
 * Node-RED deploys them (disabled nodes and flows, several accounts, full
 * and partial deploys). Subflows are not covered here: the test helper does
 * not start subflow instances. Node-RED creates each instance's nodes with
 * IDs of their own, so they register like any other command node, and the
 * session's unit tests cover several nodes for one device. The MQTT client is the harness's
 * fake; the timing of the report after a deploy uses real time.
 */
import { describe, expect, it, vi } from 'vitest';
import { version } from '../package.json';

import type { FakeMqttClient } from './harness.js';
import { mqttClients } from './harness.js';
import {
  account,
  alexaNode,
  commandNode,
  credentials,
  helper,
  loadFlow,
  stateNode,
  useNodeRed,
} from './red.js';

useNodeRed();

type FlowNode = Record<string, unknown>;

const TAB = { id: 'tab', type: 'tab', label: 'Flow 1' };

/** A command node on the first flow. */
const command = (id: string, device: string, extra: FlowNode = {}) =>
  commandNode({ id, device, z: 'tab', wires: [], ...extra });

/** The device lists the client reported, in order (undefined: no list). */
const reported = (client: FakeMqttClient): unknown[] =>
  client.availability
    .filter(({ payload }) => payload !== '')
    .map(
      ({ payload }) => (JSON.parse(payload) as { devices?: unknown }).devices,
    );

describe('the devices in the availability message', () => {
  it('lists the deployed command nodes of the account, once each, sorted', async () => {
    const client = await loadFlow([
      TAB,
      account(),
      command('a', 'lamp'),
      command('b', '42'),
      // Two command nodes for one device.
      command('c', 'lamp'),
      // A state node does not count: it reports, it takes no commands.
      stateNode({ id: 's', device: 'fan', z: 'tab' }),
    ]);
    expect(client.availability[0]).toEqual({
      topic: `availability/user/${String(client.options.clientId).slice(-36)}`,
      payload: expect.any(String) as unknown,
      options: { qos: 1, retain: true },
    });
    expect(JSON.parse(client.availability[0]?.payload ?? '')).toEqual({
      status: 'online',
      schema: 1,
      type: 'node-red',
      version,
      runId: expect.any(String) as unknown,
      devices: ['42', 'lamp'],
    });
  });

  it('leaves out disabled nodes and the nodes of disabled flows', async () => {
    const client = await loadFlow([
      TAB,
      { id: 'off', type: 'tab', label: 'Disabled', disabled: true },
      account(),
      command('a', '42'),
      command('b', 'disabled-node', { d: true }),
      command('c', 'disabled-flow', { z: 'off' }),
    ]);
    expect(reported(client)).toEqual([['42']]);
  });

  it('keeps the accounts apart: each lists its own command nodes', async () => {
    await helper.load(
      alexaNode,
      [
        TAB,
        account(),
        account({ id: 'conf2' }),
        command('a', '42'),
        command('b', '7', { conf: 'conf2' }),
      ],
      { ...credentials, conf2: { username: 'other', password: 'pw' } },
    );
    for (const client of mqttClients) client.simulateConnect();
    const byUser: Record<string, unknown> = Object.fromEntries(
      mqttClients.map((client) => [
        String(client.options.username),
        reported(client),
      ]),
    );
    expect(byUser).toEqual({ user: [['42']], other: [['7']] });
  });

  it('reports added devices at once and the removal once the list settles, after a deploy', async () => {
    const flow = [TAB, account(), command('a', '42'), command('b', '7')];
    const client = await loadFlow(flow);
    await helper.setFlows(
      [
        TAB,
        account(),
        command('a', '42'),
        command('b', '9'),
        command('c', '1'),
      ],
      'nodes',
      credentials,
    );
    await vi.waitFor(
      () => {
        // Added devices at once (the removed one still listed), then the
        // removal once the list has settled.
        expect(reported(client)).toEqual([
          ['42', '7'],
          ['1', '42', '7', '9'],
          ['1', '42', '9'],
        ]);
      },
      { timeout: 3000, interval: 50 },
    );
    // The same client: a partial deploy keeps the account node running.
    expect(mqttClients).toHaveLength(1);
  });

  it('reports nothing new after a deploy that leaves the list as it was', async () => {
    const client = await loadFlow([
      TAB,
      account(),
      command('a', '42'),
      command('b', '7'),
    ]);
    await helper.setFlows(
      [
        TAB,
        account(),
        command('a', '42', { name: 'Renamed' }),
        command('b', '7'),
      ],
      'nodes',
      credentials,
    );
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(reported(client)).toEqual([['42', '7']]);
  });

  it('starts a new client with the whole list after a full deploy', async () => {
    const first = await loadFlow([TAB, account(), command('a', '42')]);
    await helper.setFlows(
      [TAB, account(), command('a', '42'), command('b', '7')],
      'full',
      credentials,
    );
    const second = mqttClients.at(-1);
    expect(second).not.toBe(first);
    second?.simulateConnect();
    expect(first.availability.at(-1)?.payload).toBe('');
    expect(second && reported(second)).toEqual([['42', '7']]);
  });
});
