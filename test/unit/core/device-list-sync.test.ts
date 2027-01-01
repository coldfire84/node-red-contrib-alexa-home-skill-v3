import { describe, expect, it, vi } from 'vitest';

import {
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  REFRESH_GAP_MS,
  START_JITTER_MS,
  canonicalEndpointId,
  createDeviceListSync,
  listedEndpointIds,
  type ListFetchResult,
} from '../../../src/core/device-list-sync.js';
import { discoveryEndpoint } from '../../fixtures/devices.js';
import { fakeClock } from './fake-clock.js';

/** An endpoint as the service sends it, with the ID under test. */
const endpoint = (endpointId: unknown) => ({
  ...discoveryEndpoint('', 'Lamp', ['PowerController']),
  endpointId,
});

const list = (revision: number | undefined, ...ids: unknown[]) =>
  ({
    ok: true,
    devices: ids.map(endpoint),
    revision,
  }) satisfies ListFetchResult;

/** A sync whose fetches the test answers one by one. */
function setup(random = () => 0.5) {
  const { time, timers, clock } = fakeClock();
  const answers: ((result: ListFetchResult) => void)[] = [];
  const signals: AbortSignal[] = [];
  const fetch = vi.fn(
    (signal: AbortSignal) =>
      new Promise<ListFetchResult>((resolve) => {
        signals.push(signal);
        answers.push(resolve);
      }),
  );
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const received = vi.fn();
  const sync = createDeviceListSync({
    clock,
    random,
    fetch,
    log,
    account: 'for account alice',
    received,
  });
  /** Runs the next timer, moving the time to it. */
  const runTimer = (): number => {
    const timer = timers.shift();
    if (!timer) throw new Error('no timer');
    const waited = timer.at - time.now;
    time.now = timer.at;
    timer.run();
    return waited;
  };
  /** Answers the oldest fetch and lets its handling finish. */
  const answer = async (result: ListFetchResult): Promise<void> => {
    const resolve = answers.shift();
    if (!resolve) throw new Error('no fetch running');
    resolve(result);
    // A macrotask: every callback of the fetch's handling has run by then.
    await new Promise((settled) => setTimeout(settled, 0));
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
  };
  /** Moves the time on by ms, running the timers due on the way. */
  const advance = (ms: number): void => {
    const end = time.now + ms;
    for (;;) {
      const due = timers
        .filter((timer) => timer.at <= end)
        .sort((first, second) => first.at - second.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      time.now = due.at;
      due.run();
    }
    time.now = end;
  };
  return {
    sync,
    fetch,
    log,
    received,
    time,
    timers,
    signals,
    answers,
    runTimer,
    answer,
    advance,
  };
}

/** Started, fetched at revision 3 with devices 1 and 2, and told it is 3. */
async function current(revision = 3) {
  const parts = setup();
  parts.sync.start();
  parts.runTimer();
  await parts.answer(list(revision, '1', 2));
  parts.sync.announced(revision);
  return parts;
}

describe('canonicalEndpointId', () => {
  it.each([
    [7, '7'],
    ['7', '7'],
    ['007', '7'],
    ['0', '0'],
    ['000', '0'],
    ['lamp-1', 'lamp-1'],
    [' 7', ' 7'],
    [-1, undefined],
    [1.5, undefined],
    [2 ** 53, undefined],
    ['', undefined],
    ['x'.repeat(257), undefined],
    [null, undefined],
    [{}, undefined],
  ])('reads %j as %j', (id, expected) => {
    expect(canonicalEndpointId(id)).toBe(expected);
  });
});

describe('listedEndpointIds', () => {
  it('lists every device once, in canonical form', () => {
    expect(
      listedEndpointIds([{ endpointId: 7 }, { endpointId: '007' }]),
    ).toEqual(new Set(['7']));
  });

  it.each([
    ['not a list', { endpointId: '1' }],
    ['a device that is not an object', [{ endpointId: '1' }, 'x']],
    ['a device without an ID', [{ endpointId: '1' }, { name: 'x' }]],
  ])('is undefined for %s', (_name, devices) => {
    expect(listedEndpointIds(devices)).toBeUndefined();
  });
});

describe('createDeviceListSync', () => {
  it('fetches once at start, after a random wait of up to 30 s', async () => {
    const { sync, fetch, received, runTimer, answer, timers } = setup(
      () => 0.999,
    );
    sync.start();
    expect(fetch).not.toHaveBeenCalled();
    expect(runTimer()).toBe(Math.floor(0.999 * START_JITTER_MS));
    expect(fetch).toHaveBeenCalledOnce();
    await answer(list(5, '1'));
    expect(received).toHaveBeenCalledWith([endpoint('1')]);
    expect(timers).toEqual([]);
  });

  it('fetches at once for the editor, merging with a fetch already running', async () => {
    const { sync, fetch, answer, timers } = setup();
    sync.start();
    const first = sync.fetchNow();
    const second = sync.fetchNow();
    expect(timers).toEqual([]);
    expect(fetch).toHaveBeenCalledOnce();
    await answer(list(5, '1'));
    await Promise.all([first, second]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('does not fetch for the editor while a retry is due, or within 5 s of a fetch', async () => {
    const { sync, fetch, answer, time, timers } = setup();
    await Promise.all([
      sync.fetchNow(),
      answer({ ok: false, message: 'HTTP 503' }),
    ]);
    expect(timers).toHaveLength(1);
    time.now = REFRESH_GAP_MS * 10;
    await sync.fetchNow();
    expect(fetch).toHaveBeenCalledOnce();

    const fresh = setup();
    await Promise.all([fresh.sync.fetchNow(), fresh.answer(list(5))]);
    fresh.time.now = REFRESH_GAP_MS - 1;
    await fresh.sync.fetchNow();
    expect(fresh.fetch).toHaveBeenCalledOnce();
    fresh.time.now = REFRESH_GAP_MS;
    void fresh.sync.fetchNow();
    expect(fresh.fetch).toHaveBeenCalledTimes(2);
  });

  it('fetches at once when a different revision is announced, and once more for those announced during the fetch', async () => {
    const { sync, fetch, answer, timers } = await current();
    sync.announced(3);
    expect(fetch).toHaveBeenCalledOnce();
    // Just after the last fetch: no wait.
    sync.announced(4);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(timers).toEqual([]);
    sync.announced(5);
    sync.announced(6);
    await answer(list(4, '1'));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(timers).toEqual([]);
    await answer(list(6, '1'));
    expect(timers).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sync.isMissing('5')).toBe(true);
  });

  it('ignores an announced revision that is no safe non-negative integer', async () => {
    const { sync, timers } = await current();
    for (const revision of [-1, 1.5, 2 ** 53, Number.NaN, Infinity]) {
      sync.announced(revision);
    }
    expect(timers).toEqual([]);
    expect(sync.isMissing('5')).toBe(true);
  });

  it('backs off after a failure, doubling up to 10 minutes and staying there, and warns once', async () => {
    const { sync, log, runTimer, answer } = setup(() => 1);
    sync.start();
    runTimer();
    const waits: number[] = [];
    for (let attempt = 0; attempt < 9; attempt += 1) {
      await answer({ ok: false, message: 'HTTP 503' });
      waits.push(runTimer());
    }
    expect(waits.slice(0, 4)).toEqual([
      RETRY_FIRST_MS,
      RETRY_FIRST_MS * 2,
      RETRY_FIRST_MS * 4,
      RETRY_FIRST_MS * 8,
    ]);
    expect(waits.slice(-2)).toEqual([RETRY_MAX_MS, RETRY_MAX_MS]);
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(
      'Could not fetch the device list for account alice: HTTP 503. Trying again in 15 s; until then state is sent for every device.',
    );
  });

  it.each([401, 403])(
    'does not try again on a timer after HTTP %i, and warns once',
    async (status) => {
      const { sync, log, fetch, answer, timers, advance } = setup();
      const refused = {
        ok: false,
        message: `web.example returned HTTP ${String(status)}`,
        isRefused: true,
      } as const;
      sync.announced(4);
      await answer(refused);
      expect(timers).toEqual([]);
      expect(sync.isMissing('5')).toBe(false);
      expect(log.warn).toHaveBeenCalledExactlyOnceWith(
        `Could not fetch the device list for account alice: web.example returned HTTP ${String(status)}. It is not fetched again until the service announces a change, Refresh device list is pressed in a node's editor, or the flow is deployed again; until then state is sent for every device.`,
      );
      // A reconnect announcing the same revision does not fetch.
      sync.disconnected();
      sync.announced(4);
      expect(timers).toEqual([]);
      // A new revision does, once.
      sync.announced(5);
      await answer(refused);
      expect(timers).toEqual([]);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(log.warn).toHaveBeenCalledOnce();
      // So does Refresh, and a list at the announced revision is current.
      advance(REFRESH_GAP_MS);
      await Promise.all([sync.refreshNow(), answer(list(5, '1'))]);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(timers).toEqual([]);
      expect(sync.isMissing('5')).toBe(true);
    },
  );

  it('stops the back-off once a fetch gives the announced list', async () => {
    const { sync, runTimer, answer, timers } = setup();
    sync.announced(4);
    await answer({ ok: false, message: 'HTTP 503' });
    runTimer();
    await answer({ ok: false, message: 'network error' });
    expect(timers).toHaveLength(1);
    runTimer();
    await answer(list(4, '1'));
    expect(timers).toEqual([]);
    expect(sync.isMissing('5')).toBe(true);
  });

  it('spreads the wait after a failure over its upper half', async () => {
    const { sync, runTimer, answer } = setup(() => 0);
    sync.start();
    runTimer();
    const waits: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await answer({ ok: false, message: 'HTTP 503' });
      waits.push(runTimer());
    }
    // Back-offs of 15 s, 30 s and 60 s, each at half.
    expect(waits).toEqual([
      RETRY_FIRST_MS / 2,
      RETRY_FIRST_MS,
      RETRY_FIRST_MS * 2,
    ]);
  });

  /**
   * After a list fetched while another revision was announced: nothing is
   * held back, it is fetched again at once, and the list at the announced
   * revision is then trusted.
   */
  async function expectFetchedAgainAt(
    {
      answers,
      answer,
      timers,
      sync,
    }: Pick<
      Awaited<ReturnType<typeof current>>,
      'answers' | 'answer' | 'timers' | 'sync'
    >,
    revision: number,
  ): Promise<void> {
    expect(sync.isMissing('5')).toBe(false);
    expect(timers).toEqual([]);
    expect(answers).toHaveLength(1);
    await answer(list(revision, '1', '5'));
    expect(timers).toEqual([]);
    expect(sync.isMissing('5')).toBe(false);
    expect(sync.isMissing('7')).toBe(true);
  }

  it('treats a fetch that rejects as a failure', async () => {
    const { sync, log, fetch, timers } = setup();
    fetch.mockRejectedValueOnce(new Error('boom'));
    await sync.fetchNow();
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('boom'));
    expect(timers).toHaveLength(1);
  });

  it('keeps trying while the fetched revision differs, failing open', async () => {
    const { sync, fetch, runTimer, answer, timers } = await current();
    sync.announced(9);
    for (let attempt = 0; attempt < 12; attempt += 1) {
      // The first is fetched at once, the others after a back-off.
      if (attempt > 0) runTimer();
      await answer(list(3, '1'));
      expect(sync.isMissing('5')).toBe(false);
    }
    expect(fetch).toHaveBeenCalledTimes(13);
    expect(timers).toHaveLength(1);
  });

  it('follows a reset announced while a fetch runs', async () => {
    const { sync, answers, answer, timers } = await current(11);
    sync.announced(12);
    // A restored service announces 2 while revision 12 is on its way.
    sync.announced(2);
    await answer(list(12, '1'));
    await expectFetchedAgainAt({ answers, answer, timers, sync }, 2);
  });

  it('follows a restore to a revision between the one held and the one announced', async () => {
    const { sync, answer, timers } = await current();
    sync.announced(9);
    await answer(list(3, '1'));
    // The service is restored to revision 5, then changes to 6.
    sync.announced(5);
    await answer(list(5, '1'));
    expect(timers).toEqual([]);
    expect(sync.isMissing('7')).toBe(true);
    sync.announced(6);
    await answer(list(6, '1', '7'));
    expect(sync.isMissing('7')).toBe(false);
    expect(sync.isMissing('8')).toBe(true);
  });

  it('fetches again after a list without a revision, and for a newer announcement', async () => {
    const { sync, fetch, runTimer, answer, timers } = setup();
    sync.start();
    runTimer();
    await answer(list(undefined, '1'));
    sync.announced(0);
    expect(sync.isMissing('5')).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    sync.announced(7);
    await answer(list(0, '1'));
    // 7 came during that fetch: fetched at once once it ended.
    await answer(list(7, '1'));
    expect(timers).toEqual([]);
    expect(sync.isMissing('5')).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('recovers from a stale, too-high retained revision once the real one is announced', async () => {
    const { sync, fetch, runTimer, answer, timers } = await current(10);
    sync.announced(100);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (attempt > 0) runTimer();
      await answer(list(10, '1'));
    }
    expect(sync.isMissing('5')).toBe(false);
    // The real revision 11, while a retry waits up to 10 minutes: at once.
    sync.announced(11);
    await answer(list(11, '1'));
    expect(timers).toEqual([]);
    expect(sync.isMissing('5')).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(10);
  });

  it('fetches one at a time however often a lower revision is replayed', async () => {
    const { sync, fetch, answers, advance } = await current(12);
    const minutes = 10;
    for (let tick = 0; tick < (minutes * 60_000) / 100; tick += 1) {
      // Revision 11 replayed every 100 ms; the service's 12 every 7 s.
      if (tick % 70 === 0) sync.announced(12);
      sync.announced(11);
      expect(answers.length).toBeLessThanOrEqual(1);
      advance(100);
      for (const resolve of answers.splice(0)) resolve(list(12, '1'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
    const fetches = fetch.mock.calls.length - 1;
    expect(fetches).toBeGreaterThan(0);
  });

  it('fetches after a restore and a return to the revision held before the fetch', async () => {
    const { sync, fetch, answer, timers } = await current(9);
    // Restored to 5, then back at 9 (with other devices) during the fetch.
    sync.announced(5);
    sync.announced(9);
    expect(sync.isMissing('5')).toBe(false);
    await answer(list(5, '1'));
    expect(timers).toEqual([]);
    await answer(list(9, '1', '5'));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sync.isMissing('5')).toBe(false);
    expect(sync.isMissing('7')).toBe(true);
  });

  it('does not trust a list fetched while a different revision was announced', async () => {
    const { sync, answers, answer, timers } = await current(9);
    sync.announced(5);
    sync.announced(9);
    // Revision 9 from before the restore.
    await answer(list(9, '1'));
    await expectFetchedAgainAt({ answers, answer, timers, sync }, 9);
  });

  it('shows a valid empty list at the announced revision, stops trying, and holds nothing back', async () => {
    const { sync, received, answer, timers } = await current();
    sync.announced(4);
    await answer(list(4));
    expect(received).toHaveBeenLastCalledWith([]);
    expect(timers).toEqual([]);
    expect(sync.isMissing('5')).toBe(false);
  });

  it('does nothing for the same revision announced again', async () => {
    const { sync, fetch, answers, answer, timers } = await current(12);
    sync.announced(11);
    await answer(list(12, '1'));
    // The fetched 12 is taken as announced; 11 again may be a restore.
    expect(timers).toEqual([]);
    sync.announced(11);
    expect(fetch).toHaveBeenCalledTimes(3);
    for (let replay = 0; replay < 100; replay += 1) sync.announced(11);
    expect(answers).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    [
      'an invalid list',
      { ok: true, devices: { endpointId: '1' }, revision: 3 },
    ],
    ['an empty list at another revision', list(3)],
  ] as const)(
    'keeps the editor list and holds nothing back after %s',
    async (_name, result) => {
      const { sync, received, answer } = await current();
      sync.announced(4);
      await answer(result);
      expect(received).toHaveBeenCalledOnce();
      expect(sync.isMissing('5')).toBe(false);
    },
  );

  it('forgets the announced revision when the retained one is cleared', async () => {
    const { sync, timers } = await current();
    sync.announced(undefined);
    expect(sync.isMissing('5')).toBe(false);
    expect(timers).toEqual([]);
    sync.announced(3);
    expect(sync.isMissing('5')).toBe(true);
  });

  it('stops: no wait runs, a running fetch is aborted and its result ignored', async () => {
    const { sync, received, runTimer, answers, signals, timers } = setup();
    sync.start();
    runTimer();
    sync.stop();
    expect(signals[0]?.aborted).toBe(true);
    answers.shift()?.(list(4, '1'));
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
    expect(received).not.toHaveBeenCalled();
    expect(timers).toEqual([]);
    await sync.fetchNow();
    sync.announced(4);
    expect(timers).toEqual([]);
    expect(answers).toEqual([]);
  });

  it('fetches for a Refresh press at once, even while a back-off waits, at most once per 5 s', async () => {
    const { sync, fetch, answer, time, timers } = setup(() => 1);
    await Promise.all([
      sync.fetchNow(),
      answer({ ok: false, message: 'HTTP 503' }),
    ]);
    expect(timers).toHaveLength(1);
    time.now += 1000;
    await Promise.all([sync.refreshNow(), answer(list(4, '1'))]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(timers).toEqual([]);
    time.now += REFRESH_GAP_MS - 1;
    await sync.refreshNow();
    expect(fetch).toHaveBeenCalledTimes(2);
    time.now += 1;
    await Promise.all([sync.refreshNow(), answer(list(4, '1'))]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('joins a fetch running for a Refresh press', async () => {
    const { sync, fetch, answer, runTimer } = setup();
    sync.start();
    runTimer();
    const pressed = sync.refreshNow();
    await answer(list(4, '1'));
    await pressed;
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('resyncs a drifted list on a Refresh press, for the state gate too', async () => {
    const { sync, received, answer, time, timers } = await current();
    expect(sync.isMissing('5')).toBe(true);
    time.now += REFRESH_GAP_MS;
    await Promise.all([sync.refreshNow(), answer(list(3, '1', '5'))]);
    expect(received).toHaveBeenLastCalledWith([endpoint('1'), endpoint('5')]);
    expect(sync.isMissing('5')).toBe(false);
    expect(sync.isMissing('7')).toBe(true);
    expect(timers).toEqual([]);
  });

  it('takes a higher fetched revision on a Refresh press after a dropped announcement', async () => {
    const { sync, fetch, answer, advance, time, timers } = await current(7);
    // The broker dropped the announcement of revision 8.
    time.now += REFRESH_GAP_MS;
    await Promise.all([sync.refreshNow(), answer(list(8, '1', '5'))]);
    expect(timers).toEqual([]);
    expect(sync.isMissing('5')).toBe(false);
    expect(sync.isMissing('7')).toBe(true);
    // The late announcement of 8 changes nothing.
    sync.announced(8);
    advance(RETRY_MAX_MS * 3);
    expect(timers).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('still fetches once more for a revision announced during that Refresh fetch', async () => {
    const { sync, fetch, answer, time, timers } = await current(7);
    time.now += REFRESH_GAP_MS;
    const refreshed = sync.refreshNow();
    sync.announced(9);
    await answer(list(8, '1', '5'));
    await refreshed;
    expect(sync.isMissing('7')).toBe(false);
    expect(timers).toEqual([]);
    await answer(list(9, '1'));
    expect(timers).toEqual([]);
    expect(sync.isMissing('5')).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('takes a higher fetched revision at start', async () => {
    const { sync, fetch, runTimer, answer, advance, timers } = setup();
    sync.start();
    sync.announced(7);
    runTimer();
    await answer(list(8, '1'));
    expect(timers).toEqual([]);
    expect(sync.isMissing('5')).toBe(true);
    advance(RETRY_MAX_MS * 3);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('does not fetch when the same revision is announced again after a reconnect', async () => {
    const { sync, fetch, timers } = await current();
    sync.disconnected();
    sync.announced(3);
    expect(timers).toEqual([]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(sync.isMissing('5')).toBe(true);
  });

  it('keeps the back-off when a reconnect announces the same revision again', async () => {
    const { sync, fetch, runTimer, answer, timers } = await current();
    sync.announced(4);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (attempt > 0) runTimer();
      await answer({ ok: false, message: 'HTTP 503' });
    }
    const due = timers.map((timer) => timer.at);
    sync.disconnected();
    sync.announced(4);
    expect(timers.map((timer) => timer.at)).toEqual(due);
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('does not fetch again for a list without a revision when none is announced', async () => {
    const { sync, fetch, runTimer, answer, timers } = setup();
    sync.start();
    runTimer();
    await answer(list(undefined, '1'));
    expect(timers).toEqual([]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('sets no timer of its own once the list is current', async () => {
    const { timers } = await current();
    expect(timers).toEqual([]);
  });

  describe('isMissing', () => {
    it('is true only for a device not in a current list, in any spelling', async () => {
      const { sync } = await current();
      expect(sync.isMissing('5')).toBe(true);
      expect(sync.isMissing('1')).toBe(false);
      expect(sync.isMissing('001')).toBe(false);
      expect(sync.isMissing('02')).toBe(false);
      expect(sync.isMissing('')).toBe(false);
    });

    it('fails open before any announcement on this connection', async () => {
      const { sync, runTimer, answer } = setup();
      sync.start();
      runTimer();
      await answer(list(3, '1'));
      expect(sync.isMissing('5')).toBe(false);
      sync.announced(3);
      expect(sync.isMissing('5')).toBe(true);
      sync.disconnected();
      expect(sync.isMissing('5')).toBe(false);
      sync.announced(3);
      expect(sync.isMissing('5')).toBe(true);
    });

    it('fails open while a different revision is due or being fetched', async () => {
      const { sync, answer } = await current();
      sync.announced(4);
      expect(sync.isMissing('5')).toBe(false);
      await answer(list(4, '1'));
      expect(sync.isMissing('5')).toBe(true);
    });

    it('fails open after a failed fetch until one succeeds', async () => {
      const { sync, runTimer, answer } = await current();
      sync.announced(4);
      await answer({ ok: false, message: 'timeout' });
      expect(sync.isMissing('5')).toBe(false);
      runTimer();
      await answer(list(4, '1'));
      expect(sync.isMissing('5')).toBe(true);
    });

    it('fails open for a list with a device in doubt', async () => {
      const doubtful = setup();
      doubtful.sync.start();
      doubtful.runTimer();
      await doubtful.answer(list(3, '1', null));
      doubtful.sync.announced(3);
      expect(doubtful.sync.isMissing('5')).toBe(false);
    });
  });
});

describe('createDeviceListSync: edge cases', () => {
  /** Whether a promise has settled, after the pending callbacks ran. */
  async function isSettled(promise: Promise<unknown>): Promise<boolean> {
    let hasSettled = false;
    void promise.then(() => {
      hasSettled = true;
    });
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
    return hasSettled;
  }

  it.each([
    [0, '0'],
    ['x'.repeat(256), 'x'.repeat(256)],
    ['07a', '07a'],
    ['1007', '1007'],
  ])('reads the endpoint ID %j as %j', (id, expected) => {
    expect(canonicalEndpointId(id)).toBe(expected);
  });

  it('is undefined for a list holding null', () => {
    expect(listedEndpointIds([{ endpointId: '1' }, null])).toBeUndefined();
  });

  it('says when the web API answers with something other than a list', async () => {
    const { sync, log, runTimer, answer, timers } = setup();
    sync.start();
    runTimer();
    await answer({ ok: true, devices: { endpointId: '1' }, revision: 3 });
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(
      'Could not fetch the device list for account alice: the web API did not return a device list. Trying again in 11 s; until then state is sent for every device.',
    );
    expect(timers).toHaveLength(1);
  });

  it('does not trust a fetched revision that is no safe non-negative integer', async () => {
    const { sync, answer, timers } = setup();
    sync.announced(1);
    await answer(list(1.5, '1'));
    expect(sync.isMissing('5')).toBe(false);
    expect(timers).toHaveLength(1);
  });

  it('logs each wait it sets, and why', async () => {
    const { sync, log, runTimer, answer, timers } = setup();
    sync.start();
    expect(log.debug).toHaveBeenLastCalledWith(
      'Fetching the device list in 15 s: starting',
    );
    runTimer();
    await answer(list(3, '1'));
    sync.announced(4);
    expect(timers).toEqual([]);
    await answer(list(3, '1'));
    expect(log.debug).toHaveBeenLastCalledWith(
      'Fetching the device list in 11 s: trying again',
    );
  });

  it('keeps the wait at start for a revision announced during it', () => {
    const { sync, fetch, log, timers, time } = setup();
    sync.start();
    time.now = 10_000;
    // The retained revision as the bridge connects: bridges still spread out.
    sync.announced(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(timers).toHaveLength(1);
    expect(timers[0]?.at).toBe(15_000);
    expect(log.debug).toHaveBeenCalledOnce();
  });

  it('sets no wait and fetches nothing once stopped', async () => {
    const { sync, fetch, log, timers } = setup();
    sync.stop();
    sync.start();
    sync.announced(1);
    await sync.refreshNow();
    await sync.fetchNow();
    expect(timers).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(log.debug).not.toHaveBeenCalled();
  });

  it('fetches again on a repeated announcement when no wait is set', async () => {
    const { sync, fetch, answer, timers } = setup();
    sync.announced(4);
    sync.disconnected();
    await answer(list(3, '1'));
    expect(timers).toEqual([]);
    sync.announced(4);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not show an empty list fetched at another revision than announced', async () => {
    const { sync, answer, received } = setup();
    sync.announced(4);
    await answer(list(3));
    expect(received).not.toHaveBeenCalled();
  });

  it('warns again for a failure after a fetch that worked', async () => {
    const { sync, log, runTimer, answer } = setup();
    sync.announced(1);
    await answer({ ok: false, message: 'HTTP 503' });
    runTimer();
    await answer({ ok: false, message: 'HTTP 502' });
    expect(log.warn).toHaveBeenCalledOnce();
    expect(log.debug).toHaveBeenLastCalledWith(
      'Could not fetch the device list for account alice: HTTP 502. Trying again in 23 s; until then state is sent for every device.',
    );
    runTimer();
    await answer(list(1, '1'));
    sync.announced(2);
    await answer({ ok: false, message: 'HTTP 504' });
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenLastCalledWith(
      'Could not fetch the device list for account alice: HTTP 504. Trying again in 11 s; until then state is sent for every device.',
    );
  });

  it('logs a second refusal at debug level', async () => {
    const { sync, log, answer } = setup();
    const refused = {
      ok: false,
      message: 'HTTP 401',
      isRefused: true,
    } as const;
    sync.announced(1);
    await answer(refused);
    sync.announced(2);
    await answer(refused);
    expect(log.warn).toHaveBeenCalledOnce();
    expect(log.debug).toHaveBeenLastCalledWith(
      "Could not fetch the device list for account alice: HTTP 401. It is not fetched again until the service announces a change, Refresh device list is pressed in a node's editor, or the flow is deployed again; until then state is sent for every device.",
    );
  });

  it('does not warn while a fetched list only differs from the announced revision', async () => {
    const { sync, log, answer, timers } = setup();
    sync.announced(4);
    await answer(list(3, '1'));
    expect(timers).toHaveLength(1);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('starts the back-off afresh for a new revision, not for the same one again', async () => {
    const failing = async (parts: ReturnType<typeof setup>, times: number) => {
      for (let attempt = 0; attempt < times; attempt += 1) {
        // A fetch for a new revision is running already; a retry waits.
        if (parts.answers.length === 0) parts.runTimer();
        await parts.answer({ ok: false, message: 'HTTP 503' });
      }
    };
    const fresh = setup(() => 1);
    fresh.sync.announced(1);
    await failing(fresh, 4);
    fresh.sync.announced(2);
    await failing(fresh, 1);
    expect(fresh.timers.map((timer) => timer.at - fresh.time.now)).toEqual([
      RETRY_FIRST_MS,
    ]);

    const repeated = setup(() => 1);
    repeated.sync.announced(1);
    await failing(repeated, 4);
    repeated.sync.disconnected();
    repeated.sync.announced(1);
    await failing(repeated, 1);
    expect(
      repeated.timers.map((timer) => timer.at - repeated.time.now),
    ).toEqual([RETRY_FIRST_MS * 16]);
  });

  it('cancels a wait once the list held is announced', async () => {
    const { sync, timers } = await current();
    sync.start();
    expect(timers).toHaveLength(1);
    sync.disconnected();
    sync.announced(3);
    expect(timers).toEqual([]);
  });

  it('joins the fetch running for fetchNow and for a second Refresh press', async () => {
    const { sync, runTimer, answer } = setup();
    sync.start();
    runTimer();
    const joined = sync.fetchNow();
    expect(await isSettled(joined)).toBe(false);
    await answer(list(3, '1'));
    expect(await isSettled(joined)).toBe(true);

    const pressed = setup();
    const first = pressed.sync.refreshNow();
    const second = pressed.sync.refreshNow();
    expect(await isSettled(second)).toBe(false);
    await pressed.answer(list(3, '1'));
    expect(await isSettled(first)).toBe(true);
    expect(await isSettled(second)).toBe(true);
  });

  it('says no device is missing before it has a list', () => {
    const { sync } = setup();
    expect(sync.isMissing('1')).toBe(false);
  });

  describe('isCurrent', () => {
    it('is false before the first list and before an announcement', async () => {
      const { sync, runTimer, answer } = setup();
      expect(sync.isCurrent()).toBe(false);
      sync.start();
      runTimer();
      await answer(list(3, '1'));
      expect(sync.isCurrent()).toBe(false);
    });

    it('is true for a list at the announced revision, empty or not', async () => {
      const { sync } = await current();
      expect(sync.isCurrent()).toBe(true);
      const empty = setup();
      empty.sync.announced(3);
      await empty.answer(list(3));
      expect(empty.sync.isCurrent()).toBe(true);
      expect(empty.sync.isMissing('1')).toBe(false);
    });
  });

  describe('lacks', () => {
    it('is true for a device a current list lacks, an empty list included', async () => {
      const { sync } = await current();
      expect(sync.lacks('1')).toBe(false);
      expect(sync.lacks('01')).toBe(false);
      expect(sync.lacks('9')).toBe(true);
      const empty = setup();
      empty.sync.announced(3);
      await empty.answer(list(3));
      expect(empty.sync.lacks('1')).toBe(true);
    });

    it('is false while the list is not current, and for an ID that is not one', async () => {
      const { sync, runTimer, answer } = setup();
      expect(sync.lacks('1')).toBe(false);
      sync.start();
      runTimer();
      await answer(list(3, '1'));
      expect(sync.lacks('9')).toBe(false);
      const { sync: held } = await current();
      expect(held.lacks('')).toBe(false);
    });

    it('is false after a failed fetch, a new revision or a lost connection, and true again once recovered', async () => {
      const { sync, answer } = await current();
      sync.announced(4);
      expect(sync.isCurrent()).toBe(false);
      await answer({ ok: false, message: 'HTTP 503' });
      expect(sync.isCurrent()).toBe(false);
      const refreshed = sync.refreshNow();
      await answer(list(4, '1'));
      await refreshed;
      expect(sync.isCurrent()).toBe(true);
      sync.disconnected();
      expect(sync.isCurrent()).toBe(false);
    });
  });
});
