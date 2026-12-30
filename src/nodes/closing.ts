/**
 * Close and input handlers that never throw: Node-RED silently drops an
 * error thrown while a node closes, and a thrown input error loses its code.
 */
import { codedError, guard, type ErrorCode } from '../core/errors.js';

import type { Node } from './red-ports.js';

/** Runs `close`, logs what it throws on the node, and always calls done. */
export function closeSafely(
  node: Pick<Node, 'error'>,
  done: () => void,
  close: () => void,
): void {
  guard(
    'close',
    (error) => {
      node.error(error);
    },
    close,
  )();
  done();
}

/**
 * Runs an input handler; what it throws goes to `done` with a code, so
 * Catch nodes see it with the message.
 */
export function handleInput(
  code: ErrorCode,
  done: (error?: Error) => void,
  handle: () => void,
): void {
  try {
    handle();
  } catch (error) {
    done(codedError(code, error));
    return;
  }
  done();
}
