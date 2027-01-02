/**
 * Contract: every MQTT message the add-in publishes matches what the
 * service accepts (test/contract/messages.ts), and is recorded as a golden
 * fixture in test/fixtures/golden/, so a change in what the add-in sends
 * shows up in review. Update the files with `vitest run -u` after an
 * intended change.
 */
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { validateMqttMessage } from './contract/messages.js';
import { packageDir, type Published } from './harness.js';
import {
  alexaDirective,
  commandNode,
  account,
  googleExecution,
  helper,
  loadFlow,
  out,
  responseNode,
  stateNode,
  tick,
  useNodeRed,
} from './red.js';

useNodeRed();

const GOLDEN = path.resolve(packageDir, 'test/fixtures/golden');
const SETTLE_MS = 1600; // > 1000 ms debounce + 250 ms tick + slack
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Stands in for the random messageId of a state message in the fixtures. */
const FIXED_UUID = '00000000-0000-4000-8000-000000000000';
/** Stands in for the install ID, made per run, in the fixtures. */
const FIXED_INSTALL_ID = '00000000-0000-4000-8000-0000000000aa';

/** Stands in for handledMs, which depends on how long the test took. */
const FIXED_HANDLED_MS = 0;

/**
 * The message with its install ID set to FIXED_INSTALL_ID, and its
 * handledMs, when it has one, set to FIXED_HANDLED_MS.
 */
function withFixedInstall(message: unknown): unknown {
  if (typeof message !== 'object' || message === null) return message;
  const { installId, ...rest } = message as Record<string, unknown>;
  expect(installId).toMatch(
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/,
  );
  if (!('handledMs' in rest)) return { ...rest, installId: FIXED_INSTALL_ID };
  expect(rest.handledMs).toEqual(expect.any(Number));
  return {
    ...rest,
    installId: FIXED_INSTALL_ID,
    handledMs: FIXED_HANDLED_MS,
  };
}

interface Golden {
  readonly name: string;
  readonly topic: string;
  readonly message: unknown;
}

function expectValid(published: Published): void {
  const result = validateMqttMessage(published.topic, published.message);
  expect(result, published.raw).toMatchObject({ ok: true });
}

async function matchGolden(file: string, entries: Golden[]): Promise<void> {
  await expect(`${JSON.stringify(entries, null, 2)}\n`).toMatchFileSnapshot(
    path.join(GOLDEN, file),
  );
}

describe('response/ messages', () => {
  it('match the contract and the golden fixture', async () => {
    const client = await loadFlow([
      account(),
      commandNode(),
      responseNode(),
      out(),
    ]);
    const golden: Golden[] = [];
    const capture = (name: string): void => {
      const published = client.published.at(-1);
      expect(published).toBeDefined();
      if (published === undefined) return;
      // The whole message as sent, handledMs included.
      const sent: unknown = JSON.parse(published.raw);
      expectValid({ ...published, message: sent });
      golden.push({
        name,
        topic: published.topic,
        message: withFixedInstall(sent),
      });
    };

    client.deliver('command/user/42', alexaDirective('TurnOn'));
    await tick();
    capture('auto-acknowledge an Alexa directive');

    client.deliver('command/user/42', googleExecution('OnOff', { on: true }));
    await tick();
    capture('auto-acknowledge a Google execution (messageId is the requestId)');

    client.deliver('command/user/42', googleExecution('Dock', {}));
    await tick();
    capture('answer a Google command the add-in cannot read');

    const resp = helper.getNode('resp');
    for (const acknowledge of [true, false, 'yes']) {
      resp.receive({
        _messageId: 'msg-manual',
        _endpointId: '42',
        _confId: 'conf',
        acknowledge,
      });
      await tick();
      capture(
        `response node, msg.acknowledge = ${JSON.stringify(acknowledge)}`,
      );
    }

    await matchGolden('response.json', golden);
  });
});

/** Command-node output (command and payload) sent through the state node. */
const COMMAND_STATES: [string, unknown][] = [
  ['AdjustPercentage', -10],
  ['AdjustRangeValue', 2],
  ['AdjustTargetTemperature', -1],
  ['AdjustVolume', 5],
  ['Lock', 'Lock'],
  ['SelectInput', 'HDMI 1'],
  ['SetBrightness', 75],
  ['SetColor', { hue: 350.5, saturation: 0.7138, brightness: 0.6524 }],
  ['SetColorTemperature', 2700],
  ['SetMode', 'Wash.Cycle.Delicates'],
  ['SetMute', 'ON'],
  ['SetPercentage', 40],
  ['SetRangeValue', 3],
  ['SetTargetTemperature', 21.5],
  ['SetThermostatMode', 'HEAT'],
  ['SetVolume', 30],
  ['TurnOff', 'OFF'],
  ['TurnOn', 'ON'],
  ['Unlock', 'Unlock'],
];

/** State a flow sends itself, for devices with no command (sensors). */
const FLOW_STATES: [string, Record<string, unknown>][] = [
  ['contact sensor', { contact: 'DETECTED' }],
  ['motion sensor', { motion: 'NOT_DETECTED' }],
  ['temperature sensor', { temperature: 19.5 }],
  ['several properties', { power: 'ON', brightness: 80, playback: 'Play' }],
  ['mute off', { mute: 'OFF' }],
  ['thermostat', { thermostatSetPoint: 21, thermostatMode: 'HEAT' }],
  ['temperature and humidity sensor', { temperature: 19.5, humidity: 48.5 }],
];

describe('state/ messages', () => {
  it('match the contract and the golden fixture', async () => {
    const inputs: [string, Record<string, unknown>][] = [
      ...COMMAND_STATES.map(
        ([command, payload]): [string, Record<string, unknown>] => [
          `command ${command}`,
          { command, payload, acknowledge: true },
        ],
      ),
      ...FLOW_STATES.map(([name, state]): [string, Record<string, unknown>] => [
        `flow: ${name}`,
        { payload: { state } },
      ]),
    ];
    // One state node per input, each for its own device, so the debounce
    // cannot merge them.
    const client = await loadFlow([
      account(),
      ...inputs.map((_input, index) =>
        stateNode({ id: `state${String(index)}`, device: String(index + 1) }),
      ),
    ]);
    for (const [index, [, message]] of inputs.entries()) {
      helper.getNode(`state${String(index)}`).receive(message);
    }
    await tick(SETTLE_MS);

    const golden = inputs.map(([name], index): Golden => {
      const topic = `state/user/${String(index + 1)}`;
      const published = client.published.find((entry) => entry.topic === topic);
      expect(published, name).toBeDefined();
      if (published === undefined) return { name, topic, message: undefined };
      expectValid(published);
      const message = published.message as { messageId: string };
      expect(message.messageId).toMatch(UUID_V4);
      return {
        name,
        topic,
        message: {
          ...(withFixedInstall(message) as object),
          messageId: FIXED_UUID,
        },
      };
    });
    expect(client.published).toHaveLength(inputs.length);

    await matchGolden('state.json', golden);
  });
});
