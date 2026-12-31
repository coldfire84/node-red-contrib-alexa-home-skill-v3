import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it, vi } from 'vitest';

import { createHttpClient } from '../../../src/transport/http.js';

const options = {
  headers: { authorization: 'Basic x' },
  timeoutMs: 5000,
  maxBytes: 1000,
};

/** A fetch that never answers, rejecting when its signal aborts. */
const hang = (_url: string, init: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    const abort = (): void => {
      reject(init.signal?.reason as Error);
    };
    if (init.signal?.aborted === true) abort();
    init.signal?.addEventListener('abort', abort);
  });

describe('createHttpClient', () => {
  it('returns the status and body, and passes headers, a time limit and no redirects', async () => {
    const fetchImpl = vi.fn<
      (url: string, init: RequestInit) => Promise<Response>
    >(() =>
      Promise.resolve(
        new Response('[1]', {
          status: 200,
          headers: { 'X-Devices-Revision': '12', 'Content-Type': 'text/plain' },
        }),
      ),
    );
    const result = await createHttpClient(fetchImpl).get(
      'https://example.test/x',
      options,
    );
    expect(result).toEqual({
      ok: true,
      status: 200,
      body: '[1]',
      headers: { 'content-type': 'text/plain', 'x-devices-revision': '12' },
    });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('https://example.test/x');
    expect(init).toMatchObject({
      method: 'GET',
      headers: { authorization: 'Basic x' },
      redirect: 'error',
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('does not follow a redirect', async () => {
    let requests = 0;
    const server = createServer((request, response) => {
      requests += 1;
      if (request.url === '/devices') {
        response.writeHead(302, { location: '/elsewhere' }).end();
      } else {
        response.writeHead(200).end('[]');
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const { port } = server.address() as AddressInfo;
      // A generous time limit: a busy machine must not turn the refused
      // redirect into a timeout.
      const result = await createHttpClient().get(
        `http://127.0.0.1:${String(port)}/devices`,
        { ...options, timeoutMs: 30_000 },
      );
      expect(result).toMatchObject({ ok: false, error: 'network' });
      expect(requests).toBe(1);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }, 40_000);

  it('resolves a timeout when the time limit passes', async () => {
    const result = await createHttpClient(hang).get('https://x.test', {
      ...options,
      timeoutMs: 10,
    });
    expect(result).toEqual({
      ok: false,
      error: 'timeout',
      detail: 'no response in time',
    });
  });

  it('resolves a timeout when a signal is given and does not abort', async () => {
    const result = await createHttpClient(hang).get('https://x.test', {
      ...options,
      timeoutMs: 10,
      signal: new AbortController().signal,
    });
    expect(result).toMatchObject({ ok: false, error: 'timeout' });
  });

  it('says fetch failed when its cause has no message', async () => {
    const redirected = (): Promise<Response> =>
      Promise.reject(new TypeError('fetch failed', { cause: new Error('') }));
    expect(
      await createHttpClient(redirected).get('https://x.test', options),
    ).toEqual({ ok: false, error: 'network', detail: 'fetch failed' });
  });

  it("resolves a network error with fetch's cause", async () => {
    const refused = (): Promise<Response> =>
      Promise.reject(
        new TypeError('fetch failed', {
          cause: new Error('connect ECONNREFUSED 127.0.0.1:443'),
        }),
      );
    expect(
      await createHttpClient(refused).get('https://x.test', options),
    ).toEqual({
      ok: false,
      error: 'network',
      detail: 'connect ECONNREFUSED 127.0.0.1:443',
    });
  });

  it.each([
    [new Error('plain error'), 'plain error'],
    ['a string', 'a string'],
  ])(
    'resolves other failures (%s) as network errors',
    async (thrown, detail) => {
      const failing = (): Promise<Response> =>
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- fetch implementations may reject with anything
        Promise.reject(thrown);
      expect(
        await createHttpClient(failing).get('https://x.test', options),
      ).toEqual({ ok: false, error: 'network', detail });
    },
  );

  it.each([
    ['says so', { 'content-length': '1001' }],
    ['does not say so', {}],
  ])(
    'refuses a body larger than maxBytes, whether its length %s',
    async (_name, headers) => {
      const large = (): Promise<Response> =>
        Promise.resolve(
          new Response(new Blob(['x'.repeat(1001)]).stream(), { headers }),
        );
      expect(
        await createHttpClient(large).get('https://x.test', options),
      ).toEqual({
        ok: false,
        error: 'too-large',
        detail: 'the response is too large',
      });
    },
  );

  it('reads a body of exactly maxBytes, and an empty one', async () => {
    const sized = (body: string | null) => (): Promise<Response> =>
      Promise.resolve(new Response(body));
    expect(
      await createHttpClient(sized('x'.repeat(1000))).get(
        'https://x.test',
        options,
      ),
    ).toMatchObject({ ok: true, body: 'x'.repeat(1000) });
    expect(
      await createHttpClient(sized(null)).get('https://x.test', options),
    ).toMatchObject({ ok: true, body: '' });
  });

  it('aborts on the given signal as a network error', async () => {
    const controller = new AbortController();
    const result = createHttpClient(hang).get('https://x.test', {
      ...options,
      timeoutMs: 60_000,
      signal: controller.signal,
    });
    controller.abort();
    expect(await result).toMatchObject({ ok: false, error: 'network' });
  });

  it('aborts on a signal aborted before the request', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await createHttpClient(hang).get('https://x.test', {
      ...options,
      timeoutMs: 60_000,
      signal: controller.signal,
    });
    expect(result).toMatchObject({ ok: false, error: 'network' });
  });

  it('uses the global fetch by default', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 201 }));
    expect(
      await createHttpClient().get('https://x.test', options),
    ).toMatchObject({
      ok: true,
      status: 201,
      body: 'ok',
    });
    spy.mockRestore();
  });
});
