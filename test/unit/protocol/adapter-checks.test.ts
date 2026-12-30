/**
 * The checks the adapter makes on a command before the nodes see it: the
 * envelope, the device it names, and its size.
 */
import { describe, expect, it } from 'vitest';

import {
  MAX_INBOUND_BYTES,
  mqttAdapter,
} from '../../../src/protocol/adapter.js';

const bytes = (value: unknown): Uint8Array =>
  new TextEncoder().encode(
    typeof value === 'string' ? value : JSON.stringify(value),
  );

const decode = (topic: string, value: unknown) =>
  mqttAdapter.decode(topic, bytes(value), {
    username: 'u',
    isRetained: false,
  });

const alexa = (
  endpointId: unknown,
  directive: Record<string, unknown> = {},
) => ({
  directive: {
    header: { name: 'TurnOn', messageId: 'm-1' },
    endpoint: { endpointId },
    payload: {},
    ...directive,
  },
});

const google = (id: unknown, first: unknown = { command: 'x.OnOff' }) => ({
  requestId: 'r-1',
  id,
  execution: { devices: [{ id }], execution: [first] },
});

const invalid = (warning: string) => [{ kind: 'invalid', warning }];
const on42 = (problem: string) =>
  invalid(`Ignoring a command on topic command/u/42: ${problem}`);

describe('the command envelope', () => {
  it.each([
    [
      'a directive that is not an object',
      { directive: 'x' },
      'the directive is not an object',
    ],
    [
      'a directive that is null',
      { directive: null },
      'the directive is not an object',
    ],
    [
      'a directive that is a list',
      { directive: [] },
      'the directive is not an object',
    ],
    [
      'a header without a name',
      alexa('42', { header: { messageId: 'm-1' } }),
      'the directive has no header with a name',
    ],
    [
      'a header whose name is empty',
      alexa('42', { header: { name: '' } }),
      'the directive has no header with a name',
    ],
    [
      'a header whose name is a number',
      alexa('42', { header: { name: 7 } }),
      'the directive has no header with a name',
    ],
    [
      'a header that is a list',
      alexa('42', { header: ['TurnOn'] }),
      'the directive has no header with a name',
    ],
    [
      'a payload that is not an object',
      alexa('42', { payload: 'x' }),
      'the directive has no payload object',
    ],
    [
      'no endpoint',
      alexa('42', { endpoint: undefined }),
      "the directive's endpoint ID is not the topic's",
    ],
    [
      "another device's endpoint ID",
      alexa('43'),
      "the directive's endpoint ID is not the topic's",
    ],
    [
      'a Google execution for another device',
      google('43'),
      "the execution's device ID is not the topic's",
    ],
    [
      'a Google execution without a command',
      google('42', {}),
      'the execution has no command',
    ],
    [
      'a Google execution whose command is empty',
      google('42', { command: '' }),
      'the execution has no command',
    ],
    [
      'a Google execution whose first entry is not an object',
      google('42', 'x.OnOff'),
      'the execution has no command',
    ],
    [
      'a Google execution with no list',
      { requestId: 'r', id: '42', execution: {} },
      'the execution has no command',
    ],
    [
      'a Google execution whose params are a list',
      google('42', { command: 'x.OnOff', params: [] }),
      "the execution's params are not an object",
    ],
    [
      'neither shape',
      { id: '42' },
      'it is neither an Alexa directive nor a Google execution',
    ],
  ])('ignores %s, saying why', (_label, message, problem) => {
    expect(decode('command/u/42', message)).toEqual(on42(problem));
  });

  it('reads a Google execution without params, and one with params', () => {
    expect(decode('command/u/42', google('42'))[0]?.kind).toBe('command');
    expect(
      decode(
        'command/u/42',
        google('42', { command: 'x.OnOff', params: {} }),
      )[0]?.kind,
    ).toBe('command');
  });
});

describe('the device a command names', () => {
  it.each([
    ['42', '42'],
    ['42', 42],
    ['42', '042'],
    ['7', '0000007'],
    ['0', 0],
    ['0', '00'],
    ['999999999999999', 999_999_999_999_999],
  ])('reads topic %s and endpoint ID %j as one device', (topic, id) => {
    expect(decode(`command/u/${topic}`, alexa(id))[0]?.kind).toBe('command');
    expect(decode(`command/u/${topic}`, google(id))[0]?.kind).toBe('command');
  });

  it.each([
    ['42', 42.5],
    ['42', -42],
    ['1000000000000000', 1e15],
    ['42', '42a'],
    ['42', 'a42'],
    ['42', ' 42'],
    ['42', '+42'],
    ['42', true],
    ['1', '000000000000000000001'],
    ['1000000000000000', '1000000000000000'.padStart(17, '0')],
  ])('tells topic %s and endpoint ID %j apart', (topic, id) => {
    expect(decode(`command/u/${topic}`, alexa(id))[0]?.kind).toBe('invalid');
  });

  it('reads a 20-character all-digit ID as a number, but not a longer one', () => {
    const twenty = `${'0'.repeat(19)}5`;
    expect(decode('command/u/5', alexa(twenty))[0]?.kind).toBe('command');
    expect(decode('command/u/5', alexa(`0${twenty}`))[0]?.kind).toBe('invalid');
  });

  it('reads 15 digits as a number, but not 16', () => {
    expect(
      decode('command/u/0123456789012345', alexa('123456789012345'))[0]?.kind,
    ).toBe('command');
    expect(
      decode('command/u/01234567890123456', alexa('1234567890123456'))[0]?.kind,
    ).toBe('invalid');
  });
});

describe('the size limit', () => {
  it('reads a command of exactly the largest size', () => {
    const base = JSON.stringify(alexa('42'));
    const exact = new Uint8Array(MAX_INBOUND_BYTES).fill(0x20);
    exact.set(new TextEncoder().encode(base));
    expect(
      mqttAdapter.decode('command/u/42', exact, {
        username: 'u',
        isRetained: false,
      })[0]?.kind,
    ).toBe('command');
  });

  it('says how large a command over the limit is', () => {
    const big = new Uint8Array(MAX_INBOUND_BYTES + 1).fill(0x20);
    expect(
      mqttAdapter.decode('command/u/42', big, {
        username: 'u',
        isRetained: false,
      }),
    ).toEqual(
      invalid(
        `Ignoring an MQTT message of ${String(MAX_INBOUND_BYTES + 1)} bytes on topic command/u/42: the most read is ${String(MAX_INBOUND_BYTES)}`,
      ),
    );
  });
});

describe('readCommand', () => {
  it('names what a command must be when it is neither shape', () => {
    expect(() => mqttAdapter.readCommand({ id: '42' })).toThrow(
      new TypeError(
        'A command message must be an Alexa directive or a Google execution.',
      ),
    );
  });

  it('reads a message with both keys as an Alexa directive', () => {
    const both = { ...google('42'), ...alexa('42') };
    expect(mqttAdapter.readCommand(both)).toMatchObject({
      kind: 'command',
      command: { messageId: 'm-1' },
    });
  });
});
