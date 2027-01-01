/**
 * Characterisation: command node (alexa-smart-home-v3) with Google executions.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  anInstallId,
  commandNode,
  account,
  DEVICE,
  googleExecution,
  helper,
  loadFlow,
  nextOutput,
  out,
  outputFor,
  outputKeys,
  OUTPUT_HEAD,
  responseNode,
  tick,
  useNodeRed,
} from './red.js';

useNodeRed();

interface Case {
  label: string;
  command: string;
  params?: Record<string, unknown>;
  expected: { command: string; payload?: unknown; temperatureScale?: string };
}

const cases: Case[] = [
  {
    label: 'ActivateScene',
    command: 'ActivateScene',
    expected: { command: 'Activate', payload: 'ON' },
  },
  {
    label: 'BrightnessAbsolute',
    command: 'BrightnessAbsolute',
    params: { brightness: 40 },
    expected: { command: 'SetBrightness', payload: 40 },
  },
  {
    label: 'ColorAbsolute (temperature)',
    command: 'ColorAbsolute',
    params: { color: { temperature: 3000 } },
    expected: { command: 'SetColorTemperature', payload: 3000 },
  },
  {
    label: 'ColorAbsolute (spectrumHSV)',
    command: 'ColorAbsolute',
    params: { color: { spectrumHSV: { hue: 120, saturation: 1, value: 0.5 } } },
    expected: {
      command: 'SetColor',
      payload: { hue: 120, saturation: 1, brightness: 0.5 },
    },
  },
  {
    label: 'LockUnlock (lock)',
    command: 'LockUnlock',
    params: { lock: true },
    expected: { command: 'Lock', payload: 'Lock' },
  },
  {
    label: 'LockUnlock (unlock)',
    command: 'LockUnlock',
    params: { lock: false },
    expected: { command: 'Unlock', payload: 'Unlock' },
  },
  {
    label: 'mediaPause',
    command: 'mediaPause',
    expected: { command: 'Pause' },
  },
  {
    label: 'mediaResume',
    command: 'mediaResume',
    expected: { command: 'Play' },
  },
  { label: 'mediaNext', command: 'mediaNext', expected: { command: 'Next' } },
  {
    label: 'mediaPrevious',
    command: 'mediaPrevious',
    expected: { command: 'Previous' },
  },
  { label: 'mediaStop', command: 'mediaStop', expected: { command: 'Stop' } },
  {
    label: 'mediaSeekRelative (back)',
    command: 'mediaSeekRelative',
    params: { relativePositionMs: -10000 },
    expected: { command: 'Rewind' },
  },
  {
    label: 'mediaSeekRelative (forward)',
    command: 'mediaSeekRelative',
    params: { relativePositionMs: 10000 },
    expected: { command: 'FastForward' },
  },
  {
    label: 'mediaSeekToPosition (start over)',
    command: 'mediaSeekToPosition',
    params: { absPositionMs: 0 },
    expected: { command: 'StartOver' },
  },
  {
    label: 'mute',
    command: 'mute',
    params: { mute: true },
    expected: { command: 'SetMute', payload: 'ON' },
  },
  {
    label: 'OnOff (on)',
    command: 'OnOff',
    params: { on: true },
    expected: { command: 'TurnOn', payload: 'ON' },
  },
  {
    label: 'OnOff (off)',
    command: 'OnOff',
    params: { on: false },
    expected: { command: 'TurnOff', payload: 'OFF' },
  },
  {
    label: 'OpenClose',
    command: 'OpenClose',
    params: { openPercent: 30 },
    expected: { command: 'SetRangeValue', payload: 30 },
  },
  {
    label: 'OpenCloseRelative',
    command: 'OpenCloseRelative',
    params: { openRelativePercent: -10 },
    expected: { command: 'AdjustRangeValue', payload: -10 },
  },
  {
    label: 'SetFanSpeed',
    command: 'SetFanSpeed',
    params: { fanSpeed: 'S3' },
    // As 0.4.68: the speed's name, a string.
    expected: { command: 'SetRangeValue', payload: 'S3' },
  },
  {
    label: 'selectChannel',
    command: 'selectChannel',
    params: { channelNumber: '101' },
    expected: { command: 'ChangeChannel', payload: '101' },
  },
  {
    label: 'SetInput',
    command: 'SetInput',
    params: { newInput: 'HDMI 1' },
    expected: { command: 'SelectInput', payload: 'HDMI 1' },
  },
  {
    label: 'setVolume',
    command: 'setVolume',
    params: { volumeLevel: 20 },
    expected: { command: 'SetVolume', payload: 20 },
  },
  {
    label: 'ThermostatTemperatureSetpoint',
    command: 'ThermostatTemperatureSetpoint',
    params: { thermostatTemperatureSetpoint: 21 },
    expected: {
      command: 'SetTargetTemperature',
      payload: 21,
      temperatureScale: 'CELSIUS',
    },
  },
  {
    label: 'ThermostatSetMode',
    command: 'ThermostatSetMode',
    params: { thermostatMode: 'heat' },
    expected: { command: 'SetThermostatMode', payload: 'HEAT' },
  },
  {
    label: 'volumeRelative',
    command: 'volumeRelative',
    params: { relativeSteps: -2 },
    expected: { command: 'AdjustVolume', payload: -2 },
  },
];

describe('Google execution mapping', () => {
  it.each(cases.map((testCase) => [testCase.label, testCase]))(
    '%s',
    async (_label, testCase) => {
      const client = await loadFlow([account(), commandNode(), out()]);
      const got = nextOutput();
      client.deliver(
        'command/user/42',
        googleExecution(testCase.command, testCase.params),
      );
      const output = await got;
      expect(output).toMatchObject({
        topic: 'kitchen',
        name: 'Kitchen Light',
        _messageId: 'req-1',
        _endpointId: DEVICE,
        _confId: 'conf',
        acknowledge: true,
        ...testCase.expected,
      });
      if (!('payload' in testCase.expected))
        expect(output.payload).toBeUndefined();
      // Google messages carry the raw params, and temperatureScale only for setpoints.
      expect(output.params).toEqual(testCase.params ?? {});
      if (!('temperatureScale' in testCase.expected))
        expect(output).not.toHaveProperty('temperatureScale');
      expect(client.published).toEqual([
        expect.objectContaining({
          topic: 'response/user/42',
          message: {
            messageId: 'req-1',
            success: true,
            auto: true,
            installId: anInstallId,
          },
        }),
      ]);
    },
  );

  it.each([
    [
      'an unsupported command',
      'Dock',
      {},
      'Google command "action.devices.commands.Dock" is not supported by this node',
    ],
    ...['TemperatureRelative', 'BrightnessRelative', 'returnChannel'].map(
      (command): [string, string, Record<string, unknown>, string] => [
        `the command ${command}`,
        command,
        {},
        `Google command "action.devices.commands.${command}" is not supported by this node`,
      ],
    ),
    [
      'params it cannot read',
      'BrightnessAbsolute',
      {},
      'Google command "action.devices.commands.BrightnessAbsolute" is not supported by this node',
    ],
  ])(
    '%s: warns, emits nothing, answers as failed at once',
    async (_label, command, params, warning) => {
      const client = await loadFlow([account(), commandNode(), out()]);
      const warn = vi.spyOn(helper.getNode('cmd'), 'warn');
      const received: unknown[] = [];
      helper
        .getNode('out')
        .on('input', (message: unknown) => received.push(message));
      client.deliver('command/user/42', googleExecution(command, params));
      await tick();
      expect(warn).toHaveBeenCalledWith(warning);
      expect(received).toEqual([]);
      expect(client.published).toEqual([
        expect.objectContaining({
          topic: 'response/user/42',
          message: {
            messageId: 'req-1',
            success: false,
            reason: 'unsupported',
            installId: anInstallId,
          },
        }),
      ]);
      expect(warn).toHaveBeenCalledOnce();
    },
  );
});

describe('multi-device executions', () => {
  it('each device receives its own _endpointId', async () => {
    const client = await loadFlow([
      account(),
      commandNode({ device: '43' }),
      out(),
    ]);
    const got = nextOutput();
    client.deliver(
      'command/user/43',
      googleExecution(
        'OnOff',
        { on: true },
        { id: '43', devices: ['42', '43'] },
      ),
    );
    const output = await got;
    expect(output._endpointId).toBe('43');
    expect(client.published[0]?.topic).toBe('response/user/43');
  });

  it('a Response node acknowledges the device that received the command', async () => {
    const client = await loadFlow([
      account(),
      commandNode({ device: '43', acknowledge: false, wires: [['resp']] }),
      responseNode(),
    ]);
    client.deliver(
      'command/user/43',
      googleExecution(
        'OnOff',
        { on: true },
        { id: '43', devices: ['42', '43'] },
      ),
    );
    await tick();
    expect(client.published).toEqual([
      expect.objectContaining({
        topic: 'response/user/43',
        message: { messageId: 'req-1', success: false, installId: anInstallId },
      }),
    ]);
  });
});

describe('output message', () => {
  it('keeps the order of its properties', async () => {
    const output = await outputFor(
      googleExecution('BrightnessAbsolute', { brightness: 40 }),
    );
    expect(outputKeys(output)).toEqual([
      ...OUTPUT_HEAD,
      'params',
      'payload',
      'assistant',
      'acknowledge',
    ]);
    expect(output.assistant).toBe('google');
  });
});

describe('repeated commands under one request ID', () => {
  it('passes on two brightness values under one request ID, and ignores a replay', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    const received: { payload?: unknown }[] = [];
    helper
      .getNode('out')
      .on('input', (message: { payload?: unknown }) => received.push(message));
    client.deliver(
      'command/user/42',
      googleExecution('BrightnessAbsolute', { brightness: 20 }),
    );
    client.deliver(
      'command/user/42',
      googleExecution('BrightnessAbsolute', { brightness: 80 }),
    );
    // The same message again: a repeat.
    client.deliver(
      'command/user/42',
      googleExecution('BrightnessAbsolute', { brightness: 80 }),
    );
    await tick();
    expect(received.map(({ payload }) => payload)).toEqual([20, 80]);
    expect(
      client.published.map(({ topic, message }) => ({ topic, message })),
    ).toEqual([
      {
        topic: 'response/user/42',
        message: {
          messageId: 'req-1',
          success: true,
          auto: true,
          installId: anInstallId,
        },
      },
      {
        topic: 'response/user/42',
        message: {
          messageId: 'req-1',
          success: true,
          auto: true,
          installId: anInstallId,
        },
      },
    ]);
  });
});
