import { describe, expect, it, vi } from 'vitest';

import type { Node, NodeAPI } from '../../../src/nodes/red-ports.js';
import { registerResponseNode } from '../../../src/nodes/response-node.js';

type InputListener = (
  message: Record<string, unknown>,
  send: () => void,
  done: (error?: Error) => void,
) => void;

/** Registers the response node with a fake Node-RED; returns its input. */
function responseInput(): InputListener {
  let construct: ((this: Node, definition: never) => void) | undefined;
  const red = {
    nodes: {
      createNode: vi.fn(),
      getNode: () => null,
      registerType: (_type: string, constructor: typeof construct) => {
        construct = constructor;
      },
    },
  } as unknown as NodeAPI;
  registerResponseNode(red);
  let input: InputListener | undefined;
  const node = {
    on: (_event: string, listener: InputListener) => {
      input = listener;
    },
  } as unknown as Node;
  construct?.call(node, {} as never);
  if (!input) throw new Error('no input listener');
  return input;
}

describe('the response node', () => {
  it.each([
    ['text', 'gone', 'gone'],
    ['a number', 7, '7'],
    ['an object', { id: 'x' }, '{"id":"x"}'],
  ])('names an unknown account ID given as %s', (_kind, accountId, shown) => {
    const done = vi.fn();
    responseInput()(
      { _messageId: 'm1', _endpointId: '42', _confId: accountId },
      () => undefined,
      done,
    );
    expect(done).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: `No account node with ID ${shown}: msg._confId must be the one a command node set.`,
      }),
    );
  });
});
