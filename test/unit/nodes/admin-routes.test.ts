import { describe, expect, it, vi } from 'vitest';

import {
  MAX_IN_FLIGHT,
  registerAdminRoutes,
} from '../../../src/nodes/admin-routes.js';
import {
  JSON_TYPE,
  call,
  deployed,
  fakeRed,
  lists,
  open,
} from '../../helpers/admin-routes.js';

const SECRET = 'hunter2-secret';

describe('admin routes', () => {
  it('registers the check, the device list and the Devices sidebar, with editor permissions', () => {
    const { red, routes } = fakeRed(() => null);
    registerAdminRoutes(red, lists());
    expect([...routes.keys()]).toEqual([
      'POST /alexa-smart-home-v3/check-account',
      'GET /alexa-smart-home-v3/devices/:id',
      'GET /alexa-smart-home-v3/status/:id',
      'GET /alexa-smart-home-v3/overview/:id',
      'POST /alexa-smart-home-v3/send-now/:id',
      'POST /alexa-smart-home-v3/clear/:id',
    ]);
    const permission = (route: string) => routes.get(route)?.[0];
    for (const route of ['status', 'overview']) {
      expect(permission(`GET /alexa-smart-home-v3/${route}/:id`)).toBe(
        'alexa-smart-home-v3-conf.read',
      );
    }
    for (const route of ['send-now', 'clear']) {
      expect(permission(`POST /alexa-smart-home-v3/${route}/:id`)).toBe(
        'alexa-smart-home-v3-conf.write',
      );
    }
    expect(routes.get('POST /alexa-smart-home-v3/check-account')?.[0]).toBe(
      'alexa-smart-home-v3-conf.write',
    );
    expect(routes.get('GET /alexa-smart-home-v3/devices/:id')?.[0]).toBe(
      'alexa-smart-home-v3-conf.read',
    );
  });

  /** Posts a check with these headers and body; refresh is recorded. */
  async function postCheck(
    headers: Record<string, unknown>,
    body: Record<string, unknown> = {},
  ) {
    const { red, routes } = fakeRed(() => null);
    const refresh = vi.fn(() =>
      Promise.resolve({ ok: true as const, devices: [] }),
    );
    registerAdminRoutes(red, { ...lists(), refresh });
    const answer = await call(
      routes.get('POST /alexa-smart-home-v3/check-account')?.[1],
      {
        body: { id: 'a', username: 'u', password: 'p', webapi: 'h', ...body },
        headers,
      },
    );
    return { answer, refresh };
  }

  it('passes the Content-Length to the size limit', async () => {
    const { answer, refresh } = await postCheck({
      'content-type': JSON_TYPE,
      'content-length': '5000',
    });
    expect(answer.status).toBe(413);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('measures a body sent without a Content-Length', async () => {
    const { answer, refresh } = await postCheck(
      { 'content-type': JSON_TYPE },
      { webapi: 'h'.repeat(5000) },
    );
    expect(answer.status).toBe(413);
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ['no content type', {}],
    ['a form', { 'content-type': 'application/x-www-form-urlencoded' }],
    ['text', { 'content-type': 'text/plain' }],
    ['a list of types', { 'content-type': ['application/json'] }],
  ])(
    'takes JSON only: refuses %s with 415, without signing in',
    async (_name, headers) => {
      const { answer, refresh } = await postCheck(headers);
      expect(answer).toEqual({
        status: 415,
        body: {
          ok: false,
          reason: 'invalid-request',
          message: 'The account check accepts JSON only.',
        },
      });
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  it('takes JSON with a charset', async () => {
    const { answer, refresh } = await postCheck({
      'content-type': 'Application/JSON; charset=utf-8',
    });
    expect(answer.status).toBe(200);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('answers 500 and logs a coded error, not the request, when a check throws', async () => {
    const { red, routes, log } = fakeRed(() => {
      throw new Error('registry broken');
    });
    registerAdminRoutes(red, lists());
    const answer = await call(
      routes.get('POST /alexa-smart-home-v3/check-account')?.[1],
      {
        body: { id: 'a', username: 'u', password: SECRET, webapi: 'h' },
        headers: { 'content-type': JSON_TYPE },
      },
    );
    expect(answer.status).toBe(500);
    expect(log.error).toHaveBeenCalledWith('[admin-route] registry broken');
    expect(JSON.stringify(log.error.mock.calls)).not.toContain(SECRET);
  });

  it('serves the list it loads, and 404 when there is none', async () => {
    const { red, routes } = fakeRed(deployed);
    const load = vi.fn((id: string) =>
      Promise.resolve(id === 'a' ? [{ endpointId: '1' }] : undefined),
    );
    registerAdminRoutes(red, { ...lists(), load });
    const handler = routes.get('GET /alexa-smart-home-v3/devices/:id')?.[1];
    expect(await call(handler, { params: { id: 'a' } })).toEqual({
      status: 200,
      body: [{ endpointId: '1' }],
    });
    expect(await call(handler, { params: { id: 'b' } })).toMatchObject({
      status: 404,
    });
    expect(load.mock.calls).toEqual([['a'], ['b']]);
  });

  it('serves no list for an ID that is not a deployed account', async () => {
    const load = vi.fn(() => Promise.resolve([{ endpointId: '1' }]));
    const { red, routes } = fakeRed((id) =>
      id === 'other-node' ? { id, type: 'inject' } : null,
    );
    registerAdminRoutes(red, { ...lists(), load });
    const handler = routes.get('GET /alexa-smart-home-v3/devices/:id')?.[1];
    for (const id of ['not-deployed', 'other-node']) {
      expect(await call(handler, { params: { id } })).toMatchObject({
        status: 404,
      });
    }
    expect(load).not.toHaveBeenCalled();
  });

  it('answers 500 when reading a device list fails', async () => {
    const { red, routes, log } = fakeRed(deployed);
    registerAdminRoutes(red, {
      ...lists(),
      load: () => Promise.reject(new Error('broken')),
    });
    const answer = await call(
      routes.get('GET /alexa-smart-home-v3/devices/:id')?.[1],
      { params: { id: 'a' } },
    );
    expect(answer.status).toBe(500);
    expect(log.error).toHaveBeenCalledWith('[admin-route] broken');
  });

  describe('requests in flight', () => {
    /** A promise and the function that settles it. */
    function deferred<T>() {
      let resolve: (value: T) => void = () => undefined;
      let reject: (error: Error) => void = () => undefined;
      const promise = new Promise<T>((settle, fail) => {
        resolve = settle;
        reject = fail;
      });
      return { promise, resolve, reject };
    }

    function setUpRoutes() {
      const { red, routes } = fakeRed(deployed);
      const loading = deferred<unknown>();
      const checking = deferred<{ ok: true; devices: unknown[] }>();
      const refresh = vi.fn(() => checking.promise);
      const load = vi.fn(() => loading.promise);
      const { inFlight } = registerAdminRoutes(red, {
        ...lists(),
        refresh,
        load,
      });
      const get = () =>
        open(routes.get('GET /alexa-smart-home-v3/devices/:id')?.[1], {
          params: { id: 'conf' },
        });
      const post = () =>
        open(routes.get('POST /alexa-smart-home-v3/check-account')?.[1], {
          body: { id: 'a', username: 'u', password: 'p', webapi: 'h' },
          headers: { 'content-type': JSON_TYPE },
        });
      return { inFlight, get, post, loading, checking, refresh };
    }

    it(`allows ${String(MAX_IN_FLIGHT)} over both routes, waiting POSTs included, and refuses more at once`, async () => {
      const { inFlight, get, post, loading, checking, refresh } = setUpRoutes();
      const half = MAX_IN_FLIGHT / 2;
      const requests = [
        ...Array.from({ length: half }, get),
        // The same check: one sign-in, every caller waiting on it counts.
        ...Array.from({ length: half }, post),
      ];
      expect(inFlight()).toBe(MAX_IN_FLIGHT);
      expect(refresh).toHaveBeenCalledOnce();
      const busy = {
        status: 429,
        body: {
          ok: false,
          reason: 'busy',
          message: 'Node-RED is busy. Try again in a few seconds.',
        },
      };
      expect(await get().answer).toEqual(busy);
      expect(await post().answer).toEqual(busy);
      expect(inFlight()).toBe(MAX_IN_FLIGHT);
      loading.resolve([{ endpointId: '1' }]);
      checking.resolve({ ok: true, devices: [] });
      const answers = await Promise.all(requests.map(({ answer }) => answer));
      expect(answers.map(({ status }) => status)).toEqual(
        Array.from({ length: MAX_IN_FLIGHT }, () => 200),
      );
      expect(inFlight()).toBe(0);
      expect((await get().answer).status).toBe(200);
      expect(inFlight()).toBe(0);
    });

    it('frees the place of a request that fails', async () => {
      const { inFlight, get, loading } = setUpRoutes();
      const failed = get();
      expect(inFlight()).toBe(1);
      loading.reject(new Error('broken'));
      expect((await failed.answer).status).toBe(500);
      expect(inFlight()).toBe(0);
    });

    it('frees the place of a request whose client gave up, once', async () => {
      const { inFlight, get, post, loading, checking } = setUpRoutes();
      const gone = [get(), post()];
      expect(inFlight()).toBe(2);
      for (const request of gone) request.abort();
      expect(inFlight()).toBe(0);
      // The answers written later do not count them off again.
      loading.resolve([{ endpointId: '1' }]);
      checking.resolve({ ok: true, devices: [] });
      await Promise.all(gone.map(({ answer }) => answer));
      expect(inFlight()).toBe(0);
      const next = get();
      expect(inFlight()).toBe(1);
      await next.answer;
      expect(inFlight()).toBe(0);
    });

    it('counts nothing for a refused request', async () => {
      const { inFlight, post } = setUpRoutes();
      const requests = Array.from({ length: MAX_IN_FLIGHT + 3 }, post);
      expect(inFlight()).toBe(MAX_IN_FLIGHT);
      const refused = await Promise.all(
        requests.slice(MAX_IN_FLIGHT).map(({ answer }) => answer),
      );
      expect(refused.map(({ status }) => status)).toEqual([429, 429, 429]);
      expect(inFlight()).toBe(MAX_IN_FLIGHT);
    });
  });
});
