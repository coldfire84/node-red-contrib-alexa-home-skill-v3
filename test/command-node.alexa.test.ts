/**
 * The command node (alexa-smart-home-v3) with Alexa directives: what it
 * emits and answers for each, as version 0.4.68 did.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  anInstallId,
  alexaDirective,
  alexaNode,
  commandNode,
  account,
  DEVICE,
  helper,
  loadFlow,
  nextOutput,
  out,
  outputFor,
  outputKeys,
  OUTPUT_HEAD,
  stateNode,
  tick,
  USER,
  useNodeRed,
} from './red.js';

useNodeRed();

interface Case {
  name: string;
  payload?: Record<string, unknown>;
  expected: unknown;
  extra?: Record<string, unknown>;
  label?: string;
}

const cases: Case[] = [
  { name: 'Activate', expected: 'ON' },
  {
    name: 'AdjustBrightness',
    payload: { brightnessDelta: -25 },
    expected: -25,
  },
  { name: 'AdjustPercentage', payload: { percentageDelta: 10 }, expected: 10 },
  { name: 'AdjustRangeValue', payload: { rangeValueDelta: 2 }, expected: 2 },
  {
    name: 'AdjustTargetTemperature',
    payload: { targetSetpointDelta: { value: 2, scale: 'CELSIUS' } },
    expected: 2,
    extra: { temperatureScale: 'CELSIUS' },
  },
  {
    name: 'AdjustVolume',
    label: 'AdjustVolume (StepSpeaker)',
    payload: { volumeSteps: 5 },
    expected: 5,
  },
  {
    name: 'AdjustVolume',
    label: 'AdjustVolume (Speaker)',
    payload: { volume: -10 },
    expected: -10,
  },
  {
    name: 'ChangeChannel',
    label: 'ChangeChannel (number)',
    payload: { channel: { number: '101' }, channelMetadata: {} },
    expected: '101',
  },
  {
    name: 'ChangeChannel',
    label: 'ChangeChannel (name)',
    payload: { channel: {}, channelMetadata: { name: 'BBC 1' } },
    expected: 'BBC 1',
  },
  { name: 'DecreaseColorTemperature', expected: 'DecreaseColorTemperature' },
  { name: 'FastForward', expected: 'FastForward' },
  { name: 'IncreaseColorTemperature', expected: 'IncreaseColorTemperature' },
  { name: 'Lock', expected: 'Lock' },
  { name: 'Next', expected: 'Next' },
  { name: 'Pause', expected: 'Pause' },
  { name: 'Play', expected: 'Play' },
  { name: 'Previous', expected: 'Previous' },
  { name: 'Rewind', expected: 'Rewind' },
  { name: 'SelectInput', payload: { input: 'HDMI1' }, expected: 'HDMI1' },
  { name: 'SetBrightness', payload: { brightness: 75 }, expected: 75 },
  {
    name: 'SetColor',
    payload: { color: { hue: 350.5, saturation: 0.7138, brightness: 0.6524 } },
    expected: { hue: 350.5, saturation: 0.7138, brightness: 0.6524 },
  },
  {
    name: 'SetColorTemperature',
    payload: { colorTemperatureInKelvin: 5000 },
    expected: 5000,
  },
  { name: 'SetMode', payload: { mode: 'Wash.Cycle' }, expected: 'Wash.Cycle' },
  {
    name: 'SetMute',
    label: 'SetMute (true)',
    payload: { mute: true },
    expected: 'ON',
  },
  {
    name: 'SetMute',
    label: 'SetMute (false)',
    payload: { mute: false },
    expected: 'OFF',
  },
  { name: 'SetPercentage', payload: { percentage: 74 }, expected: 74 },
  { name: 'SetRangeValue', payload: { rangeValue: 7 }, expected: 7 },
  {
    name: 'SetTargetTemperature',
    payload: { targetSetpoint: { value: 21, scale: 'CELSIUS' } },
    expected: 21,
    extra: { temperatureScale: 'CELSIUS' },
  },
  {
    name: 'SetThermostatMode',
    payload: { thermostatMode: { value: 'HEAT' } },
    expected: 'HEAT',
  },
  { name: 'SetVolume', payload: { volume: 50 }, expected: 50 },
  { name: 'StartOver', expected: 'StartOver' },
  { name: 'Stop', expected: 'Stop' },
  { name: 'TurnOff', expected: 'OFF' },
  { name: 'TurnOn', expected: 'ON' },
  { name: 'Unlock', expected: 'Unlock' },
];

describe('Alexa directive mapping', () => {
  it.each(cases.map((testCase) => [testCase.label ?? testCase.name, testCase]))(
    '%s',
    async (_label, testCase) => {
      const client = await loadFlow([account(), commandNode(), out()]);
      const got = nextOutput();
      client.deliver(
        'command/' + USER + '/' + DEVICE,
        alexaDirective(testCase.name, testCase.payload),
      );
      const output = await got;
      expect(output).toMatchObject({
        topic: 'kitchen',
        name: 'Kitchen Light',
        _messageId: 'msg-' + testCase.name,
        _endpointId: DEVICE,
        _confId: 'conf',
        command: testCase.name,
        extraInfo: { room: 'kitchen' },
        payload: testCase.expected,
        acknowledge: true,
        ...testCase.extra,
      });
    },
  );
});

describe('acknowledgement', () => {
  it('auto-acknowledge publishes success to response/<user>/<device>', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    const got = nextOutput();
    client.deliver('command/user/42', alexaDirective('TurnOn'));
    await got;
    expect(client.published).toEqual([
      expect.objectContaining({
        topic: 'response/user/42',
        message: {
          messageId: 'msg-TurnOn',
          success: true,
          installId: anInstallId,
        },
      }),
    ]);
  });

  it('with auto-acknowledge off, emits acknowledge:false and publishes nothing', async () => {
    const client = await loadFlow([
      account(),
      commandNode({ acknowledge: false }),
      out(),
    ]);
    const got = nextOutput();
    client.deliver('command/user/42', alexaDirective('TurnOn'));
    expect((await got).acknowledge).toBe(false);
    expect(client.published).toEqual([]);
  });

  it('unsupported directive: warns, emits nothing, answers as failed at once', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    const node = helper.getNode('cmd');
    const warn = vi.spyOn(node, 'warn');
    const received: unknown[] = [];
    helper
      .getNode('out')
      .on('input', (message: unknown) => received.push(message));
    client.deliver('command/user/42', alexaDirective('ReportState'));
    await tick();
    expect(warn).toHaveBeenCalledWith(
      'Alexa directive "ReportState" is not supported by this node',
    );
    expect(received).toEqual([]);
    expect(client.published).toEqual([
      expect.objectContaining({
        topic: 'response/user/42',
        message: {
          messageId: 'msg-ReportState',
          success: false,
          installId: anInstallId,
        },
      }),
    ]);
  });

  it('a directive delivered twice is passed on and acknowledged once', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    const received: unknown[] = [];
    helper
      .getNode('out')
      .on('input', (message: unknown) => received.push(message));
    client.deliver('command/user/42', alexaDirective('TurnOn'));
    client.deliver('command/user/42', alexaDirective('TurnOn'));
    await tick();
    expect(received).toHaveLength(1);
    expect(client.published).toEqual([
      expect.objectContaining({
        topic: 'response/user/42',
        message: {
          messageId: 'msg-TurnOn',
          success: true,
          installId: anInstallId,
        },
      }),
    ]);
  });
});

describe('output message', () => {
  it('keeps the order of its properties', async () => {
    const output = await outputFor(
      alexaDirective('SetTargetTemperature', {
        targetSetpoint: { value: 21, scale: 'CELSIUS' },
      }),
    );
    expect(outputKeys(output)).toEqual([
      ...OUTPUT_HEAD,
      'extraInfo',
      'payload',
      'temperatureScale',
      'assistant',
      'acknowledge',
    ]);
    expect(output.assistant).toBe('alexa');
  });
});

describe('configuration', () => {
  it('a command node without an account warns and closes', async () => {
    await helper.load(alexaNode, [commandNode({ conf: 'missing' }), out()]);
    expect(JSON.stringify(helper.log().args)).toContain(
      'Unable to register device node, account not configured!',
    );
    await expect(helper.getNode('cmd').close(true)).resolves.toBeUndefined();
  });
});

describe('a command that changes nothing', () => {
  /** A TurnOn directive with its own message ID. */
  const turnOn = (messageId: string) => {
    const directive = alexaDirective('TurnOn') as {
      directive: { header: Record<string, unknown> };
    };
    return {
      directive: {
        ...directive.directive,
        header: { ...directive.directive.header, messageId },
      },
    };
  };

  it('is passed on and acknowledged under each new ID, and once per ID', async () => {
    const client = await loadFlow([
      account(),
      commandNode(),
      stateNode(),
      out(),
    ]);
    // The device is already on.
    helper.getNode('state').receive({ payload: { state: { power: 'ON' } } });
    await tick();
    const received: unknown[] = [];
    helper
      .getNode('out')
      .on('input', (message: unknown) => received.push(message));
    client.deliver('command/user/42', turnOn('m-a'));
    client.deliver('command/user/42', turnOn('m-b'));
    client.deliver('command/user/42', turnOn('m-a'));
    client.deliver('command/user/42', turnOn('m-b'));
    await tick();
    expect(received).toHaveLength(2);
    expect(
      client.published
        .filter(({ topic }) => topic.startsWith('response/'))
        .map(({ message }) => message),
    ).toEqual([
      { messageId: 'm-a', success: true, installId: anInstallId },
      { messageId: 'm-b', success: true, installId: anInstallId },
    ]);
  });
});
