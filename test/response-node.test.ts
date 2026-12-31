/**
 * Characterisation: response node (alexa-smart-home-v3-resp).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  anInstallId,
  alexaDirective,
  commandNode,
  account,
  helper,
  loadFlow,
  out,
  responseNode,
  tick,
  useNodeRed,
} from './red.js';

useNodeRed();

const flow = () => [
  account(),
  commandNode({ acknowledge: false }),
  responseNode(),
  out(),
];

describe('response node', () => {
  it.each([
    [true, true],
    [false, false],
    ['true', false], // only boolean true counts as success
    [undefined, false],
  ])('acknowledge=%s publishes success=%s', async (acknowledge, success) => {
    const client = await loadFlow(flow());
    helper.getNode('resp').receive({
      _messageId: 'm1',
      _endpointId: '42',
      _confId: 'conf',
      acknowledge,
    });
    await tick();
    expect(client.published).toEqual([
      expect.objectContaining({
        topic: 'response/user/42',
        message: { messageId: 'm1', success, installId: anInstallId },
      }),
    ]);
  });

  it('ignores messages without the routing fields', async () => {
    const client = await loadFlow(flow());
    helper.getNode('resp').receive({ _messageId: 'm1', acknowledge: true });
    await tick();
    expect(client.published).toEqual([]);
  });

  it.each([
    ['an unknown account', 'nope'],
    ['a node that is not an account', 'cmd'],
  ])(
    'a _confId naming %s is an error for Catch nodes',
    async (_label, accountId) => {
      const client = await loadFlow(flow());
      const resp = helper.getNode('resp');
      const error = vi.spyOn(resp, 'error');
      const input = {
        _messageId: 'm1',
        _endpointId: '42',
        _confId: accountId,
        acknowledge: true,
      };
      resp.receive(input);
      await tick();
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(
            `No account node with ID ${accountId}: msg._confId must be the one a command node set.`,
          ) as unknown,
        }),
        expect.objectContaining(input),
      );
      expect(client.published).toEqual([]);
    },
  );

  describe('a late acknowledgement', () => {
    /** A command arrives; the flow answers `after` ms later. */
    async function answerAfter(after: number) {
      const client = await loadFlow(flow());
      const resp = helper.getNode('resp');
      const warn = vi.spyOn(resp, 'warn');
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        client.deliver('command/user/42', alexaDirective('TurnOn'));
        await tick();
        vi.advanceTimersByTime(after);
        resp.receive({
          _messageId: 'msg-TurnOn',
          _endpointId: '42',
          _confId: 'conf',
          acknowledge: true,
        });
        await tick();
      } finally {
        vi.useRealTimers();
      }
      return { client, warn };
    }

    it('warns, naming the delay, and still sends the answer', async () => {
      const { client, warn } = await answerAfter(1500);
      expect(warn).toHaveBeenCalledWith(
        'This response came 1500 ms after the command, longer than the service waits, so Alexa or Google may already have reported the device as not responding. Answer sooner, or tick Auto Acknowledge on the command node.',
      );
      expect(client.published).toEqual([
        expect.objectContaining({ topic: 'response/user/42' }),
      ]);
    });

    it.each([0, 1000])('does not warn after %s ms', async (after) => {
      const { warn } = await answerAfter(after);
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
