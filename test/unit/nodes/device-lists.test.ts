import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ConnectTransport } from '../../../src/core/ports.js';
import { fakeClock } from '../core/fake-clock.js';
import { SIGNAL_GAP_MS } from '../../../src/core/session/change-signal.js';
import { registerConfigNode } from '../../../src/nodes/config-node.js';
import { createAccountSession } from '../../../src/core/session.js';
import {
  MAX_CREDENTIAL_LENGTH,
  createDeviceLists,
  type DeviceLists,
} from '../../../src/nodes/device-lists.js';
import type { Node, NodeAPI } from '../../../src/nodes/red-ports.js';
import { mqttAdapter } from '../../../src/protocol/adapter.js';
import { discoveryEndpoint } from '../../fixtures/devices.js';

// The real session, watched to see which device list it is given.
vi.mock(import('../../../src/core/session.js'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createAccountSession: vi.fn(actual.createAccountSession),
  };
});

const log = () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
});

describe('createDeviceLists', () => {
  it.each(['webApiHost', 'username', 'password'] as const)(
    'fetches nothing when the %s is too long, and says why',
    async (field) => {
      const fetch = vi.fn();
      const redLog = log();
      const lists = createDeviceLists(redLog, fetch);
      const account = {
        id: 'conf',
        webApiHost: 'web.example',
        username: 'alice',
        password: 'secret',
        [field]: 'x'.repeat(MAX_CREDENTIAL_LENGTH + 1),
      };
      const result = await lists.refresh(account);
      expect(result).toMatchObject({ ok: false });
      expect(fetch).not.toHaveBeenCalled();
      expect(redLog.warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(redLog.warn.mock.calls)).not.toContain('secret');
    },
  );
});

describe('createDeviceLists: tracking an account', () => {
  const account = {
    id: 'conf',
    webApiHost: 'web.example',
    username: 'alice',
    password: 'secret',
  };

  function setup() {
    const { timers, clock } = fakeClock();
    const fetch = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        devices: [discoveryEndpoint('1', 'Lamp', ['PowerController'])],
        revision: 2,
      }),
    );
    const lists = createDeviceLists(log(), fetch, { clock, random: () => 0 });
    return { lists, fetch, timers };
  }

  it('says when the list it holds arrived, and nothing before', async () => {
    const { timers, clock, time } = fakeClock();
    const fetch = vi.fn(() =>
      Promise.resolve({ ok: true as const, devices: [], revision: 2 }),
    );
    const lists = createDeviceLists(log(), fetch, { clock, random: () => 0 });
    lists.track(account, log())?.announced(2);
    expect(lists.fetchedAt('conf')).toBeUndefined();
    time.now = 5000;
    timers.shift()?.run();
    await vi.waitFor(() => {
      expect(lists.fetchedAt('conf')).toBe(5000);
    });
    expect(lists.fetchedAt('other')).toBeUndefined();
  });

  it('says when the last fetch failed, until one works', async () => {
    const { timers, clock, time } = fakeClock();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: 'status',
        status: 500,
        message: 'HTTP 500',
      })
      .mockResolvedValue({ ok: true, devices: [], revision: 2 });
    const lists = createDeviceLists(log(), fetch, { clock, random: () => 0 });
    lists.track(account, log())?.announced(2);
    time.now = 7000;
    timers.shift()?.run();
    await vi.waitFor(() => {
      expect(lists.failedAt('conf')).toBe(7000);
    });
    expect(lists.failedAt('other')).toBeUndefined();
    timers.shift()?.run();
    await vi.waitFor(() => {
      expect(lists.failedAt('conf')).toBeUndefined();
    });
    expect(lists.fetchedAt('conf')).toBe(7000);
  });

  it('fetches after the start wait, and keeps the list for the editor', async () => {
    const { lists, fetch, timers } = setup();
    const accountLog = log();
    const sync = lists.track(account, accountLog);
    expect(sync).toBeDefined();
    expect(fetch).not.toHaveBeenCalled();
    timers.shift()?.run();
    await vi.waitFor(() => {
      expect(lists.get('conf')).toEqual([
        discoveryEndpoint('1', 'Lamp', ['PowerController']),
      ]);
    });
    expect(fetch).toHaveBeenCalledWith(
      {
        webApiHost: 'web.example',
        username: 'alice',
        password: 'secret',
      },
      expect.any(AbortSignal),
    );
  });

  /** Fetches the deployed list for `settings` and returns it. */
  async function fetched(
    lists: DeviceLists,
    timers: { run: () => void }[],
    settings = account,
  ) {
    const sync = lists.track(settings, log());
    if (!sync) throw new Error('not tracked');
    timers.shift()?.run();
    await vi.waitFor(() => {
      expect(lists.get('conf')).toBeDefined();
    });
    return sync;
  }

  it('drops the list when the account is deployed with other settings, or removed', async () => {
    const { lists, timers } = setup();
    const alice = await fetched(lists, timers);
    lists.untrack('conf', alice);
    // Redeployed unchanged: the list stays until the next fetch.
    const again = lists.track(account, log());
    expect(lists.get('conf')).toBeDefined();
    if (!again) throw new Error('not tracked');
    lists.untrack('conf', again);
    // Another user: none of alice's devices are shown.
    const bob = lists.track({ ...account, username: 'bob' }, log());
    expect(lists.get('conf')).toBeUndefined();
    if (!bob) throw new Error('not tracked');
    timers.shift()?.run();
    await vi.waitFor(() => {
      expect(lists.get('conf')).toBeDefined();
    });
    lists.untrack('conf', bob, true);
    expect(lists.get('conf')).toBeUndefined();
  });

  it("never puts an account check's list in place of a deployed account's", async () => {
    const { lists, timers, fetch } = setup();
    await fetched(lists, timers);
    fetch.mockResolvedValueOnce({
      ok: true,
      devices: [discoveryEndpoint('draft', 'Lamp', ['PowerController'])],
      revision: 9,
    });
    await lists.refresh({ ...account, username: 'draft' });
    expect(lists.get('conf')).toEqual([
      discoveryEndpoint('1', 'Lamp', ['PowerController']),
    ]);
  });

  it('fetches for the Refresh button of a deployed account and keeps the list it gets', async () => {
    const { lists, timers, fetch } = setup();
    await fetched(lists, timers);
    fetch.mockResolvedValueOnce({
      ok: true,
      devices: [
        discoveryEndpoint('1', 'Lamp', ['PowerController']),
        discoveryEndpoint('5', 'Lamp', ['PowerController']),
      ],
      revision: 3,
    });
    await expect(
      lists.refresh(account, { usesStoredPassword: true }),
    ).resolves.toMatchObject({
      ok: true,
      devices: [
        discoveryEndpoint('1', 'Lamp', ['PowerController']),
        discoveryEndpoint('5', 'Lamp', ['PowerController']),
      ],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(
      { webApiHost: 'web.example', username: 'alice', password: 'secret' },
      expect.any(AbortSignal),
    );
    expect(lists.get('conf')).toEqual([
      discoveryEndpoint('1', 'Lamp', ['PowerController']),
      discoveryEndpoint('5', 'Lamp', ['PowerController']),
    ]);
  });

  it('fetches a typed password on its own, even when it is the stored one, and keeps nothing', async () => {
    const { lists, timers, fetch } = setup();
    await fetched(lists, timers);
    fetch.mockResolvedValueOnce({ ok: true, devices: [], revision: 9 });
    await expect(lists.refresh(account)).resolves.toMatchObject({
      ok: true,
      devices: [],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    // Fetched without the sync's signal, and the deployed list is kept.
    expect(fetch).toHaveBeenLastCalledWith({
      webApiHost: 'web.example',
      username: 'alice',
      password: 'secret',
    });
    expect(lists.get('conf')).toEqual([
      discoveryEndpoint('1', 'Lamp', ['PowerController']),
    ]);
  });

  it('answers a Refresh failure for a deployed account with the reason', async () => {
    const { lists, timers, fetch } = setup();
    await fetched(lists, timers);
    fetch.mockResolvedValueOnce({
      ok: false,
      error: 'status',
      status: 401,
      message: 'HTTP 401',
    } as never);
    await expect(lists.refresh(account, { quiet: true })).resolves.toEqual({
      ok: false,
      error: 'status',
      status: 401,
      message: 'HTTP 401',
    });
    expect(lists.get('conf')).toEqual([
      discoveryEndpoint('1', 'Lamp', ['PowerController']),
    ]);
  });

  it.each([
    [401, 0],
    [403, 0],
    [500, 1],
  ])(
    'after HTTP %i from the start fetch, sets %i retry timers',
    async (status, retries) => {
      const { lists, timers, fetch } = setup();
      fetch.mockResolvedValueOnce({
        ok: false,
        error: 'status',
        status,
        message: `HTTP ${String(status)}`,
      } as never);
      lists.track(account, log());
      timers.shift()?.run();
      await vi.waitFor(() => {
        expect(fetch).toHaveBeenCalledOnce();
      });
      for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
      expect(timers).toHaveLength(retries);
    },
  );

  it('keeps no list from a check of an account not deployed', async () => {
    const { lists, fetch } = setup();
    await expect(lists.refresh(account)).resolves.toMatchObject({
      ok: true,
      devices: [discoveryEndpoint('1', 'Lamp', ['PowerController'])],
    });
    expect(lists.get('conf')).toBeUndefined();
    await expect(lists.load('conf')).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('aborts a fetch still running when the account is tracked again, ignoring its result', async () => {
    const { timers, clock } = fakeClock();
    const pending: ((value: never) => void)[] = [];
    const signals: AbortSignal[] = [];
    const fetch = vi.fn(
      (_account: unknown, signal?: AbortSignal) =>
        new Promise<never>((resolve) => {
          if (signal) signals.push(signal);
          pending.push(resolve);
        }),
    );
    const lists = createDeviceLists(log(), fetch, { clock, random: () => 0 });
    lists.track(account, log());
    timers.shift()?.run();
    lists.track({ ...account, username: 'bob' }, log());
    expect(signals[0]?.aborted).toBe(true);
    pending[0]?.({
      ok: true,
      devices: [discoveryEndpoint('old', 'Lamp', ['PowerController'])],
      revision: 1,
    } as never);
    await Promise.resolve();
    await Promise.resolve();
    expect(lists.get('conf')).toBeUndefined();
  });

  it('drops the list when the account is deployed with settings it cannot fetch with', async () => {
    const { lists, timers } = setup();
    const alice = await fetched(lists, timers);
    lists.untrack('conf', alice);
    expect(lists.track({ ...account, password: '' }, log())).toBeUndefined();
    expect(lists.get('conf')).toBeUndefined();

    const checked = setup();
    await checked.lists.refresh(account);
    checked.lists.track(
      { ...account, username: 'x'.repeat(MAX_CREDENTIAL_LENGTH + 1) },
      log(),
    );
    expect(checked.lists.get('conf')).toBeUndefined();
  });

  it('keeps no list from an account check that ends after the account was removed or changed', async () => {
    const { lists, timers, fetch } = setup();
    /** Holds the next fetch until the returned function is called. */
    const held = () => {
      let release = (): void => undefined;
      fetch.mockReturnValueOnce(
        new Promise((resolve) => {
          release = () => {
            resolve({
              ok: true,
              devices: [discoveryEndpoint('late', 'Lamp', ['PowerController'])],
              revision: 1,
            });
          };
        }),
      );
      return () => {
        release();
      };
    };
    const alice = await fetched(lists, timers);
    const removedLate = held();
    const removed = lists.refresh(account);
    lists.untrack('conf', alice, true);
    removedLate();
    await removed;
    expect(lists.get('conf')).toBeUndefined();

    const changedLate = held();
    const changed = lists.refresh(account);
    lists.track({ ...account, password: '' }, log());
    changedLate();
    await changed;
    expect(lists.get('conf')).toBeUndefined();
  });

  it('fetches at once when the editor asks before the start wait ends', async () => {
    const { lists, fetch } = setup();
    lists.track(account, log());
    await expect(lists.load('conf')).resolves.toEqual([
      discoveryEndpoint('1', 'Lamp', ['PowerController']),
    ]);
    await lists.load('conf');
    expect(fetch).toHaveBeenCalledOnce();
    await expect(lists.load('other')).resolves.toBeUndefined();
  });

  it('stops the old sync when an account is tracked again, and on untrack', async () => {
    const { lists, fetch, timers } = setup();
    const first = lists.track(account, log());
    const second = lists.track(account, log());
    expect(timers).toHaveLength(1);
    if (!first || !second) throw new Error('not tracked');
    lists.untrack('conf', first);
    expect(timers).toHaveLength(1);
    lists.untrack('conf', second);
    expect(timers).toHaveLength(0);
    await lists.load('conf');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('tracks nothing without credentials, quietly, and warns for a long one', () => {
    const { lists } = setup();
    const quiet = log();
    expect(lists.track({ ...account, password: '' }, quiet)).toBeUndefined();
    expect(quiet.warn).not.toHaveBeenCalled();
    const loud = log();
    expect(
      lists.track(
        { ...account, username: 'x'.repeat(MAX_CREDENTIAL_LENGTH + 1) },
        loud,
      ),
    ).toBeUndefined();
    expect(loud.warn).toHaveBeenCalledOnce();
  });
});

describe('the account node at start', () => {
  let userDir: string | undefined;
  afterEach(() => {
    if (userDir !== undefined)
      rmSync(userDir, { recursive: true, force: true });
    userDir = undefined;
  });

  /** Builds the account node with fake device lists; returns its parts. */
  function startAccount(
    definition: Record<string, unknown>,
    track: DeviceLists['track'],
  ) {
    userDir = mkdtempSync(path.join(os.tmpdir(), 'device-lists-test-'));
    let construct: ((this: Node, definition: never) => void) | undefined;
    const comms = { publish: vi.fn() };
    const red = {
      comms,
      log: log(),
      nodes: {
        createNode: vi.fn(),
        getNode: () => null,
        registerType: (_type: string, constructor: typeof construct) => {
          construct = constructor;
        },
      },
    } as unknown as NodeAPI;
    const untrack = vi.fn();
    const deviceLists: DeviceLists = {
      refresh: vi.fn(),
      get: () => undefined,
      fetchedAt: () => undefined,
      failedAt: () => undefined,
      track,
      untrack,
      load: () => Promise.resolve(undefined),
    };
    const connectTransport: ConnectTransport = () => {
      throw new Error('not connected in this test');
    };
    registerConfigNode(red, {
      deviceLists,
      adapter: mqttAdapter,
      connectTransport,
      version: '0.5.0',
      userDir,
    });
    const closers: ((removed: boolean, done: () => void) => void)[] = [];
    const node = {
      id: 'conf',
      type: 'alexa-smart-home-v3-conf',
      credentials: { username: 'alice', password: 'secret' },
      on: (event: string, listener: (typeof closers)[number]) => {
        if (event === 'close') closers.push(listener);
      },
      warn: vi.fn(),
      error: vi.fn(),
      log: vi.fn(),
      debug: vi.fn(),
    } as unknown as Node & { session: { publishState: unknown } };
    construct?.call(node, {
      id: 'conf',
      type: 'alexa-smart-home-v3-conf',
      webapiurl: 'web.example',
      ...definition,
    } as never);
    return { node, untrack, closers, comms };
  }

  const directory = (isMissing: boolean) => ({
    start: vi.fn(),
    fetchNow: vi.fn(),
    refreshNow: vi.fn(),
    stop: vi.fn(),
    announced: vi.fn(),
    disconnected: vi.fn(),
    isMissing: vi.fn(() => isMissing),
    isCurrent: vi.fn(() => !isMissing),
    lacks: vi.fn(() => isMissing),
  });

  it('keeps its device list current from the start, and stops on close', () => {
    const sync = directory(false);
    const track = vi.fn(() => sync);
    const { untrack, closers } = startAccount({}, track);
    expect(track).toHaveBeenCalledWith(
      {
        id: 'conf',
        webApiHost: 'web.example',
        username: 'alice',
        password: 'secret',
      },
      expect.objectContaining({ warn: expect.any(Function) as unknown }),
      expect.any(Function),
      expect.any(Function),
    );
    for (const close of closers) close(false, () => undefined);
    expect(untrack).toHaveBeenCalledWith('conf', sync, false);
    for (const close of closers) close(true, () => undefined);
    expect(untrack).toHaveBeenLastCalledWith('conf', sync, true);
  });

  it('tells the open editors that the account changed, with nothing else, and once on close', () => {
    vi.useFakeTimers();
    try {
      let failed: (() => void) | undefined;
      const track = vi.fn<DeviceLists['track']>((...args) => {
        failed = args[3];
        return directory(false);
      });
      const { closers, comms } = startAccount({}, track);
      comms.publish.mockClear();
      failed?.();
      failed?.();
      vi.advanceTimersByTime(SIGNAL_GAP_MS);
      expect(comms.publish.mock.calls).toStrictEqual([
        ['alexa-smart-home/changed/conf', { what: 'status' }, false],
      ]);
      // A redeploy with a signal waiting: told once, at once.
      failed?.();
      for (const close of closers) close(false, () => undefined);
      vi.advanceTimersByTime(SIGNAL_GAP_MS * 5);
      expect(comms.publish.mock.calls.slice(1)).toStrictEqual([
        ['alexa-smart-home/changed/conf', { what: 'list' }, false],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("brings the account's known state in line with each list it keeps", () => {
    const sync = directory(false);
    const track =
      vi.fn<
        (
          account: unknown,
          log: unknown,
          received?: (devices: unknown) => void,
        ) => typeof sync
      >();
    track.mockReturnValue(sync);
    startAccount({}, track);
    const states = vi.mocked(createAccountSession).mock.lastCall?.[0].states;
    states?.recordState('42', { power: 'ON' }, 1);
    track.mock.lastCall?.[2]?.([
      {
        endpointId: '43',
        capabilities: ['BrightnessController'],
        bridge: { state: { brightness: 50 } },
      },
    ]);
    expect(states?.deviceState('42')).toBeUndefined();
    expect(states?.deviceState('43')?.brightness?.value).toBe(50);
  });

  it.each([undefined, true, false])(
    'holds back state for devices not on the account, whatever "statefilter" was saved (%s)',
    (statefilter) => {
      const sync = directory(true);
      startAccount(
        statefilter === undefined ? {} : { statefilter },
        () => sync,
      );
      expect(vi.mocked(createAccountSession).mock.lastCall?.[0].devices).toBe(
        sync,
      );
    },
  );
});
