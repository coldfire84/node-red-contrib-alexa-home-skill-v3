import { describe, expect, it, vi } from 'vitest';

import { closeSafely, handleInput } from '../../../src/nodes/closing.js';

describe('closeSafely', () => {
  it('logs what closing throws on the node and still calls done', () => {
    const error = vi.fn();
    const done = vi.fn();
    closeSafely({ error }, done, () => {
      throw new Error('deregister failed');
    });
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ message: '[close] deregister failed' }),
    );
    expect(done).toHaveBeenCalledOnce();
  });
});

describe('handleInput', () => {
  it('calls done with no error when the handler returns', () => {
    const done = vi.fn();
    handleInput('input', done, () => undefined);
    expect(done).toHaveBeenCalledWith();
  });

  it('passes what the handler throws to done with a code', () => {
    const done = vi.fn();
    handleInput('input', done, () => {
      throw new TypeError('bad message');
    });
    expect(done).toHaveBeenCalledWith(
      expect.objectContaining({ message: '[input] bad message' }),
    );
  });
});
