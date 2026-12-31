import { describe, expect, it } from 'vitest';

import { readPlatformAvailability } from '../../../src/protocol/platform.js';

const bytes = (value: unknown): Uint8Array =>
  new TextEncoder().encode(
    typeof value === 'string' ? value : JSON.stringify(value),
  );

describe('readPlatformAvailability', () => {
  it('reads an empty payload as unknown', () => {
    expect(readPlatformAvailability(new Uint8Array())).toEqual({
      ok: true,
      status: undefined,
    });
  });

  it.each(['online', 'offline'])(
    'reads %s, with or without since',
    (status) => {
      expect(readPlatformAvailability(bytes({ schema: 1, status }))).toEqual({
        ok: true,
        status,
      });
      expect(
        readPlatformAvailability(
          bytes({ schema: 1, status, since: '2026-12-01T10:00:00Z', extra: 1 }),
        ),
      ).toEqual({ ok: true, status });
    },
  );

  it('reads a payload of exactly the largest size, and refuses a larger one', () => {
    const base = JSON.stringify({ schema: 1, status: 'online' });
    const atLimit = base.replace('{', `{${' '.repeat(1024 - base.length)}`);
    expect(atLimit).toHaveLength(1024);
    expect(readPlatformAvailability(bytes(atLimit))).toEqual({
      ok: true,
      status: 'online',
    });
    expect(readPlatformAvailability(bytes(` ${atLimit}`))).toEqual({
      ok: false,
      problem: '/ must be at most 1024 bytes',
    });
  });

  const shape =
    '/ must be a platform availability message: { schema, status: "online" | "offline", since? }';

  it.each([
    ['{', '/ must be empty or JSON'],
    ['null', shape],
    ['[]', shape],
    ['"online"', shape],
    [
      { status: 'online' },
      '/schema must be 1 (the availability schema number); got nothing',
    ],
    [
      { schema: 2, status: 'online' },
      '/schema must be 1 (the availability schema number); got 2',
    ],
    [{ schema: 1 }, '/status must be one of "online", "offline"; got nothing'],
    [
      { schema: 1, status: 'up' },
      '/status must be one of "online", "offline"; got "up"',
    ],
    [
      { schema: 1, status: 'online', since: '' },
      '/since must be the time the status began (an ISO 8601 date and time); got ""',
    ],
    [
      { schema: 1, status: 'online', since: 5 },
      '/since must be the time the status began (an ISO 8601 date and time); got 5',
    ],
  ])('refuses %j', (payload, problem) => {
    expect(readPlatformAvailability(bytes(payload))).toEqual({
      ok: false,
      problem,
    });
  });
});
