/**
 * Integration: the add-in's availability messages against a real MQTT broker
 * (test/helpers/broker.ts). With the availability rule the service sees a retained
 * online message while the flow runs, and an empty one when it stops;
 * without the rule (today's broker) the broker drops them and nothing else
 * changes.
 */
import {
  TEST_PASSWORD,
  TEST_USERNAME,
  startTestBroker,
  type TestBroker,
} from './helpers/broker.js';
import { afterEach, expect, it, vi } from 'vitest';
import { version } from '../package.json';

import { routeMqttTo } from './harness.js';
import {
  anInstallId,
  alexaDirective,
  alexaNode,
  account,
  commandNode,
  helper,
  nextOutput,
  out,
  useNodeRed,
} from './red.js';

useNodeRed();

let broker: TestBroker | undefined;

afterEach(async () => {
  routeMqttTo(undefined);
  await helper.unload();
  await broker?.close();
  broker = undefined;
});

async function start(extraUserTopicRoots: readonly string[]) {
  broker = await startTestBroker({ extraUserTopicRoots });
  routeMqttTo(broker.port);
  return broker;
}

async function loadAccount(): Promise<void> {
  await helper.load(
    alexaNode,
    [account(), commandNode({ wires: [['out']] }), out()],
    { conf: { username: TEST_USERNAME, password: TEST_PASSWORD } },
  );
}

const ONLINE = /^availability\/user\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

it('keeps a retained online message while the flow runs and clears it on stop', async () => {
  const running = await start(['availability']);
  const service = await running.connectService();
  await service.subscribe('availability/+/+');
  await loadAccount();

  const online = await service.nextRawMessage('availability/+/+');
  expect(online.topic).toMatch(ONLINE);
  expect(JSON.parse(online.payload)).toEqual({
    status: 'online',
    schema: 1,
    type: 'node-red',
    version,
    runId: expect.stringMatching(
      /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/,
    ) as unknown,
    devices: ['42'],
  });

  // A service that connects later still sees it: it is retained.
  const late = await running.connectService();
  await late.subscribe('availability/+/+');
  await expect(late.nextRawMessage('availability/+/+')).resolves.toEqual(
    online,
  );

  await helper.unload();
  await expect(service.nextRawMessage('availability/+/+')).resolves.toEqual({
    topic: online.topic,
    payload: '',
  });
  // Nothing is left behind for the next service to see.
  const after = await running.connectService();
  await after.subscribe('availability/+/+');
  await expect(after.nextRawMessage('availability/+/+', 200)).rejects.toThrow();
  expect(running.denied).toEqual([]);
});

it('leaves no availability behind across a redeploy: the new client reports, the old one clears', async () => {
  const running = await start(['availability']);
  const service = await running.connectService();
  await service.subscribe('availability/+/+');
  await loadAccount();
  const first = await service.nextRawMessage('availability/+/+');
  await helper.unload();
  await loadAccount();
  const seen = [
    await service.nextRawMessage('availability/+/+'),
    await service.nextRawMessage('availability/+/+'),
  ];
  expect(seen).toContainEqual({ topic: first.topic, payload: '' });
  const second = seen.find(({ payload }) => payload !== '');
  expect(second?.topic).toMatch(ONLINE);
  expect(second?.topic).not.toBe(first.topic);

  const after = await running.connectService();
  await after.subscribe('availability/+/+');
  await expect(after.nextRawMessage('availability/+/+')).resolves.toEqual(
    second,
  );
  await expect(after.nextRawMessage('availability/+/+', 200)).rejects.toThrow();
});

it('works as before when the broker does not allow availability: dropped, no errors or warnings', async () => {
  const today = await start([]);
  const service = await today.connectService();
  await loadAccount();
  await today.subscribed('command/user/#');
  const accountNode = helper.getNode('conf');
  const warn = vi.spyOn(accountNode, 'warn');
  const error = vi.spyOn(accountNode, 'error');

  const output = nextOutput();
  // The contracts check is not the point here.
  await service.publish('command/user/42', alexaDirective('TurnOn'), {
    unchecked: true,
  });
  expect(await output).toMatchObject({ command: 'TurnOn' });
  await expect(service.nextMessage('response/user/42')).resolves.toMatchObject({
    message: { messageId: 'msg-TurnOn', success: true, installId: anInstallId },
  });
  // Online is published once the broker has granted the subscriptions.
  await vi.waitFor(() => {
    expect(today.denied).toEqual([expect.stringMatching(ONLINE)]);
  });

  await helper.unload();
  await vi.waitFor(() => {
    expect(today.denied).toHaveLength(2);
  });
  expect(warn).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});
