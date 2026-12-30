import { describe, expect, it } from 'vitest';

import { codedError, guard } from '../../../src/core/errors.js';

describe('codedError', () => {
  it('prefixes the code and keeps the cause', () => {
    const cause = new TypeError('bad');
    const error = codedError('input', cause);
    expect(error.message).toBe('[input] bad');
    expect(error.cause).toBe(cause);
  });

  it('describes a thrown value that is not an error', () => {
    expect(codedError('close', 'text').message).toBe('[close] text');
  });
});

describe('guard', () => {
  it('passes the arguments through', () => {
    const seen: unknown[] = [];
    guard(
      'mqtt-message',
      () => undefined,
      (topic: string, size: number) => {
        seen.push(topic, size);
      },
    )('t', 1);
    expect(seen).toEqual(['t', 1]);
  });

  it('reports what the wrapped function throws', () => {
    const reported: Error[] = [];
    guard(
      'mqtt-event',
      (error) => reported.push(error),
      () => {
        throw new Error('boom');
      },
    )();
    expect(reported.map(({ message }) => message)).toEqual([
      '[mqtt-event] boom',
    ]);
  });
});
