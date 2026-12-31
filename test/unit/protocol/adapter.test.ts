import { describe, expect, it } from 'vitest';

import {
  MAX_INBOUND_BYTES,
  mqttAdapter,
} from '../../../src/protocol/adapter.js';
import {
  parseAvailabilityTopic,
  validateAvailabilityPayload,
} from '../../contract/messages.js';

const bytes = (value: unknown): Uint8Array =>
  new TextEncoder().encode(
    typeof value === 'string' ? value : JSON.stringify(value),
  );

const BOB = {
  username: 'bob',
  password: 'pw',
  host: 'mq.example',
  installId: '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
  addInVersion: '0.5.0',
} as const;

describe('mqttAdapter.connectPlan', () => {
  it('uses tag-instance as the client ID and subscribes to commands, notifications and the service availability', () => {
    expect(
      mqttAdapter.connectPlan({
        username: 'bob',
        password: 'pw',
        host: 'mq.example',
        installId: '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
        addInVersion: '0.5.0',
      }),
    ).toEqual({
      host: 'mq.example',
      username: 'bob',
      password: 'pw',
      clientId: 'bob-nrash-0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
      subscriptions: [
        { filter: 'command/bob/#', qos: 0 },
        { filter: 'notification/bob/#', qos: 1 },
      ],
      platform: { filter: 'availability/platform', qos: 1 },
      availability: {
        online: expect.any(Function) as unknown,
        listProblem: expect.any(Function) as unknown,
        offline: {
          topic: 'availability/bob/0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
          payload: '',
          retain: true,
          qos: 0,
        },
      },
    });
  });

  it('lists the devices in the online message', () => {
    const plan = mqttAdapter.connectPlan(BOB);
    expect(plan.availability?.online(['1', '42'])).toEqual({
      topic: 'availability/bob/0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
      payload:
        '{"status":"online","schema":1,"type":"node-red","version":"0.5.0","devices":["1","42"]}',
      retain: true,
      qos: 1,
    });
    expect(plan.availability?.online([]).payload).toBe(
      '{"status":"online","schema":1,"type":"node-red","version":"0.5.0","devices":[]}',
    );
  });

  it('sends availability messages that match the contract', () => {
    const plan = mqttAdapter.connectPlan({
      username: 'bob',
      password: 'pw',
      host: 'mq.example',
      installId: '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
      addInVersion: '0.5.0',
      runId: '7c1b2a3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    });
    const online = plan.availability?.online(['42', 'lamp-1']);
    expect(parseAvailabilityTopic(online?.topic ?? '')).toEqual({
      username: 'bob',
      installId: '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
    });
    expect(plan.clientId).toBe(
      'bob-nrash-0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
    );
    expect(validateAvailabilityPayload(online?.payload ?? 'x')).toEqual({
      ok: true,
      value: {
        status: 'online',
        schema: 1,
        type: 'node-red',
        version: '0.5.0',
        runId: '7c1b2a3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        devices: ['42', 'lamp-1'],
      },
    });
    expect(
      validateAvailabilityPayload(plan.availability?.offline.payload ?? 'x'),
    ).toEqual({ ok: true, value: null });
  });

  it.each(['', 'a/b', 'a+b', 'a#'])(
    'reports no availability for a username that cannot form a topic (%j)',
    (username) => {
      const plan = mqttAdapter.connectPlan({
        username,
        password: 'pw',
        host: 'mq.example',
        installId: '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
        addInVersion: '0.5.0',
      });
      expect(plan).not.toHaveProperty('availability');
    },
  );

  it('keeps an unset username in the topics, as before', () => {
    const plan = mqttAdapter.connectPlan({
      username: undefined,
      password: undefined,
      host: 'mq.example',
      installId: '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
      addInVersion: '0.5.0',
    });
    expect(plan.clientId).toBe('nrash-0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908');
    expect(plan).not.toHaveProperty('availability');
    expect(plan.subscriptions.map(({ filter }) => filter)).toEqual([
      'command/undefined/#',
      'notification/undefined/#',
    ]);
  });
});

describe('mqttAdapter.decode', () => {
  const decode = (
    topic: string,
    value: unknown,
    delivery: {
      readonly username?: string;
      readonly isRetained?: boolean;
    } = {},
  ) =>
    mqttAdapter.decode(topic, bytes(value), {
      username: 'u',
      isRetained: false,
      ...delivery,
    });

  const alexa = (endpointId: unknown, messageId: unknown = 'm-1') => ({
    directive: {
      header: { name: 'TurnOn', messageId },
      endpoint: { endpointId },
      payload: {},
    },
  });

  const google = (
    id: unknown,
    command = 'action.devices.commands.OnOff',
    params: unknown = { on: true },
  ) => ({
    requestId: 'r-1',
    id,
    execution: { devices: [{ id }], execution: [{ command, params }] },
  });

  it('ignores a retained command, with a warning', () => {
    expect(
      decode('command/u/42', alexa('42'), { isRetained: true }),
    ).toStrictEqual([
      {
        kind: 'invalid',
        warning:
          'Ignoring a retained MQTT message on command topic command/u/42: commands are acted on only when they are sent',
      },
    ]);
  });

  it('reads a retained notification', () => {
    const message = { schema: 1, severity: 'warn', message: 'hello' };
    expect(
      decode('notification/u/user/1', message, { isRetained: true }),
    ).toStrictEqual([
      { kind: 'notice', notice: { severity: 'warn', message: 'hello' } },
    ]);
  });

  it('reads an Alexa directive and the message ID to answer with', () => {
    const message = alexa('42');
    expect(decode('command/u/42', message)).toStrictEqual([
      {
        kind: 'command',
        endpointId: '42',
        messageId: 'm-1',
        commandId: '["alexa","m-1","42"]',
        message,
      },
    ]);
  });

  it('reads a Google execution and the request ID to answer with', () => {
    const message = google('43');
    expect(decode('command/u/43', message)).toStrictEqual([
      {
        kind: 'command',
        endpointId: '43',
        messageId: 'r-1',
        commandId: JSON.stringify([
          'google',
          'r-1',
          '43',
          message.execution.execution,
        ]),
        message,
      },
    ]);
  });

  it.each([
    ['007', 'command/u/7', alexa('007')],
    ['7 as a number', 'command/u/7', alexa(7)],
    ['7 for a zero-padded topic', 'command/u/007', alexa('7')],
    ['007 from Google', 'command/u/7', google('007')],
    ['7 as a number from Google', 'command/u/7', google(7)],
  ])(
    'reads a command whose endpoint ID is the same device spelled %s, as the service passes it on',
    (_name, topic, message) => {
      const [inbound] = decode(topic, message);
      expect(inbound?.kind).toBe('command');
    },
  );

  it('tells two long digit IDs apart only by the same rules as the service', () => {
    // Past 15 digits the service reads no number: only the same text matches.
    const long = '1'.repeat(16);
    expect(decode(`command/u/${long}`, alexa(long))[0]?.kind).toBe('command');
    expect(decode(`command/u/${long}`, alexa(`0${long}`))[0]?.kind).toBe(
      'invalid',
    );
  });

  it('records no command ID for a command whose fields cannot be read, so a retry is not a repeat', () => {
    const refused = {
      directive: {
        header: { name: 'SetBrightness', messageId: 'm-9' },
        endpoint: { endpointId: '42' },
        payload: { brightness: 'bright' },
      },
    };
    const [inbound] = decode('command/u/42', refused);
    expect(inbound).toMatchObject({ kind: 'command', messageId: 'm-9' });
    expect(inbound?.kind === 'command' && inbound.commandId).toBeUndefined();
    const refusedGoogle = decode('command/u/42', {
      requestId: 'r-9',
      id: '42',
      execution: {
        execution: [{ command: 'action.devices.commands.OnOff', params: {} }],
      },
    });
    expect(
      refusedGoogle[0]?.kind === 'command' && refusedGoogle[0].commandId,
    ).toBeUndefined();
  });

  it('tells commands apart by ID, device and, for Google, the whole execution', () => {
    const commandIdOf = (topic: string, message: unknown): unknown => {
      const [inbound] = decode(topic, message);
      return inbound?.kind === 'command' ? inbound.commandId : 'none';
    };
    const brightness = 'action.devices.commands.BrightnessAbsolute';
    const ids = [
      commandIdOf('command/u/1', google('1')),
      commandIdOf('command/u/2', google('2')),
      commandIdOf('command/u/1', google('1', brightness, { brightness: 20 })),
      commandIdOf('command/u/1', google('1', brightness, { brightness: 80 })),
    ];
    expect(new Set(ids).size).toBe(4);
    // A replay is the same message, so the same identity.
    expect(
      commandIdOf('command/u/1', google('1', brightness, { brightness: 80 })),
    ).toBe(ids[3]);
    // No usable ID: never taken for a repeat.
    expect(
      commandIdOf('command/u/1', { ...google('1'), requestId: '' }),
    ).toBeUndefined();
    expect(commandIdOf('command/u/1', alexa('1', 7))).toBeUndefined();
  });

  it.each([
    ['another device in the directive', 'command/u/42', alexa('43')],
    ['a fraction for the endpoint ID', 'command/u/42', alexa(42.5)],
    ['a negative endpoint ID', 'command/u/42', alexa(-42)],
    ['a list for the endpoint ID', 'command/u/42', alexa(['42'])],
    ['another zero-padded device', 'command/u/42', alexa('0043')],
    ['another zero-padded Google device', 'command/u/42', google('043')],
    ['another device in the execution', 'command/u/42', google('43')],
    [
      'no endpoint',
      'command/u/42',
      { directive: { header: { name: 'TurnOn' }, payload: {} } },
    ],
    [
      'no header name',
      'command/u/42',
      { directive: { endpoint: { endpointId: '42' }, payload: {} } },
    ],
    [
      'no directive payload',
      'command/u/42',
      {
        directive: {
          header: { name: 'TurnOn' },
          endpoint: { endpointId: '42' },
        },
      },
    ],
    ['a directive that is not an object', 'command/u/42', { directive: 'x' }],
    [
      'an execution without a command',
      'command/u/42',
      { requestId: 'r', id: '42', execution: {} },
    ],
    [
      'params that are not an object',
      'command/u/42',
      google('42', 'action.devices.commands.OnOff', 'on'),
    ],
    ['neither a directive nor an execution', 'command/u/42', {}],
  ])('ignores a command with %s, with a warning', (_name, topic, message) => {
    expect(decode(topic, message)).toEqual([
      {
        kind: 'invalid',
        warning: expect.stringMatching(
          /^Ignoring a command on topic command\/u\/42: /u,
        ) as unknown,
      },
    ]);
  });

  it('reads user notifications and ignores other severities at debug level', () => {
    expect(
      decode('notification/u/user/42', {
        schema: 1,
        severity: 'error',
        message: 'x',
      }),
    ).toEqual([
      { kind: 'notice', notice: { severity: 'error', message: 'x' } },
    ]);
    expect(
      decode('notification/u/user/account', {
        schema: 1,
        severity: 'info',
        message: 'x',
      }),
    ).toEqual([
      {
        kind: 'ignored',
        detail: expect.stringContaining(
          'Ignoring a notification on notification/u/user/account: /severity',
        ) as unknown,
      },
    ]);
  });

  it('reads the device list revision', () => {
    expect(
      decode('notification/u/system/devices', {
        schema: 1,
        type: 'devices.changed',
        revision: 7,
        time: '2026-12-29T15:00:00.000Z',
      }),
    ).toEqual([{ kind: 'devices-changed', revision: 7 }]);
  });

  it('reads an empty payload on the devices topic as a cleared revision', () => {
    expect(
      mqttAdapter.decode('notification/u/system/devices', new Uint8Array(), {
        username: 'u',
        isRetained: false,
      }),
    ).toEqual([{ kind: 'devices-changed', revision: undefined }]);
  });

  it('removes direction and zero-width characters from an alert', () => {
    expect(
      decode('notification/u/user/account', {
        schema: 1,
        severity: 'warn',
        message: 'a\u{61C}b\u{200B}c\u{200C}d\u{200D}e\u{FEFF}f\u{202E}g',
      }),
    ).toEqual([
      { kind: 'notice', notice: { severity: 'warn', message: 'abcdefg' } },
    ]);
  });

  it.each([
    ['an empty payload', 'notification/u/user/account', ''],
    [
      'an empty payload for another account',
      'notification/bob/system/devices',
      '',
    ],
    ['an empty payload for another name', 'notification/u/system/other', ''],
    ['an unknown kind', 'notification/u/control/devices', '{"schema":1}'],
    [
      'an unknown name',
      'notification/u/system/request',
      '{"schema":1,"type":"x"}',
    ],
    [
      'an unknown type',
      'notification/u/system/devices',
      '{"schema":1,"type":"devices.deleted"}',
    ],
    [
      'a higher schema',
      'notification/u/system/devices',
      '{"schema":2,"type":"devices.changed","revision":1,"time":"t"}',
    ],
    ['too many levels', 'notification/u/system/devices/x', '{"schema":1}'],
    ['another account', 'notification/bob/user/1', '{"schema":1}'],
    ['not JSON', 'notification/u/user/1', 'hello'],
  ])(
    'ignores %s on the notification topic at debug level',
    (_name, topic, raw) => {
      const result = mqttAdapter.decode(topic, new TextEncoder().encode(raw), {
        username: 'u',
        isRetained: false,
      });
      expect(result).toEqual([
        {
          kind: 'ignored',
          detail: expect.stringMatching(
            /^Ignoring a notification on /u,
          ) as unknown,
        },
      ]);
    },
  );

  it('ignores an oversized notification at debug level, before parsing it', () => {
    const big = new Uint8Array(MAX_INBOUND_BYTES + 1).fill(0x20);
    expect(
      mqttAdapter.decode('notification/u/user/1', big, {
        username: 'u',
        isRetained: false,
      }),
    ).toEqual([
      {
        kind: 'ignored',
        detail: expect.stringContaining('more than 8192') as unknown,
      },
    ]);
  });

  it('shows alert text as one plain line of at most 1000 characters', () => {
    const escape = String.fromCodePoint(0x1b);
    const [inbound] = decode('notification/u/user/1', {
      schema: 1,
      severity: 'warn',
      message: `line one\n${escape}[31mred${String.fromCodePoint(0x20_2e)} ${'x'.repeat(2000)}`,
    });
    const message = inbound?.kind === 'notice' ? inbound.notice.message : '';
    expect(message.startsWith('line one [31mred x')).toBe(true);
    expect(Array.from(message)).toHaveLength(1000);
    expect(message.endsWith('…')).toBe(true);
  });

  it.each([
    ['a topic word inside the username', 'command/messageboard/42', 'u'],
    ['another account', 'command/bob/42', 'u'],
    ['too many levels', 'command/u/42/x', 'u'],
    ['too few levels', 'command/u', 'u'],
    ['another kind', 'state/u/42', 'u'],
  ])('ignores a topic with %s', (_name, topic, username) => {
    const [inbound, ...rest] = decode(topic, alexa('42'), { username });
    expect(rest).toEqual([]);
    expect(inbound).toEqual({
      kind: 'invalid',
      warning: `Ignoring an MQTT message on unexpected topic ${topic}`,
    });
  });

  it('never reads a message/ topic: this version does not subscribe to it', () => {
    const message = { ...alexa('42'), severity: 'warn', message: 'hi' };
    expect(decode('message/u/42', message)).toEqual([
      {
        kind: 'invalid',
        warning: 'Ignoring an MQTT message on unexpected topic message/u/42',
      },
    ]);
  });

  it('never reads a command on a notification topic', () => {
    expect(decode('notification/u/user/42', alexa('42'))).toEqual([
      {
        kind: 'ignored',
        detail: expect.stringContaining('no schema number') as unknown,
      },
    ]);
  });

  it('ignores a payload over the size limit before parsing it', () => {
    const big = new Uint8Array(MAX_INBOUND_BYTES + 1).fill(0x20);
    expect(
      mqttAdapter.decode('command/u/42', big, {
        username: 'u',
        isRetained: false,
      }),
    ).toEqual([
      {
        kind: 'invalid',
        warning: expect.stringContaining(
          `${String(MAX_INBOUND_BYTES + 1)} bytes`,
        ) as unknown,
      },
    ]);
  });

  it.each([
    ['{', /^Ignoring malformed MQTT message on topic command\/u\/1: /],
    ['7', /^Ignoring non-object MQTT message on topic command\/u\/1$/],
  ])('warns about %j', (raw, warning) => {
    const [inbound] = decode('command/u/1', raw);
    expect(inbound).toEqual({
      kind: 'invalid',
      warning: expect.stringMatching(warning) as unknown,
    });
  });
});

describe('mqttAdapter encoders', () => {
  it('encodes acknowledgements on response/', () => {
    expect(
      mqttAdapter.encodeAck('u', {
        messageId: 'm',
        endpointId: '42',
        success: true,
      }),
    ).toEqual({
      topic: 'response/u/42',
      payload: '{"messageId":"m","success":true}',
    });
  });

  it('encodes state on state/, keeping only contract properties', () => {
    const outbound = mqttAdapter.encodeState('u', {
      messageId: 's',
      endpointId: '42',
      state: { power: 'ON', other: 1 },
    });
    expect(outbound.topic).toBe('state/u/42');
    expect(JSON.parse(outbound.payload)).toEqual({
      messageId: 's',
      payload: { state: { power: 'ON' } },
    });
  });
});

describe('mqttAdapter.readCommand', () => {
  const directive = (name: string, payload: unknown = {}) => ({
    directive: {
      header: { name, messageId: 'm-1' },
      endpoint: { endpointId: '42', cookie: { room: 'hall' } },
      payload,
    },
  });

  it('reads an Alexa directive, mapped fields after the details', () => {
    const reading = mqttAdapter.readCommand(
      directive('SetTargetTemperature', {
        targetSetpoint: { value: 21, scale: 'CELSIUS' },
      }),
    );
    expect(reading).toEqual({
      kind: 'command',
      command: {
        messageId: 'm-1',
        endpointId: '42',
        fields: {
          command: 'SetTargetTemperature',
          extraInfo: { room: 'hall' },
          payload: 21,
          temperatureScale: 'CELSIUS',
          assistant: 'alexa',
        },
      },
    });
    expect(
      reading.kind === 'command' && Object.keys(reading.command.fields),
    ).toEqual([
      'command',
      'extraInfo',
      'payload',
      'temperatureScale',
      'assistant',
    ]);
  });

  it('warns about an unsupported Alexa directive', () => {
    expect(mqttAdapter.readCommand(directive('ReportState'))).toEqual({
      kind: 'unsupported',
      warning: 'Alexa directive "ReportState" is not supported by this node',
    });
  });

  const execution = (command: string, params: Record<string, unknown>) => ({
    requestId: 'r-1',
    id: '43',
    execution: {
      devices: [{ id: '43' }],
      execution: [{ command: 'action.devices.commands.' + command, params }],
    },
  });

  it('reads a Google execution, renaming the command in place', () => {
    const message = execution('OnOff', { on: true });
    const reading = mqttAdapter.readCommand(message);
    expect(reading).toEqual({
      kind: 'command',
      command: {
        messageId: 'r-1',
        endpointId: '43',
        fields: {
          command: 'TurnOn',
          params: { on: true },
          payload: 'ON',
          assistant: 'google',
        },
      },
    });
    expect(
      reading.kind === 'command' && Object.keys(reading.command.fields),
    ).toEqual(['command', 'params', 'payload', 'assistant']);
  });

  it('passes on the params object itself, unchanged', () => {
    const params = { relativePositionMs: 0, absPositionMs: 0 };
    const message = execution('mediaSeekToPosition', params);
    const reading = mqttAdapter.readCommand(message);
    expect(reading.kind === 'command' && reading.command.fields.params).toBe(
      params,
    );
    expect(params).toStrictEqual({ relativePositionMs: 0, absPositionMs: 0 });
  });

  it('warns about an unsupported Google command', () => {
    expect(mqttAdapter.readCommand(execution('Nope', {}))).toEqual({
      kind: 'unsupported',
      warning:
        'Google command "action.devices.commands.Nope" is not supported by this node',
    });
  });

  it('throws for a message that is neither', () => {
    expect(() => mqttAdapter.readCommand({ id: '42' })).toThrow(TypeError);
  });
});

describe('mqttAdapter.decode: the service availability', () => {
  const decode = (payload: string, isRetained = true) =>
    mqttAdapter.decode('availability/platform', bytes(payload), {
      username: 'bob',
      isRetained,
    });

  it.each([
    [
      '{"schema":1,"status":"online","since":"2026-12-30T12:00:00.000Z"}',
      'online',
    ],
    ['{"schema":1,"status":"offline"}', 'offline'],
  ] as const)('reads %s, retained or not', (payload, status) => {
    expect(decode(payload)).toEqual([{ kind: 'platform', status }]);
    expect(decode(payload, false)).toEqual([{ kind: 'platform', status }]);
  });

  it('reads an empty payload as a cleared record', () => {
    expect(decode('')).toEqual([{ kind: 'platform', status: undefined }]);
  });

  it.each([
    'online',
    '{"schema":1,"status":"down"}',
    '{"schema":2,"status":"online"}',
    '{"status":"offline"}',
  ])('ignores %s at debug level, on one line', (payload) => {
    const [inbound] = decode(payload);
    expect(inbound).toMatchObject({
      kind: 'ignored',
      detail: expect.stringMatching(
        /^Ignoring the service's availability message: [^\n]+$/u,
      ) as unknown,
    });
  });

  it('reads only the two-level topic', () => {
    expect(
      mqttAdapter.decode(
        'availability/platform/x',
        bytes('{"schema":1,"status":"offline"}'),
        { username: 'bob', isRetained: true },
      ),
    ).toEqual([
      {
        kind: 'invalid',
        warning:
          'Ignoring an MQTT message on unexpected topic availability/platform/x',
      },
    ]);
  });
});
