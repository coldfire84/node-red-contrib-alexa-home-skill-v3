import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CLOSE_WAIT_MS,
  closeWhenDisconnected,
} from '../../../src/nodes/config-node.js';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Closes a session that keeps its callback; returns it and done. */
function closeHeld() {
  const held: { closed?: () => void } = {};
  const fake = session((callback) => {
    held.closed = callback;
  });
  const done = vi.fn();
  closeWhenDisconnected({ error: vi.fn() }, fake, done);
  return { fake, done, held };
}

/** A session whose close calls back when told to. */
function session(close: (closed: () => void) => void = () => undefined) {
  return { close: vi.fn(close), terminate: vi.fn() };
}

describe('closeWhenDisconnected', () => {
  it('is done at once when the client ends at once, and terminates nothing', () => {
    const node = { error: vi.fn() };
    const fake = session((closed) => {
      closed();
    });
    const done = vi.fn();
    closeWhenDisconnected(node, fake, done);
    expect(done).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(CLOSE_WAIT_MS * 2);
    expect(done).toHaveBeenCalledOnce();
    expect(fake.terminate).not.toHaveBeenCalled();
  });

  it('is done when the client has ended, before the deadline', () => {
    const { fake, done, held } = closeHeld();
    vi.advanceTimersByTime(CLOSE_WAIT_MS - 1);
    expect(done).not.toHaveBeenCalled();
    held.closed?.();
    expect(done).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(CLOSE_WAIT_MS);
    expect(fake.terminate).not.toHaveBeenCalled();
  });

  it('terminates a client that never ends at the deadline, and is done once', () => {
    const { fake, done, held } = closeHeld();
    vi.advanceTimersByTime(CLOSE_WAIT_MS);
    expect(fake.terminate).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledOnce();
    // A late callback after the deadline changes nothing.
    held.closed?.();
    expect(done).toHaveBeenCalledOnce();
  });

  it('logs a terminate that throws and is still done once', () => {
    const node = { error: vi.fn() };
    const fake = session();
    fake.terminate.mockImplementation(() => {
      throw new Error('socket gone');
    });
    const done = vi.fn();
    closeWhenDisconnected(node, fake, done);
    vi.advanceTimersByTime(CLOSE_WAIT_MS);
    expect(node.error).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledOnce();
  });

  it('logs a close that throws and still waits for the client, at most until the deadline', () => {
    const node = { error: vi.fn() };
    const fake = session(() => {
      throw new Error('publish failed');
    });
    const done = vi.fn();
    closeWhenDisconnected(node, fake, done);
    expect(node.error).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CLOSE_WAIT_MS);
    expect(fake.terminate).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledOnce();
  });
});
