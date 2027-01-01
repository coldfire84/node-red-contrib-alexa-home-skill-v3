/**
 * Integration: the add-in against a real MQTT broker (test/helpers/broker.ts) with
 * the production topic rules, playing the service's side. Every message
 * either side sends or receives is checked against the MQTT contracts.
 */
import {
  TEST_PASSWORD,
  TEST_USERNAME,
  startTestBroker,
  type TestBroker,
} from './helpers/broker.js';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { routeMqttTo } from './harness.js';
import {
  anInstallId,
  alexaNode,
  commandNode,
  account,
  helper,
  nextOutput,
  out,
  stateNode,
  useNodeRed,
} from './red.js';

useNodeRed();

let broker: TestBroker;

beforeEach(async () => {
  broker = await startTestBroker();
  routeMqttTo(broker.port);
});

afterEach(async () => {
  routeMqttTo(undefined);
  await helper.unload();
  await broker.close();
});

async function connectedFlow(): Promise<void> {
  await helper.load(
    alexaNode,
    [account(), commandNode({ wires: [['out', 'state']] }), stateNode(), out()],
    { conf: { username: TEST_USERNAME, password: TEST_PASSWORD } },
  );
  // The add-in subscribes once connected; commands sent earlier are lost.
  await broker.subscribed('command/user/#');
}

it('acknowledges an Alexa command and reports the new state', async () => {
  const service = await broker.connectService();
  await connectedFlow();
  const output = nextOutput();
  await service.publish('command/user/42', {
    directive: {
      header: {
        namespace: 'Alexa.PowerController',
        name: 'TurnOn',
        payloadVersion: '3',
        messageId: 'message-1',
      },
      endpoint: { scope: { type: 'BearerToken' }, endpointId: '42' },
      payload: {},
    },
  });

  expect(await output).toMatchObject({ command: 'TurnOn', payload: 'ON' });
  const response = await service.nextMessage('response/user/42');
  expect(response.message).toEqual({
    messageId: 'message-1',
    success: true,
    auto: true,
    installId: anInstallId,
    handledMs: expect.any(Number) as unknown,
  });
  const state = await service.nextMessage('state/user/42');
  expect(state.message).toMatchObject({ payload: { state: { power: 'ON' } } });
});
