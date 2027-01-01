import { describe, expect, it, vi } from 'vitest';

import {
  createStateMemory,
  createWarnOnce,
  handleStateInput,
  type StateMemory,
} from '../../../../src/core/state/state-input.js';

function setup(
  remembered: Record<string, unknown> = {},
  known: Record<string, unknown> = {},
  capabilities?: readonly string[],
) {
  // The memory holds the last accepted payload as JSON.
  const store = new Map<string, unknown>(
    Object.entries(remembered).map(([key, value]) => [
      key,
      JSON.stringify(value),
    ]),
  );
  const memory: StateMemory = {
    get: (key) => store.get(key),
    set: (key, value) => {
      store.set(key, value);
    },
  };
  const deps = {
    name: 'Lamp',
    device: '42',
    memory,
    known: () => known,
    log: vi.fn<(message: string) => void>(),
    warn: vi.fn<(message: string) => void>(),
    newId: () => 'id-1',
    queue: vi.fn(),
  };
  const warnOnce = createWarnOnce(deps.warn, deps.log);
  return {
    deps: { ...deps, warnOnce, capabilities: () => capabilities },
    store,
  };
}

describe('handleStateInput', () => {
  it('queues a flow state update, marking it acknowledged', () => {
    const { deps, store } = setup();
    const message: Record<string, unknown> = {
      payload: { state: { power: 'ON' } },
    };
    handleStateInput(message, deps);
    expect(message.acknowledge).toBe(true);
    expect(deps.queue).toHaveBeenCalledExactlyOnceWith({
      messageId: 'id-1',
      endpointId: '42',
      payload: { state: { power: 'ON' } },
    });
    expect(store.get('lastPayload')).toBe(JSON.stringify(message.payload));
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it('turns command node output into state', () => {
    const { deps } = setup();
    const message = {
      command: 'SetBrightness',
      payload: 40,
      acknowledge: true,
    };
    handleStateInput(message, deps);
    expect(message.payload).toEqual({ state: { brightness: 40 } });
    expect(deps.queue).toHaveBeenCalledOnce();
  });

  it('logs and drops stateless commands', () => {
    const { deps } = setup();
    handleStateInput(
      { command: 'Play', payload: 'Play', acknowledge: true },
      deps,
    );
    expect(deps.log).toHaveBeenCalledWith(
      "Lamp state node: 'stateless' command received, dropping message (expected for specific commands).",
    );
    expect(deps.queue).not.toHaveBeenCalled();
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it('sends nothing for SetThermostatMode ON, warning once', () => {
    const { deps } = setup({}, { thermostatMode: 'OFF' });
    const message = () => ({
      command: 'SetThermostatMode',
      payload: 'ON',
      acknowledge: true,
    });
    handleStateInput(message(), deps);
    handleStateInput(message(), deps);
    const text =
      'Lamp state node: SetThermostatMode ON is not reported. Google sends ON to restore the device\'s previous mode, and this node does not know which mode that is. Send the mode the device is in now, for example { "thermostatMode": "HEAT" }.';
    expect(deps.warn).toHaveBeenCalledExactlyOnceWith(text);
    expect(deps.log).toHaveBeenCalledExactlyOnceWith(text);
    expect(deps.queue).not.toHaveBeenCalled();
  });

  it('reports a relative command as the new value from the known state', () => {
    const { deps } = setup({}, { brightness: 40 });
    const message = {
      command: 'AdjustBrightness',
      payload: 10,
      acknowledge: true,
    };
    handleStateInput(message, deps);
    expect(message.payload).toEqual({ state: { brightness: 50 } });
    expect(deps.queue).toHaveBeenCalledOnce();
  });

  it("says at debug level, with no value, when it starts from the service's stored value", () => {
    const { deps } = setup({}, { brightness: 40, power: 'ON' });
    const message = {
      command: 'AdjustBrightness',
      payload: 10,
      acknowledge: true,
    };
    handleStateInput(message, {
      ...deps,
      isRestored: (property) => property === 'brightness',
    });
    expect(message.payload).toEqual({ state: { brightness: 50 } });
    expect(deps.log).toHaveBeenCalledExactlyOnceWith(
      "Lamp state node: AdjustBrightness starting from the service's stored brightness: the flow has not reported it since Node-RED started.",
    );
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it('says nothing more when it starts from a value the flow reported', () => {
    const { deps } = setup({}, { brightness: 40 });
    handleStateInput(
      { command: 'AdjustBrightness', payload: 10, acknowledge: true },
      { ...deps, isRestored: () => false },
    );
    expect(deps.log).not.toHaveBeenCalled();
  });

  it('works out two relative commands in a row, each from the last', () => {
    let known: Record<string, unknown> = { brightness: 50 };
    const { deps } = setup();
    const reported: unknown[] = [];
    const chained = {
      ...deps,
      known: () => known,
      queue: (update: { readonly payload: unknown }) => {
        const { state } = update.payload as {
          state: Record<string, unknown>;
        };
        reported.push(state.brightness);
        known = { ...known, ...state };
      },
    };
    const adjust = (): void => {
      handleStateInput(
        { command: 'AdjustBrightness', payload: 10, acknowledge: true },
        chained,
      );
    };
    adjust();
    adjust();
    expect(reported).toStrictEqual([60, 70]);
  });

  it('logs and reports nothing for a relative command when the value is not known', () => {
    const { deps } = setup();
    handleStateInput(
      { command: 'AdjustBrightness', payload: 10, acknowledge: true },
      deps,
    );
    expect(deps.log).toHaveBeenCalledWith(
      "Lamp state node: AdjustBrightness not reported: the device's current brightness is not known yet. Send the device's state to this node to report it.",
    );
    expect(deps.queue).not.toHaveBeenCalled();
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it('warns about an unknown command, then checks the payload as sent', () => {
    const { deps } = setup();
    handleStateInput({ command: 'Nope', payload: 1, acknowledge: true }, deps);
    expect(deps.warn.mock.calls).toEqual([
      [
        'Lamp state node: message object includes unexpected or invalid msg.command, please remove this from payload: Nope',
      ],
      ['Lamp state node: msg.payload missing state element!'],
    ]);
  });

  it('drops a repeat of the last flow payload without a word', () => {
    const { deps, store } = setup({ lastPayload: { state: { power: 'ON' } } });
    handleStateInput({ payload: { state: { power: 'ON' } } }, deps);
    expect(store.get('lastPayload')).toBe(
      JSON.stringify({ state: { power: 'ON' } }),
    );
    expect(deps.queue).not.toHaveBeenCalled();
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it('compares only with payloads it accepted', () => {
    const { deps, store } = setup();
    const invalid = { state: { brightness: 'bright' } };
    handleStateInput({ payload: structuredClone(invalid) }, deps);
    handleStateInput({ payload: structuredClone(invalid) }, deps);
    // Refused both times, with a warning each time: never taken for a repeat.
    expect(deps.warn).toHaveBeenCalledTimes(2);
    expect(store.has('lastPayload')).toBe(false);
    handleStateInput({ payload: { state: { power: 'ON' } } }, deps);
    handleStateInput({ payload: { state: { power: 'ON' } } }, deps);
    expect(deps.queue).toHaveBeenCalledOnce();
  });

  it('starts with nothing remembered for each node instance', () => {
    const first = createStateMemory();
    first.set('lastPayload', '{}');
    expect(createStateMemory().get('lastPayload')).toBeUndefined();
  });

  it.each([
    'percentageDelta',
    'rangeValueDelta',
    'targetSetpointDelta',
    'volumeDelta',
  ])('sends a repeated %s', (delta) => {
    const payload = { state: { [delta]: 5 } };
    const { deps } = setup({ lastPayload: structuredClone(payload) });
    handleStateInput({ payload }, deps);
    expect(deps.queue).toHaveBeenCalledOnce();
  });

  it('sends a command node repeat (only flow payloads are compared)', () => {
    const { deps } = setup({ lastPayload: { state: { power: 'ON' } } });
    handleStateInput(
      { command: 'TurnOn', payload: 'ON', acknowledge: true },
      deps,
    );
    expect(deps.queue).toHaveBeenCalledOnce();
  });

  it('warns when a command node message is not acknowledged', () => {
    const { deps } = setup();
    handleStateInput(
      { command: 'TurnOn', payload: 'ON', acknowledge: false },
      deps,
    );
    expect(deps.warn).toHaveBeenCalledWith(
      'Lamp state node: state not sent: msg.acknowledge is not true.',
    );
  });

  it('accepts a loosely true acknowledge', () => {
    const { deps } = setup();
    handleStateInput(
      { command: 'TurnOn', payload: 'ON', acknowledge: 1 },
      deps,
    );
    expect(deps.queue).toHaveBeenCalledOnce();
  });

  it('warns about an invalid state, naming the property, and sends nothing', () => {
    const { deps } = setup();
    handleStateInput({ payload: { state: { volume: 'loud' } } }, deps);
    expect(deps.warn).toHaveBeenCalledWith(
      'Lamp state node: msg.payload.state not valid, not sent: volume must be a whole number from 0 to 100; got "loud".',
    );
    expect(deps.queue).not.toHaveBeenCalled();
  });

  it('sends the message as it is and warns once about a property that is not a state property', () => {
    const { deps } = setup();
    const hint =
      'Lamp state node: targetSetpoint is not a state property and is not sent; use thermostatSetPoint.';
    handleStateInput(
      { payload: { state: { power: 'ON', targetSetpoint: 21 } } },
      deps,
    );
    expect(deps.queue).toHaveBeenCalledExactlyOnceWith({
      messageId: 'id-1',
      endpointId: '42',
      payload: { state: { power: 'ON', targetSetpoint: 21 } },
    });
    expect(deps.warn).toHaveBeenCalledExactlyOnceWith(hint);
    // Again: the debug log only.
    handleStateInput(
      { payload: { state: { power: 'OFF', targetSetpoint: 21 } } },
      deps,
    );
    expect(deps.queue).toHaveBeenCalledTimes(2);
    expect(deps.warn).toHaveBeenCalledOnce();
    expect(deps.log).toHaveBeenLastCalledWith(hint);
  });

  it('warns once per property, each property on its own', () => {
    const { deps } = setup();
    handleStateInput({ payload: { state: { power: 'ON', foo: 1 } } }, deps);
    handleStateInput({ payload: { state: { power: 'OFF', bar: 1 } } }, deps);
    handleStateInput(
      { payload: { state: { power: 'ON', foo: 2, bar: 2 } } },
      deps,
    );
    expect(deps.warn.mock.calls).toEqual([
      ['Lamp state node: foo is not a state property and is not sent.'],
      ['Lamp state node: bar is not a state property and is not sent.'],
    ]);
  });

  it('warns once about a property the device has no capability for, and still sends it', () => {
    const { deps } = setup({}, {}, ['PowerController']);
    const message = { payload: { state: { power: 'ON', brightness: 40 } } };
    handleStateInput(message, deps);
    expect(deps.queue).toHaveBeenCalledExactlyOnceWith({
      messageId: 'id-1',
      endpointId: '42',
      payload: { state: { power: 'ON', brightness: 40 } },
    });
    const warning =
      'Lamp state node: brightness is sent, but Alexa and Google are not told about it: the device has PowerController, and brightness needs BrightnessController. Add the capability to the device, or stop sending brightness.';
    expect(deps.warn).toHaveBeenCalledExactlyOnceWith(warning);
    handleStateInput(
      { payload: { state: { power: 'OFF', brightness: 50 } } },
      deps,
    );
    expect(deps.warn).toHaveBeenCalledOnce();
    expect(deps.log).toHaveBeenLastCalledWith(warning);
    expect(deps.queue).toHaveBeenCalledTimes(2);
  });

  it('lists all of the capabilities the device has', () => {
    const { deps } = setup({}, {}, ['PowerController', 'LockController']);
    handleStateInput({ payload: { state: { brightness: 10 } } }, deps);
    expect(deps.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(
        'the device has PowerController, LockController, and brightness needs BrightnessController.',
      ),
    );
  });

  it('names every capability that would cover the property', () => {
    const { deps } = setup({}, {}, []);
    handleStateInput({ payload: { state: { volume: 10 } } }, deps);
    expect(deps.warn).toHaveBeenCalledExactlyOnceWith(
      'Lamp state node: volume is sent, but Alexa and Google are not told about it: the device has no capabilities, and volume needs Speaker or StepSpeaker. Add the capability to the device, or stop sending volume.',
    );
  });

  it('says nothing about properties the capabilities cover', () => {
    const { deps } = setup({}, {}, [
      'PowerController',
      'BrightnessController',
      'ColorController',
    ]);
    handleStateInput(
      {
        payload: {
          state: {
            power: 'ON',
            brightness: 40,
            colorHue: 10,
            colorSaturation: 0.5,
            colorBrightness: 0.5,
          },
        },
      },
      deps,
    );
    expect(deps.warn).not.toHaveBeenCalled();
    expect(deps.queue).toHaveBeenCalledOnce();
  });

  it('checks nothing while the capabilities are not known', () => {
    const { deps } = setup();
    handleStateInput({ payload: { state: { brightness: 40 } } }, deps);
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it('does not check capabilities for a state it does not send', () => {
    const { deps } = setup({}, {}, ['PowerController']);
    handleStateInput({ payload: { state: { brightness: 400 } } }, deps);
    expect(deps.warn).toHaveBeenCalledExactlyOnceWith(
      'Lamp state node: msg.payload.state not valid, not sent: brightness must be a whole number from 0 to 100; got 400.',
    );
  });

  it('checks command node output too', () => {
    const { deps } = setup({}, {}, ['PowerController']);
    handleStateInput(
      { command: 'SetBrightness', payload: 40, acknowledge: true },
      deps,
    );
    expect(deps.warn).toHaveBeenCalledOnce();
    expect(deps.queue).toHaveBeenCalledOnce();
  });

  it('rejects a state with no state property, with the hint', () => {
    const { deps } = setup();
    handleStateInput({ payload: { state: { colour: 'red' } } }, deps);
    expect(deps.warn).toHaveBeenCalledWith(
      'Lamp state node: msg.payload.state not valid, not sent: state must hold at least one state property. colour is not a state property and is not sent.',
    );
    expect(deps.queue).not.toHaveBeenCalled();
  });

  it('warns about a colour sent with a colour temperature', () => {
    const { deps } = setup();
    handleStateInput(
      {
        payload: {
          state: {
            colorHue: 1,
            colorSaturation: 1,
            colorBrightness: 1,
            colorTemperature: 2700,
          },
        },
      },
      deps,
    );
    expect(deps.warn.mock.calls.map(([message]) => message)).toEqual([
      'Lamp state node: msg.payload.state not valid, not sent: send either a colour or colorTemperature, not both: send the latest change only.',
    ]);
  });

  it('turns mute "ON" into true on the message', () => {
    const { deps } = setup();
    const state: Record<string, unknown> = { mute: 'ON' };
    handleStateInput({ payload: { state } }, deps);
    expect(state.mute).toBe(true);
  });

  it.each([
    [{ command: 'Nope' }, 'Lamp state node: msg.payload missing!'],
    [
      { command: 'Nope', payload: {} },
      'Lamp state node: msg.payload missing state element!',
    ],
    [
      { command: 'Nope', payload: { state: {} } },
      'Lamp state node: message missing msg.acknowledge',
    ],
  ])('warns about %j', (message, warning) => {
    const { deps } = setup();
    handleStateInput(message, deps);
    expect(deps.warn).toHaveBeenLastCalledWith(warning);
  });

  it('throws for a null payload once a payload is remembered, as before', () => {
    const { deps } = setup({ lastPayload: { state: {} } });
    expect(() => {
      handleStateInput({ payload: null }, deps);
    }).toThrow(TypeError);
  });
});

describe('handleStateInput: details', () => {
  it('keeps what it is given in a state memory', () => {
    const memory = createStateMemory();
    memory.set('lastPayload', 'x');
    expect(memory.get('lastPayload')).toBe('x');
  });

  it('sends mute "OFF" as false', () => {
    const { deps } = setup();
    handleStateInput({ payload: { state: { mute: 'OFF' } } }, deps);
    expect(deps.queue).toHaveBeenCalledExactlyOnceWith({
      messageId: 'id-1',
      endpointId: '42',
      payload: { state: { mute: false } },
    });
  });

  it('does not remember a payload it did not send', () => {
    const { deps, store } = setup();
    handleStateInput(
      {
        command: undefined,
        acknowledge: false,
        payload: { state: { power: 'ON' } },
      },
      deps,
    );
    expect(deps.queue).not.toHaveBeenCalled();
    expect(store.get('lastPayload')).toBeUndefined();
  });
});
