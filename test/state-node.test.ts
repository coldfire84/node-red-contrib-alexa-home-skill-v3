/**
 * Characterisation: state node (alexa-smart-home-v3-state).
 *
 * The node debounces through a 250 ms interval and only publishes updates
 * older than 1000 ms. The tests fake setInterval and Date (the node's clock
 * reads them at call time) and move time on; one test keeps real timers to
 * record the latency baseline.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FakeMqttClient, Published } from './harness.js';
import { discoveryEndpoint } from './fixtures/devices.js';
import { httpsCalls, lastClient, setDevicesResponse } from './harness.js';
import {
  anInstallId,
  DEVICE,
  alexaDirective,
  alexaNode,
  commandNode,
  account,
  googleExecution,
  credentials,
  helper,
  loadFlow,
  out,
  stateNode,
  tick,
  useNodeRed,
} from './red.js';

useNodeRed();

afterEach(() => {
  vi.useRealTimers();
});

const byName = (left: string, right: string): number =>
  left.localeCompare(right);

const SETTLE_MS = 1600; // more than two state windows
/** The longest random wait before the known state is sent again. */
const RECOVERY_WAIT_MS = 30_000;

/** Loads the flow; with fake timers unless the test measures real time. */
async function setup({ realTimers = false } = {}): Promise<{
  client: FakeMqttClient;
  state: ReturnType<typeof helper.getNode>;
}> {
  const client = await loadFlow([
    account(),
    commandNode({ wires: [['state']] }),
    stateNode(),
    out(),
  ]);
  // After loading: Node-RED's own start-up uses real timers.
  if (!realTimers) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  }
  return { client: client, state: helper.getNode('state') };
}

const statePublishes = (client: FakeMqttClient): Published[] =>
  client.published.filter(({ topic }) => topic.startsWith('state/'));

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
}

describe('state snapshot on reconnect', () => {
  it('sends the known state again after availability when the connection comes back', async () => {
    const { client, state } = await setup();
    state.receive({ payload: { state: { power: 'ON', brightness: 80 } } });
    await settle();
    client.emit('offline');
    client.connected = false;
    // Reported while offline: not sent, but kept.
    state.receive({ payload: { state: { brightness: 30 } } });
    await settle();
    expect(statePublishes(client)).toHaveLength(1);
    const availabilityBefore = client.availability.length;
    client.simulateConnect();
    expect(client.availability).toHaveLength(availabilityBefore + 1);
    // The known state follows within the random wait of up to 30 s.
    await vi.advanceTimersByTimeAsync(RECOVERY_WAIT_MS);
    const reports = statePublishes(client);
    expect(reports).toHaveLength(2);
    expect(reports[1]?.message).toEqual({
      messageId: expect.stringMatching(/^[\da-f-]{36}$/) as unknown,
      installId: anInstallId,
      payload: { state: { brightness: 30, power: 'ON' } },
    });
    expect((reports[1]?.message as { messageId: string }).messageId).not.toBe(
      (reports[0]?.message as { messageId: string }).messageId,
    );
  });
});

describe('publishing', () => {
  it('publishes msg.payload.state to state/<user>/<device> at once', async () => {
    const { client, state } = await setup({ realTimers: true });
    const sent = Date.now();
    const published = new Promise<number>((resolve) =>
      client.once('_published', () => {
        resolve(Date.now());
      }),
    );
    state.receive({ payload: { state: { power: 'ON', brightness: 80 } } });
    const at = await published;
    const latency = at - sent;
    expect(latency).toBeLessThan(100);
    const [report] = statePublishes(client);
    expect(report?.topic).toBe('state/user/42');
    expect(report?.message).toEqual({
      messageId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ) as unknown,
      installId: anInstallId,
      payload: { state: { power: 'ON', brightness: 80 } },
    });
  }, 5000);

  it.each([
    ['SetBrightness', 50, { brightness: 50 }],
    ['TurnOn', 'ON', { power: 'ON' }],
    ['Lock', 'Lock', { lock: 'LOCKED' }],
    [
      'SetColor',
      { hue: 1, saturation: 0.5, brightness: 0.5 },
      { colorHue: 1, colorSaturation: 0.5, colorBrightness: 0.5 },
    ],
    ['SetTargetTemperature', 21, { thermostatSetPoint: 21 }],
    ['AdjustPercentage', 10, { percentageDelta: 10 }],
  ])(
    'maps command-node output %s to state',
    async (command, payload, expected) => {
      const { client, state } = await setup();
      state.receive({ command, payload, acknowledge: true });
      await settle();
      expect(
        statePublishes(client).map(
          (report) => (report.message as { payload: unknown }).payload,
        ),
      ).toEqual([{ state: expected }]);
    },
    5000,
  );

  it('reports Google "open the blind a bit more" as the new rangeValue', async () => {
    const { client, state } = await setup();
    state.receive({ payload: { state: { rangeValue: 40 } } });
    await settle();
    client.deliver(
      'command/user/42',
      googleExecution('OpenCloseRelative', { openRelativePercent: 5 }),
    );
    await settle();
    expect(
      statePublishes(client).map(
        (report) => (report.message as { payload: unknown }).payload,
      ),
    ).toEqual([{ state: { rangeValue: 40 } }, { state: { rangeValue: 45 } }]);
  }, 5000);

  it('sends nothing for Google thermostat mode "on" and warns once', async () => {
    const { client, state } = await setup();
    const warn = vi.spyOn(state, 'warn');
    for (let count = 0; count < 2; count += 1) {
      client.deliver(
        'command/user/42',
        googleExecution('ThermostatSetMode', { thermostatMode: 'on' }),
      );
    }
    await settle();
    expect(statePublishes(client)).toEqual([]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('SetThermostatMode ON is not reported.'),
    );
  }, 5000);

  it('converts mute "ON"/"OFF" to booleans', async () => {
    const { client, state } = await setup();
    state.receive({ payload: { state: { mute: 'ON' } } });
    await settle();
    expect(statePublishes(client)[0]?.message).toMatchObject({
      payload: { state: { mute: true } },
    });
  }, 5000);

  it('warns and drops command-node output when acknowledge is false', async () => {
    const { client, state } = await setup();
    const warn = vi.spyOn(state, 'warn');
    state.receive({ command: 'TurnOn', payload: 'ON', acknowledge: false });
    await settle();
    expect(statePublishes(client)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('state not sent: msg.acknowledge is not true.'),
    );
  }, 5000);

  it('logs stateless commands at debug level and drops them', async () => {
    const { client, state } = await setup();
    const log = vi.spyOn(state, 'debug');
    state.receive({ command: 'Play', payload: 'Play', acknowledge: true });
    await settle();
    expect(statePublishes(client)).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("'stateless' command received"),
    );
  }, 5000);
});

describe('device state', () => {
  const knownState = (): unknown =>
    (
      helper.getNode('conf') as unknown as {
        session: { deviceState(endpointId: string): unknown };
      }
    ).session.deviceState('42');

  it('keeps what the node receives, sampled when it arrives', async () => {
    const { state } = await setup();
    const receivedAt = Date.now();
    state.receive({ command: 'SetBrightness', payload: 50, acknowledge: true });
    // Sent at once, so no longer unsent.
    expect(knownState()).toStrictEqual({
      brightness: {
        value: 50,
        sampledAt: receivedAt,
        recorded: 1,
        isUnsent: false,
        source: 'flow',
      },
    });
    await settle();
    state.receive({ payload: { state: { power: 'ON' } } });
    expect(knownState()).toStrictEqual({
      brightness: {
        value: 50,
        sampledAt: receivedAt,
        recorded: 1,
        isUnsent: false,
        source: 'flow',
      },
      power: {
        value: 'ON',
        sampledAt: receivedAt + SETTLE_MS,
        recorded: 2,
        isUnsent: false,
        source: 'flow',
      },
    });
  });

  it('keeps nothing from an update it drops', async () => {
    const { state } = await setup();
    state.receive({ command: 'TurnOn', payload: 'ON', acknowledge: false });
    state.receive({ payload: { state: { power: 1 } } });
    expect(knownState()).toBeUndefined();
  });
});

describe('de-duplication and throttling', () => {
  it('drops an identical consecutive state payload', async () => {
    const { client, state } = await setup();
    state.receive({ payload: { state: { power: 'ON' } } });
    state.receive({ payload: { state: { power: 'ON' } } });
    await settle();
    expect(statePublishes(client)).toHaveLength(1);
  }, 5000);

  it('sends both updates when they have different keys', async () => {
    const { client, state } = await setup();
    state.receive({ payload: { state: { power: 'ON' } } });
    state.receive({ payload: { state: { brightness: 10 } } });
    await settle();
    expect(statePublishes(client)).toHaveLength(2);
  }, 5000);

  it('sends the first update at once and only the latest of the rest of the window', async () => {
    const { client, state } = await setup();
    state.receive({ payload: { state: { brightness: 10 } } });
    state.receive({ payload: { state: { brightness: 20 } } });
    state.receive({ payload: { state: { brightness: 30 } } });
    expect(statePublishes(client)).toHaveLength(1);
    await settle();
    expect(statePublishes(client).map(({ message }) => message)).toEqual([
      expect.objectContaining({ payload: { state: { brightness: 10 } } }),
      expect.objectContaining({ payload: { state: { brightness: 30 } } }),
    ]);
  }, 5000);

  it('sums changes within the window', async () => {
    const { client, state } = await setup();
    for (const payload of [10, 15, 5]) {
      state.receive({
        command: 'AdjustPercentage',
        payload,
        acknowledge: true,
      });
    }
    await settle();
    expect(statePublishes(client).map(({ message }) => message)).toEqual([
      expect.objectContaining({ payload: { state: { percentageDelta: 10 } } }),
      expect.objectContaining({ payload: { state: { percentageDelta: 20 } } }),
    ]);
  }, 5000);
});

describe('validation', () => {
  it.each([
    [
      'an out-of-range number',
      { brightness: 500 },
      'brightness must be a whole number from 0 to 100; got 500.',
    ],
    [
      'a string for a number',
      { brightness: 'abc' },
      'brightness must be a whole number from 0 to 100; got "abc".',
    ],
    [
      'an unknown value',
      { power: 'MAYBE' },
      'power must be one of "ON", "OFF"; got "MAYBE".',
    ],
    [
      'an out-of-range colour',
      { colorHue: 999, colorSaturation: 5, colorBrightness: -1 },
      'colorHue must be a number from 0 to 360; got 999.',
    ],
    [
      'a partial colour',
      { colorHue: 10 },
      'a colour needs all of colorHue, colorSaturation, colorBrightness; got only colorHue.',
    ],
  ])(
    'rejects %s with a warning naming the property',
    async (_label, stateValue, problem) => {
      const { client, state } = await setup();
      const warn = vi.spyOn(state, 'warn');
      state.receive({ payload: { state: stateValue } });
      await settle();
      expect(statePublishes(client)).toEqual([]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(problem));
    },
  );

  it('rejects a non-string enum value', async () => {
    const { client, state } = await setup();
    const warn = vi.spyOn(state, 'warn');
    state.receive({ payload: { state: { power: 1 } } });
    await settle();
    expect(statePublishes(client)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('msg.payload.state not valid'),
    );
  }, 5000);

  it.each([
    [
      'SetMode command output',
      { command: 'SetMode', payload: 'Wash.Cycle', acknowledge: true },
    ],
    ['a flow state update', { payload: { state: { mode: 'Wash.Cycle' } } }],
  ])('forwards mode from %s', async (_label, input) => {
    const { client, state } = await setup();
    state.receive(input);
    await settle();
    expect(statePublishes(client).map(({ message }) => message)).toEqual([
      expect.objectContaining({ payload: { state: { mode: 'Wash.Cycle' } } }),
    ]);
  });

  it('reports a relative command as the new value from the state sent before', async () => {
    const { client, state } = await setup();
    state.receive({ payload: { state: { brightness: 40 } } });
    await settle();
    state.receive({
      command: 'AdjustBrightness',
      payload: 10,
      acknowledge: true,
    });
    await settle();
    expect(statePublishes(client).map(({ message }) => message)).toEqual([
      expect.objectContaining({ payload: { state: { brightness: 40 } } }),
      expect.objectContaining({ payload: { state: { brightness: 50 } } }),
    ]);
  });

  it.each([
    ['AdjustBrightness', -25],
    ['FastForward', 'FastForward'],
  ])(
    '%s publishes nothing and does not warn when there is nothing to report',
    async (command, payload) => {
      const { client, state } = await setup();
      const warn = vi.spyOn(state, 'warn');
      state.receive({ command, payload, acknowledge: true });
      await settle();
      expect(statePublishes(client)).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    },
    5000,
  );
});

/**
 * Loads the flow once the account has fetched the device list the harness
 * serves (setDevicesResponse), then fakes the timers.
 */
async function loadWithDeviceList(flow: Record<string, unknown>[]) {
  // No random wait: the account fetches its device list as it starts.
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const client = await loadFlow([account(), ...flow]);
  // The account node fetches the device list when it starts.
  await vi.waitFor(() => {
    expect(httpsCalls).toHaveLength(1);
  });
  await tick();
  const state = helper.getNode('state');
  const warn = vi.spyOn(state, 'warn');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  return { client, state, warn };
}

describe('properties the device does not support', () => {
  it('warns once per property and still sends the state as it was', async () => {
    setDevicesResponse(200, [
      discoveryEndpoint(DEVICE, 'Lamp', ['PowerController']),
    ]);
    const { client, state, warn } = await loadWithDeviceList([stateNode()]);
    state.receive({ payload: { state: { power: 'ON', brightness: 40 } } });
    await settle();
    state.receive({ payload: { state: { power: 'OFF', brightness: 50 } } });
    await settle();
    expect(statePublishes(client).map(({ message }) => message)).toEqual([
      expect.objectContaining({
        payload: { state: { power: 'ON', brightness: 40 } },
      }),
      expect.objectContaining({
        payload: { state: { power: 'OFF', brightness: 50 } },
      }),
    ]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'Kitchen Light state node: brightness is sent, but Alexa and Google are not told about it: the device has PowerController, and brightness needs BrightnessController. Add the capability to the device, or stop sending brightness.',
    );
  });

  it('sends temperature and humidity together, with no warning', async () => {
    setDevicesResponse(200, [
      discoveryEndpoint(
        DEVICE,
        'Lounge Sensor',
        ['TemperatureSensor', 'HumiditySensor'],
        ['TEMPERATURE_SENSOR'],
      ),
    ]);
    const { client, state, warn } = await loadWithDeviceList([stateNode()]);
    state.receive({
      payload: { state: { temperature: 19.5, humidity: 48.5 } },
    });
    await settle();
    expect(statePublishes(client).map(({ message }) => message)).toEqual([
      expect.objectContaining({
        payload: { state: { temperature: 19.5, humidity: 48.5 } },
      }),
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns once about a property that is not a state property', async () => {
    const { client, state } = await setup();
    const warn = vi.spyOn(state, 'warn');
    state.receive({ payload: { state: { power: 'ON', powerState: 'ON' } } });
    await settle();
    state.receive({ payload: { state: { power: 'OFF', powerState: 'OFF' } } });
    await settle();
    expect(statePublishes(client)).toHaveLength(2);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'Kitchen Light state node: powerState is not a state property and is not sent; use power.',
    );
  });

  /** Loads the flow once the account has fetched its device list. */
  async function setupWithList(): Promise<{
    client: FakeMqttClient;
    state: ReturnType<typeof helper.getNode>;
  }> {
    // No random wait: the account fetches its device list as it starts.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const client = await loadFlow([account(), stateNode()]);
    await vi.waitFor(() => {
      expect(httpsCalls).toHaveLength(1);
    });
    await tick();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    return { client, state: helper.getNode('state') };
  }

  it('says nothing about properties the device has capabilities for', async () => {
    // The harness serves the Kitchen Light as the service sends it.
    const { client, state } = await setupWithList();
    const warn = vi.spyOn(state, 'warn');
    state.receive({
      payload: {
        state: { power: 'ON', brightness: 40, colorTemperature: 2700 },
      },
    });
    await settle();
    expect(statePublishes(client)).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('checks no capabilities when the device list does not have them', async () => {
    setDevicesResponse(200, [{ endpointId: DEVICE, friendlyName: 'Lamp' }]);
    const { client, state } = await setupWithList();
    const warn = vi.spyOn(state, 'warn');
    state.receive({ payload: { state: { brightness: 40 } } });
    await settle();
    expect(statePublishes(client)).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('range devices', () => {
  /** A device with a RangeController over the given range. */
  const rangeDevice = (maximumValue: number, categories: string[]) => {
    const endpoint = discoveryEndpoint(DEVICE, 'Blind', [], categories);
    return {
      ...endpoint,
      capabilities: [
        {
          type: 'AlexaInterface',
          interface: 'Alexa.RangeController',
          version: '3',
          configuration: {
            supportedRange: { minimumValue: 0, maximumValue, precision: 1 },
          },
        },
        ...endpoint.capabilities,
      ],
    };
  };

  const rangeValues = (client: FakeMqttClient): unknown[] =>
    statePublishes(client).map(
      (report) =>
        (report.message as { payload: { state: { rangeValue?: unknown } } })
          .payload.state.rangeValue,
    );

  it.each([
    ['opens a blind no further than 100', 95, 10, 100],
    ['closes a blind no further than 0', 5, -10, 0],
  ])(
    'Google relative open and close %s',
    async (_label, start, change, end) => {
      setDevicesResponse(200, [rangeDevice(100, ['INTERIOR_BLIND'])]);
      const { client, state } = await loadWithDeviceList([
        commandNode({ wires: [['state']] }),
        stateNode(),
      ]);
      state.receive({ payload: { state: { rangeValue: start } } });
      await settle();
      client.deliver(
        'command/user/42',
        googleExecution('OpenCloseRelative', { openRelativePercent: change }),
      );
      await settle();
      expect(rangeValues(client)).toEqual([start, end]);
    },
  );

  it('adds the change with no limit when the device list gives no valid range', async () => {
    const endpoint = rangeDevice(10, ['FAN']);
    const [range, ...rest] = endpoint.capabilities;
    setDevicesResponse(200, [
      {
        ...endpoint,
        capabilities: [
          {
            ...range,
            configuration: {
              supportedRange: { minimumValue: '0', maximumValue: '10' },
            },
          },
          ...rest,
        ],
      },
    ]);
    const { client, state } = await loadWithDeviceList([
      commandNode({ wires: [['state']] }),
      stateNode(),
    ]);
    state.receive({ payload: { state: { rangeValue: -3 } } });
    await settle();
    client.deliver(
      'command/user/42',
      alexaDirective('AdjustRangeValue', {
        rangeValueDelta: -0.5,
        rangeValueDeltaDefault: false,
      }),
    );
    await settle();
    expect(rangeValues(client)).toEqual([-3, -3.5]);
  });

  it("keeps Alexa's AdjustRangeValue within a fan's speeds, 0 to 10", async () => {
    setDevicesResponse(200, [rangeDevice(10, ['FAN'])]);
    const { client, state } = await loadWithDeviceList([
      commandNode({ wires: [['state']] }),
      stateNode(),
    ]);
    state.receive({ payload: { state: { rangeValue: 9 } } });
    await settle();
    client.deliver(
      'command/user/42',
      alexaDirective('AdjustRangeValue', {
        rangeValueDelta: 3,
        rangeValueDeltaDefault: false,
      }),
    );
    await settle();
    expect(rangeValues(client)).toEqual([9, 10]);
  });
});

describe('device from message', () => {
  const LIST = [
    discoveryEndpoint(DEVICE, 'Kitchen Light', ['PowerController']),
    discoveryEndpoint('43', 'Hall Lamp', ['PowerController']),
  ];

  async function setupFromMessage(
    flow: Record<string, unknown>[] = [stateNode({ deviceFromMessage: true })],
    { status = 200, body }: { status?: number; body?: unknown } = {},
  ) {
    setDevicesResponse(status, body ?? LIST);
    return loadWithDeviceList(flow);
  }

  const reports = (client: FakeMqttClient) =>
    statePublishes(client).map(({ topic, message }) => ({
      topic,
      payload: (message as { payload: unknown }).payload,
    }));

  it('reports the device named in msg.endpointId', async () => {
    const { client, state, warn } = await setupFromMessage();
    state.receive({ endpointId: '43', payload: { state: { power: 'ON' } } });
    await settle();
    expect(reports(client)).toEqual([
      { topic: 'state/user/43', payload: { state: { power: 'ON' } } },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads the endpoint ID as the service does: 43, "043" and "43" are one device', async () => {
    const { client, state } = await setupFromMessage();
    state.receive({ endpointId: 43, payload: { state: { power: 'ON' } } });
    await settle();
    state.receive({ endpointId: '043', payload: { state: { power: 'OFF' } } });
    await settle();
    expect(reports(client).map(({ topic }) => topic)).toEqual([
      'state/user/43',
      'state/user/43',
    ]);
  });

  it('takes the device from a command node (msg._endpointId)', async () => {
    const { client } = await setupFromMessage([
      commandNode({ wires: [['state']] }),
      stateNode({ deviceFromMessage: true }),
    ]);
    client.deliver(
      `command/user/${DEVICE}`,
      googleExecution('OnOff', { on: true }),
    );
    await settle();
    expect(reports(client)).toEqual([
      { topic: 'state/user/42', payload: { state: { power: 'ON' } } },
    ]);
  });

  it('prefers msg.endpointId to msg._endpointId', async () => {
    const { client, state } = await setupFromMessage();
    state.receive({
      endpointId: '43',
      _endpointId: DEVICE,
      payload: { state: { power: 'ON' } },
    });
    await settle();
    expect(reports(client).map(({ topic }) => topic)).toEqual([
      'state/user/43',
    ]);
  });

  it('refuses a device that is not on the list, warning once', async () => {
    const { client, state, warn } = await setupFromMessage();
    state.receive({ endpointId: '99', payload: { state: { power: 'ON' } } });
    state.receive({ endpointId: '99', payload: { state: { power: 'OFF' } } });
    await settle();
    expect(statePublishes(client)).toEqual([]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "State node: device 99 is not on this account's device list, so its state is not sent. Check msg.endpointId, or add the device on the service website and press Refresh device list.",
    );
  });

  it('refuses a message with no device, warning once', async () => {
    const { client, state, warn } = await setupFromMessage();
    state.receive({ payload: { state: { power: 'ON' } } });
    state.receive({
      endpointId: { id: 1 },
      payload: { state: { power: 'ON' } },
    });
    await settle();
    expect(statePublishes(client)).toEqual([]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'State node: the message has no msg.endpointId or msg._endpointId, so no state is sent. Set msg.endpointId to the endpoint ID of a device on this account.',
    );
  });

  it('sends nothing while the device list has not loaded, warning once', async () => {
    const { client, state, warn } = await setupFromMessage(undefined, {
      status: 500,
      body: {},
    });
    state.receive({ endpointId: '43', payload: { state: { power: 'ON' } } });
    state.receive({ endpointId: '43', payload: { state: { power: 'OFF' } } });
    await settle();
    expect(statePublishes(client)).toEqual([]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "State node: the account's device list has not loaded yet, so state for device 43 is not sent. It is sent once the list has loaded.",
    );
  });

  it('drops a repeat only for the same device', async () => {
    const { client, state } = await setupFromMessage();
    const on = (endpointId: string) => ({
      endpointId,
      payload: { state: { power: 'ON' } },
    });
    state.receive(on(DEVICE));
    await settle();
    state.receive(on('43'));
    await settle();
    state.receive(on(DEVICE));
    await settle();
    expect(reports(client).map(({ topic }) => topic)).toEqual([
      'state/user/42',
      'state/user/43',
    ]);
  });

  it("names the device from the list in the node's warnings", async () => {
    const { state, warn } = await setupFromMessage();
    state.receive({ endpointId: '43', payload: { state: { brightness: 40 } } });
    await settle();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'Hall Lamp state node: brightness is sent, but Alexa and Google are not told about it: the device has PowerController, and brightness needs BrightnessController. Add the capability to the device, or stop sending brightness.',
    );
  });

  it('sends the known state of each device it reported again after a reconnect', async () => {
    const { client, state } = await setupFromMessage();
    state.receive({ endpointId: '43', payload: { state: { power: 'ON' } } });
    await settle();
    client.emit('offline');
    client.connected = false;
    client.simulateConnect();
    await vi.advanceTimersByTimeAsync(RECOVERY_WAIT_MS);
    expect(reports(client)).toEqual([
      { topic: 'state/user/43', payload: { state: { power: 'ON' } } },
      { topic: 'state/user/43', payload: { state: { power: 'ON' } } },
    ]);
  });

  /** The service announces a new device list (revision), which is fetched. */
  async function changeList(
    client: FakeMqttClient,
    body: unknown,
    revision: number,
  ): Promise<void> {
    setDevicesResponse(200, body);
    const before = httpsCalls.length;
    client.deliver('notification/user/system/devices', {
      schema: 1,
      type: 'devices.changed',
      revision,
      time: '2026-12-31T00:00:00.000Z',
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => {
      expect(httpsCalls.length).toBeGreaterThan(before);
    });
    await vi.advanceTimersByTimeAsync(100);
  }

  async function reconnect(client: FakeMqttClient): Promise<void> {
    client.emit('offline');
    client.connected = false;
    client.simulateConnect();
    await vi.advanceTimersByTimeAsync(RECOVERY_WAIT_MS);
  }

  /** Device 43 is reported, then the list changes to device 42 only. */
  async function reportThenRemove() {
    const flow = await setupFromMessage();
    flow.state.receive({
      endpointId: '43',
      payload: { state: { power: 'ON' } },
    });
    await settle();
    await changeList(flow.client, [LIST[0]], 1);
    return flow;
  }

  it('does not send a device again after a reconnect once it has left the device list', async () => {
    const { client } = await reportThenRemove();
    const before = reports(client).length;
    await reconnect(client);
    expect(reports(client).slice(before)).toEqual([]);
  });

  it('drops a device that left the list at the next message: back on the list, it has no old state to send', async () => {
    const { client, state } = await reportThenRemove();
    // The next message drops device 43's registration and known state.
    state.receive({ endpointId: DEVICE, payload: { state: { power: 'OFF' } } });
    await settle();
    await changeList(client, LIST, 2);
    const before = reports(client).length;
    await reconnect(client);
    expect(reports(client).slice(before)).toEqual([
      { topic: 'state/user/42', payload: { state: { power: 'OFF' } } },
    ]);
  });

  it.each([
    [
      '0.4.x',
      {
        id: 'state',
        type: 'alexa-smart-home-v3-state',
        z: 'tab',
        conf: 'conf',
        device: DEVICE,
        name: 'Kitchen',
        x: 400,
        y: 100,
        wires: [],
      },
    ],
    [
      '0.4.x, device saved as a number',
      {
        id: 'state',
        type: 'alexa-smart-home-v3-state',
        conf: 'conf',
        device: Number(DEVICE),
        name: 'Kitchen',
        wires: [],
      },
    ],
    [
      '0.5.0',
      {
        id: 'state',
        type: 'alexa-smart-home-v3-state',
        conf: 'conf',
        device: DEVICE,
        name: '',
        wires: [],
      },
    ],
    [
      '0.5.1, setting off',
      {
        id: 'state',
        type: 'alexa-smart-home-v3-state',
        conf: 'conf',
        device: DEVICE,
        deviceFromMessage: false,
        name: '',
        wires: [],
      },
    ],
  ])(
    'a state node saved by %s reports its configured device, not the one the message names',
    async (_version, saved) => {
      const { client, state } = await setupFromMessage([saved]);
      state.receive({
        endpointId: '43',
        _endpointId: '43',
        payload: { state: { power: 'ON' } },
      });
      await settle();
      expect(reports(client).map(({ topic }) => topic)).toEqual([
        'state/user/42',
      ]);
    },
  );

  it('is off by default: the configured device is reported whatever the message names', async () => {
    const { client, state } = await setupFromMessage([stateNode()]);
    state.receive({ endpointId: '43', payload: { state: { power: 'ON' } } });
    await settle();
    expect(reports(client).map(({ topic }) => topic)).toEqual([
      'state/user/42',
    ]);
  });
});

/** The brightness of each state message sent, in order. */
const brightness = (client: FakeMqttClient): unknown[] =>
  statePublishes(client).map(
    ({ message }) =>
      (message as { payload: { state: { brightness?: unknown } } }).payload
        .state.brightness,
  );

describe('known state across deploys', () => {
  const flow = (name = 'before') => [
    account({ name }),
    commandNode({ wires: [['state']] }),
    stateNode(),
    out(),
  ];

  /** An Alexa AdjustBrightness under its own message ID. */
  const adjust = (messageId: string, delta: number) => {
    const message = alexaDirective('AdjustBrightness', {
      brightnessDelta: delta,
    }) as { directive: { header: Record<string, unknown> } };
    message.directive.header.messageId = messageId;
    return message;
  };

  /** Reports brightness 50, then deploys; returns the new connected client. */
  async function reportThenDeploy(
    deploy: () => Promise<void>,
  ): Promise<{ first: FakeMqttClient; second: FakeMqttClient }> {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const first = await loadFlow(flow());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    helper.getNode('state').receive({ payload: { state: { brightness: 50 } } });
    await settle();
    expect(brightness(first)).toEqual([50]);
    vi.useRealTimers();
    await deploy();
    const second = lastClient();
    expect(second).not.toBe(first);
    second.simulateConnect();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await vi.advanceTimersByTimeAsync(RECOVERY_WAIT_MS);
    return { first, second };
  }

  it.each([
    ['a full deploy', () => helper.setFlows(flow(), 'full', credentials)],
    [
      'a deploy of a changed account node',
      () => helper.setFlows(flow('after'), 'nodes', credentials),
    ],
  ])(
    'after %s, a relative command starts from the value reported before',
    async (_label, deploy) => {
      const { second } = await reportThenDeploy(deploy);
      // The value was sent before the deploy: it is not sent again.
      expect(brightness(second)).toEqual([]);
      second.deliver('command/user/42', adjust('m-1', 10));
      await settle();
      expect(brightness(second)).toEqual([60]);
    },
  );

  it('works out two relative commands in a row from each other', async () => {
    const { second } = await reportThenDeploy(() =>
      helper.setFlows(flow(), 'full', credentials),
    );
    second.deliver('command/user/42', adjust('m-1', 10));
    second.deliver('command/user/42', adjust('m-2', 10));
    await settle();
    // The second is merged into the window the first opened.
    expect(brightness(second)).toEqual([60, 70]);
  });

  it('starts empty when the account changes to another username', async () => {
    const { second } = await reportThenDeploy(() =>
      helper.setFlows(flow(), 'full', {
        conf: { username: 'other', password: 'pw' },
      }),
    );
    second.deliver('command/other/42', adjust('m-1', 10));
    await settle();
    expect(brightness(second)).toEqual([]);
  });

  it('starts empty when the account node was removed and added again', async () => {
    const { second } = await reportThenDeploy(async () => {
      await helper.setFlows([out()], 'full', credentials);
      await helper.setFlows(flow(), 'full', credentials);
    });
    second.deliver('command/user/42', adjust('m-1', 10));
    await settle();
    expect(brightness(second)).toEqual([]);
  });

  it('starts empty after a restart of Node-RED', async () => {
    const { second } = await reportThenDeploy(async () => {
      await helper.unload();
      await helper.load(alexaNode, flow(), credentials);
    });
    second.deliver('command/user/42', adjust('m-1', 10));
    await settle();
    // Received and acknowledged, but the brightness is not known.
    expect(second.published.map(({ topic }) => topic)).toEqual([
      'response/user/42',
    ]);
  });
});

describe('known state after a restart', () => {
  const LAMP = discoveryEndpoint(DEVICE, 'Kitchen Light', [
    'PowerController',
    'BrightnessController',
  ]);
  const flow = [commandNode({ wires: [['state']] }), stateNode(), out()];

  const adjust = (client: FakeMqttClient): void => {
    client.deliver(
      'command/user/42',
      alexaDirective('AdjustBrightness', { brightnessDelta: 10 }),
    );
  };

  it("starts a relative command from the service's stored value once the device list has loaded", async () => {
    setDevicesResponse(200, [
      { ...LAMP, bridge: { state: { brightness: 50 } } },
    ]);
    const { client, state } = await loadWithDeviceList(flow);
    const debug = vi.spyOn(state, 'debug');
    await vi.advanceTimersByTimeAsync(RECOVERY_WAIT_MS);
    // The stored value is not sent on its own.
    expect(brightness(client)).toEqual([]);
    adjust(client);
    await settle();
    expect(brightness(client)).toEqual([60]);
    const logged = debug.mock.calls.map(([text]) => String(text));
    expect(logged).toContain(
      "Kitchen Light state node: AdjustBrightness starting from the service's stored brightness: the flow has not reported it since Node-RED started.",
    );
  });

  it('reports nothing when the service sends no stored state (before web 0.64)', async () => {
    setDevicesResponse(200, [LAMP]);
    const { client } = await loadWithDeviceList(flow);
    adjust(client);
    await settle();
    expect(brightness(client)).toEqual([]);
  });

  it('reports nothing while the device list has not loaded', async () => {
    setDevicesResponse(500, 'unavailable');
    const { client } = await loadWithDeviceList(flow);
    adjust(client);
    await settle();
    expect(brightness(client)).toEqual([]);
  });
});

describe('configuration', () => {
  it('a state node without an account starts, warns and closes', async () => {
    await helper.load(alexaNode, [stateNode({ conf: 'missing' })]);
    const state = helper.getNode('state');
    expect(state).toBeTruthy();
    expect(JSON.stringify(helper.log().args)).toContain(
      'Unable to register state node, account not configured!',
    );
    await expect(state.close(true)).resolves.toBeUndefined();
  });

  it('keeps nothing in the context store', async () => {
    const { state } = await setup();
    state.receive({ payload: { state: { power: 'ON' } } });
    const context = state.context() as unknown as {
      keys(): string[];
    };
    expect(context.keys().toSorted(byName)).toEqual([]);
  });

  it('reports the same reading again after a redeploy restarts the account', async () => {
    const flow = (name: string) => [
      account({ name }),
      commandNode({ wires: [['state']] }),
      stateNode({ name }),
      out(),
    ];
    const sendOn = async (): Promise<void> => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      helper.getNode('state').receive({ payload: { state: { power: 'ON' } } });
      await settle();
    };
    const first = await loadFlow(flow('before'));
    await sendOn();
    expect(statePublishes(first)).toHaveLength(1);
    vi.useRealTimers();
    // The account and the state node restart: the account's known state
    // is gone, so the same reading must be reported again.
    await helper.setFlows(flow('after'), 'nodes', credentials);
    const second = lastClient();
    expect(second).not.toBe(first);
    second.simulateConnect();
    await sendOn();
    expect(statePublishes(second)).toHaveLength(1);
  });

  it('drops merged state and leaves no timer when the flow stops', async () => {
    const { client, state } = await setup();
    state.receive({ payload: { state: { power: 'ON' } } });
    state.receive({ payload: { state: { power: 'OFF' } } });
    await helper.unload();
    expect(vi.getTimerCount()).toBe(0);
    await settle();
    expect(statePublishes(client)).toHaveLength(1);
  }, 5000);
});
