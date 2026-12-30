import { describe, expect, it, vi } from 'vitest';

import {
  CHECK_INTERVAL_MS,
  createAccountCheck,
  MAX_BODY_BYTES,
  MAX_KEPT_ANSWERS,
  MAX_RUNNING_CHECKS,
  STORED_PASSWORD,
  type StoredAccount,
} from '../../../src/nodes/account-check.js';
import type { DeviceLists } from '../../../src/nodes/device-lists.js';
import { discoveryEndpoint } from '../../fixtures/devices.js';

type Refresh = DeviceLists['refresh'];
type Fetched = Awaited<ReturnType<Refresh>>;

const SECRET = 'hunter2-secret';
const DEVICES = [discoveryEndpoint('1', 'Lamp', ['PowerController'])];

const STORED: StoredAccount = {
  username: 'stored-user',
  password: 'stored-pass',
  webApiHost: 'stored.example',
};

function setUp(
  options: {
    result?: Fetched | (() => Promise<Fetched>);
    stored?: Record<string, StoredAccount>;
    later?: (ms: number, run: () => void) => void;
  } = {},
) {
  let time = 1000;
  const { result = { ok: true, devices: DEVICES } } = options;
  const refresh = vi.fn<Refresh>(() =>
    typeof result === 'function' ? result() : Promise.resolve(result),
  );
  const findStored = vi.fn((id: string) => options.stored?.[id]);
  const check = createAccountCheck({
    deviceLists: {
      refresh,
      get: () => undefined,
      track: () => undefined,
      untrack: vi.fn(),
      load: () => Promise.resolve(undefined),
    },
    findStored,
    now: () => time,
    ...(options.later ? { later: options.later } : {}),
  });
  return {
    check,
    refresh,
    findStored,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

const body = (extra: Record<string, unknown> = {}) => ({
  id: 'abc123.def',
  username: 'alice',
  password: SECRET,
  webapi: 'web.example',
  ...extra,
});

/** A promise and the function that settles it. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('account check: the request', () => {
  it.each([
    ['not an object', 'text'],
    ['null', null],
    ['an array', [body()]],
    ['no id', body({ id: undefined })],
    ['an id that is not a string', body({ id: 42 })],
    ['an id with a slash', body({ id: '../x' })],
    ['a very long id', body({ id: 'a'.repeat(65) })],
    ['a username that is not a string', body({ username: ['alice'] })],
    ['a password that is not a string', body({ password: { a: 1 } })],
    ['a very long password', body({ password: 'p'.repeat(1025) })],
    ['a host that is not a string', body({ webapi: 7 })],
  ])('refuses %s, without signing in', async (_name, request) => {
    const { check, refresh } = setUp();
    const answer = await check(request);
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ ok: false, reason: 'invalid-request' });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refuses a body over the size limit', async () => {
    const { check, refresh } = setUp();
    const answer = await check(body(), MAX_BODY_BYTES + 1);
    expect(answer).toMatchObject({
      status: 413,
      body: { reason: 'too-large' },
    });
    expect(refresh).not.toHaveBeenCalled();
    expect((await check(body(), MAX_BODY_BYTES)).status).toBe(200);
  });

  it.each([
    ['username', { username: '' }],
    ['password', { password: '' }],
    ['host', { webapi: '  ' }],
  ])('asks for the missing %s', async (_name, extra) => {
    const { check, refresh } = setUp({ stored: { 'abc123.def': STORED } });
    const answer = await check(body(extra));
    expect(answer).toMatchObject({
      status: 400,
      body: { ok: false, reason: 'incomplete' },
    });
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('account check: which settings', () => {
  it("signs in with the editor's settings, quietly", async () => {
    const { check, refresh } = setUp({ stored: { 'abc123.def': STORED } });
    const answer = await check(body({ webapi: ' web.example ' }));
    expect(answer).toEqual({
      status: 200,
      body: { ok: true, count: 1, devices: DEVICES },
    });
    expect(refresh).toHaveBeenCalledWith(
      {
        id: 'abc123.def',
        username: 'alice',
        password: SECRET,
        webApiHost: 'web.example',
      },
      { quiet: true, usesStoredPassword: false },
    );
  });

  it.each([
    ['no password', { password: undefined }],
    ['a null password', { password: null }],
    ["Node-RED's placeholder", { password: STORED_PASSWORD }],
  ])('uses the deployed account password for %s', async (_name, extra) => {
    const { check, refresh } = setUp({ stored: { 'abc123.def': STORED } });
    await check(
      body({ username: 'stored-user', webapi: 'stored.example', ...extra }),
    );
    expect(refresh.mock.calls[0]?.[0]).toMatchObject({
      username: 'stored-user',
      password: 'stored-pass',
      webApiHost: 'stored.example',
    });
  });

  it.each([
    ['upper case', 'STORED.example'],
    ['the default port', 'stored.example:443'],
    ['spaces', ' stored.example '],
  ])(
    'uses the deployed password for the same host written with %s',
    async (_name, webapi) => {
      const { check, refresh } = setUp({ stored: { 'abc123.def': STORED } });
      await check(
        body({ username: 'stored-user', webapi, password: undefined }),
      );
      expect(refresh.mock.calls[0]?.[0]).toMatchObject({
        password: 'stored-pass',
      });
    },
  );

  it.each([
    ['another host', { webapi: 'attacker.example' }],
    ['another port', { webapi: 'stored.example:8443' }],
    ['another username', { username: 'someone-else' }],
  ])(
    'asks for the password again instead of sending the deployed one to %s',
    async (_name, extra) => {
      const { check, refresh } = setUp({ stored: { 'abc123.def': STORED } });
      for (const password of [undefined, STORED_PASSWORD]) {
        const answer = await check(
          body({
            username: 'stored-user',
            webapi: 'stored.example',
            ...extra,
            password,
          }),
        );
        expect(answer).toMatchObject({
          status: 400,
          body: { ok: false, reason: 'password-needed' },
        });
        expect(JSON.stringify(answer)).not.toContain('stored-pass');
      }
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  it('sends a password typed in the editor to any host', async () => {
    const { check, refresh } = setUp({ stored: { 'abc123.def': STORED } });
    await check(body({ webapi: 'other.example' }));
    expect(refresh.mock.calls[0]?.[0]).toMatchObject({
      password: SECRET,
      webApiHost: 'other.example',
    });
  });

  it('fills every missing setting from the deployed account', async () => {
    const { check, refresh, findStored } = setUp({
      stored: { 'abc123.def': STORED },
    });
    await check({ id: 'abc123.def' });
    expect(findStored).toHaveBeenCalledWith('abc123.def');
    expect(refresh.mock.calls[0]).toEqual([
      {
        id: 'abc123.def',
        username: 'stored-user',
        password: 'stored-pass',
        webApiHost: 'stored.example',
      },
      { quiet: true, usesStoredPassword: true },
    ]);
  });

  it('uses no stored password when the ID is not a deployed account', async () => {
    const { check, refresh } = setUp({ stored: { other: STORED } });
    const answer = await check(body({ password: STORED_PASSWORD }));
    expect(answer.body).toMatchObject({ reason: 'incomplete' });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('ignores stored settings that are not strings', async () => {
    const { check } = setUp({
      stored: {
        'abc123.def': { username: 1, password: {}, webApiHost: null },
      },
    });
    expect((await check({ id: 'abc123.def' })).body).toMatchObject({
      reason: 'incomplete',
    });
  });
});

describe('account check: answers', () => {
  it.each<
    [string, Fetched, { status: number; reason: string; message: RegExp }]
  >([
    [
      'HTTP 401',
      { ok: false, error: 'status', status: 401, message: 'x' },
      {
        status: 502,
        reason: 'credentials',
        message: /^Wrong username or password\.$/,
      },
    ],
    [
      'HTTP 403',
      { ok: false, error: 'status', status: 403, message: 'x' },
      {
        status: 502,
        reason: 'credentials',
        message: /^Wrong username or password\.$/,
      },
    ],
    [
      'HTTP 500',
      { ok: false, error: 'status', status: 500, message: 'x' },
      {
        status: 502,
        reason: 'service',
        message: /web\.example returned HTTP 500\./,
      },
    ],
    [
      'a time-out',
      { ok: false, error: 'timeout', message: 'x' },
      {
        status: 502,
        reason: 'timeout',
        message: /did not answer within 10 seconds/,
      },
    ],
    [
      'a network error',
      { ok: false, error: 'network', message: 'x' },
      {
        status: 502,
        reason: 'unreachable',
        message: /Can't reach web\.example/,
      },
    ],
    [
      'a bad host',
      { ok: false, error: 'invalid-host', message: 'x' },
      { status: 400, reason: 'invalid-host', message: /must be a host name/ },
    ],
    [
      'a body that is not JSON',
      { ok: false, error: 'malformed', message: 'x' },
      {
        status: 502,
        reason: 'service',
        message: /did not return a device list/,
      },
    ],
    [
      'JSON that is not a list',
      { ok: true, devices: { a: 1 } },
      {
        status: 502,
        reason: 'service',
        message: /did not return a device list/,
      },
    ],
  ])(
    'explains %s in plain words, without the password',
    async (_name, result, { status, reason, message }) => {
      const { check } = setUp({ result });
      const answer = await check(body());
      expect(answer.status).toBe(status);
      expect(answer.body).toMatchObject({ ok: false, reason });
      expect(answer.body).toHaveProperty(
        'message',
        expect.stringMatching(message),
      );
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    },
  );

  it('counts the devices', async () => {
    const { check } = setUp({ result: { ok: true, devices: [] } });
    expect((await check(body())).body).toEqual({
      ok: true,
      count: 0,
      devices: [],
    });
  });
});

describe('account check: rate limit', () => {
  it('shares one sign-in between identical checks while it runs', async () => {
    const fetch = deferred<Fetched>();
    const { check, refresh } = setUp({ result: () => fetch.promise });
    const first = check(body());
    const second = check(body());
    fetch.resolve({ ok: true, devices: DEVICES });
    expect(await first).toEqual(await second);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('refuses a different check of the same account while one runs', async () => {
    const fetch = deferred<Fetched>();
    const { check, refresh } = setUp({ result: () => fetch.promise });
    const first = check(body());
    const other = await check(body({ password: 'other' }));
    expect(other).toMatchObject({ status: 429, body: { reason: 'busy' } });
    fetch.resolve({ ok: true, devices: DEVICES });
    expect((await first).status).toBe(200);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('waits 2 s after a check ends before signing in again', async () => {
    const { check, refresh, advance } = setUp();
    await check(body());
    advance(CHECK_INTERVAL_MS - 1);
    expect((await check(body())).status).toBe(200);
    expect((await check(body({ password: 'other' }))).status).toBe(429);
    expect(refresh).toHaveBeenCalledOnce();
    advance(1);
    expect((await check(body({ password: 'other' }))).status).toBe(200);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('drops an answer and its device list once the quiet time ends', async () => {
    const timers: { ms: number; run: () => void }[] = [];
    const { check, refresh } = setUp({
      later: (ms, run) => timers.push({ ms, run }),
    });
    await check(body());
    expect(timers.map(({ ms }) => ms)).toEqual([CHECK_INTERVAL_MS]);
    // Within the quiet time a different check is refused, until the
    // answer is dropped (the clock is not moved here).
    expect((await check(body({ password: 'other' }))).status).toBe(429);
    timers[0]?.run();
    expect((await check(body({ password: 'other' }))).status).toBe(200);
    expect(refresh).toHaveBeenCalledTimes(2);
    // A stale timer leaves a newer answer alone.
    timers[0]?.run();
    expect((await check(body({ password: 'third' }))).status).toBe(429);
  });

  it('drops its answers on a timer that does not keep Node.js running', async () => {
    vi.useFakeTimers();
    try {
      const { check, refresh } = setUp();
      await check(body());
      vi.advanceTimersByTime(CHECK_INTERVAL_MS);
      expect((await check(body({ password: 'other' }))).status).toBe(200);
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never tells whether a typed password is the stored one', async () => {
    const stored = { 'abc123.def': STORED };
    const fetch = deferred<Fetched>();
    const { check, refresh } = setUp({ stored, result: () => fetch.promise });
    const storedCheck = check({ id: 'abc123.def' });
    const guesses = ['stored-pass', 'wrong-pass'].map((password) =>
      check(
        body({ username: 'stored-user', webapi: 'stored.example', password }),
      ),
    );
    // The right guess and a wrong one get the same answer.
    for (const guess of guesses) {
      expect(await guess).toMatchObject({
        status: 429,
        body: { reason: 'busy' },
      });
    }
    fetch.resolve({ ok: true, devices: DEVICES });
    expect((await storedCheck).status).toBe(200);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('holds at most 8 answers at once', async () => {
    const { check, refresh } = setUp();
    for (let index = 0; index < MAX_KEPT_ANSWERS; index += 1) {
      expect(
        (await check(body({ username: `user-${String(index)}` }))).status,
      ).toBe(200);
    }
    expect(await check(body({ username: 'one-more' }))).toMatchObject({
      status: 429,
      body: { reason: 'busy' },
    });
    expect(refresh).toHaveBeenCalledTimes(MAX_KEPT_ANSWERS);
  });

  it('keys the quiet time by account, not by node ID', async () => {
    const { check, refresh } = setUp();
    const first = await check(body());
    // The same account from another node: the same answer, no sign-in.
    expect(await check(body({ id: 'another.node' }))).toEqual(first);
    expect(
      (await check(body({ id: 'third.node', password: 'x' }))).status,
    ).toBe(429);
    // The same account at the same host, written another way.
    expect(
      (await check(body({ id: 'fourth.node', webapi: 'WEB.example:443' })))
        .status,
    ).toBe(200);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('treats usernames that differ only in case as separate accounts, as the service does', async () => {
    const { check, refresh } = setUp();
    expect((await check(body())).status).toBe(200);
    expect((await check(body({ username: 'Alice' }))).status).toBe(200);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('never gives the answer for an old stored password after it changed', async () => {
    const stored = { 'abc123.def': { ...STORED } };
    const fetch = deferred<Fetched>();
    const { check, refresh } = setUp({ stored, result: () => fetch.promise });
    const before = check({ id: 'abc123.def' });
    stored['abc123.def'] = { ...STORED, password: 'changed-pass' };
    const after = check({ id: 'abc123.def' });
    fetch.resolve({ ok: true, devices: DEVICES });
    expect((await before).status).toBe(200);
    expect(await after).toMatchObject({
      status: 429,
      body: { reason: 'busy' },
    });
    // Still refused for the rest of the quiet time, not answered from before.
    expect(await check({ id: 'abc123.def' })).toMatchObject({ status: 429 });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('never gives the answer for one typed password to another', async () => {
    const { check, refresh } = setUp();
    const first = await check(body());
    expect(first.status).toBe(200);
    expect(await check(body({ password: `${SECRET}-2` }))).toMatchObject({
      status: 429,
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('limits each account on its own', async () => {
    const { check, refresh } = setUp();
    await check(body());
    expect((await check(body({ id: 'other', username: 'bob' }))).status).toBe(
      200,
    );
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('runs at most 4 checks at once over all accounts, and frees a place when one ends', async () => {
    const fetches = Array.from({ length: MAX_RUNNING_CHECKS + 1 }, () =>
      deferred<Fetched>(),
    );
    let next = 0;
    const { check, refresh } = setUp({
      result: () => {
        const fetch = fetches[next];
        next += 1;
        return fetch?.promise ?? Promise.resolve({ ok: true, devices: [] });
      },
    });
    const running = Array.from({ length: MAX_RUNNING_CHECKS }, (_, index) =>
      check(body({ username: `user-${String(index)}` })),
    );
    expect(await check(body({ username: 'one-more' }))).toMatchObject({
      status: 429,
      body: {
        reason: 'busy',
        message:
          'Node-RED is checking other accounts. Try again in a few seconds.',
      },
    });
    // A repeat of a running check still shares its answer.
    const repeat = check(body({ username: 'user-0' }));
    expect(refresh).toHaveBeenCalledTimes(MAX_RUNNING_CHECKS);
    fetches[0]?.resolve({ ok: true, devices: DEVICES });
    expect((await running[0])?.status).toBe(200);
    expect(await repeat).toEqual(await running[0]);
    const freed = check(body({ username: 'one-more' }));
    expect(refresh).toHaveBeenCalledTimes(MAX_RUNNING_CHECKS + 1);
    fetches[MAX_RUNNING_CHECKS]?.resolve({ ok: true, devices: [] });
    expect((await freed).status).toBe(200);
    for (const fetch of fetches) fetch.resolve({ ok: true, devices: [] });
    await Promise.all(running);
  });

  it('frees its place when a fetch fails', async () => {
    let calls = 0;
    const { check } = setUp({
      result: () => {
        calls += 1;
        return calls <= MAX_RUNNING_CHECKS
          ? Promise.reject(new Error('down'))
          : Promise.resolve({ ok: true, devices: [] });
      },
    });
    await Promise.allSettled(
      Array.from({ length: MAX_RUNNING_CHECKS }, (_, index) =>
        check(body({ username: `user-${String(index)}` })),
      ),
    );
    expect((await check(body({ username: 'later' }))).status).toBe(200);
  });
});
