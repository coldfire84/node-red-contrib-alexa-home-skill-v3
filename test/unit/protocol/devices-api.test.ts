import { describe, expect, it } from 'vitest';

import type { HttpClient, HttpResult } from '../../../src/core/ports.js';
import {
  DEVICES_MAX_BYTES,
  DEVICES_REQUEST_TIMEOUT_MS,
  fetchDevices,
} from '../../../src/protocol/devices-api.js';
import { discoveryEndpoint } from '../../fixtures/devices.js';

const AGENT = 'node-red-contrib-alexa-smart-home/0.5.0 node-red/5.0.12 node/24';

const account = {
  webApiHost: 'web.example',
  username: 'alice',
  password: 'pässwörd',
};

function fakeHttp(result: HttpResult): HttpClient & {
  readonly calls: {
    url: string;
    headers: Record<string, string>;
    timeoutMs: number;
    maxBytes?: number;
    signal?: AbortSignal;
  }[];
} {
  const calls: {
    url: string;
    headers: Record<string, string>;
    timeoutMs: number;
    maxBytes?: number;
    signal?: AbortSignal;
  }[] = [];
  return {
    calls,
    get(url, { headers, timeoutMs, maxBytes, signal }) {
      calls.push({ url, headers: { ...headers }, timeoutMs, maxBytes, signal });
      return Promise.resolve(result);
    },
  };
}

describe('fetchDevices', () => {
  it('reads at most DEVICES_MAX_BYTES, passing the abort signal on', async () => {
    const http = fakeHttp({
      ok: false,
      error: 'too-large',
      detail: 'the response is too large',
    });
    const { signal } = new AbortController();
    expect(await fetchDevices(http, account, AGENT, signal)).toEqual({
      ok: false,
      error: 'malformed',
      message: 'the device list from web.example is larger than 5 MB',
    });
    expect(http.calls[0]).toMatchObject({
      maxBytes: DEVICES_MAX_BYTES,
      signal,
    });
  });

  it('signs in with a very long credential without throwing', async () => {
    const http = fakeHttp({ ok: true, status: 200, body: '[]' });
    const password = 'p'.repeat(500_000);
    await expect(
      fetchDevices(http, { ...account, password }, AGENT),
    ).resolves.toEqual({ ok: true, devices: [] });
    const encoded = Buffer.from(['alice', password].join(':')).toString(
      'base64',
    );
    expect(http.calls[0]?.headers.authorization).toBe(`Basic ${encoded}`);
  });

  it('GETs /api/v1/devices with basic authentication and a time limit', async () => {
    const lamp = discoveryEndpoint('1', 'Lamp', ['PowerController']);
    const http = fakeHttp({
      ok: true,
      status: 200,
      body: JSON.stringify([lamp]),
    });
    expect(await fetchDevices(http, account, AGENT)).toEqual({
      ok: true,
      devices: [lamp],
    });
    const [call] = http.calls;
    expect(call?.url).toBe('https://web.example/api/v1/devices');
    expect(call?.timeoutMs).toBe(DEVICES_REQUEST_TIMEOUT_MS);
    const encoded = (call?.headers.authorization ?? '').replace('Basic ', '');
    expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe(
      'alice:pässwörd',
    );
  });

  it.each([
    ['12', 12],
    [' 12 ', 12],
    ['0', 0],
    ['-1', undefined],
    ['1.5', undefined],
    ['1e3', undefined],
    ['0x10', undefined],
    ['12abc', undefined],
    ['9007199254740992', undefined],
    ['', undefined],
    [undefined, undefined],
  ])(
    'reads the X-Devices-Revision header %j as revision %j',
    async (header, revision) => {
      const http = fakeHttp({
        ok: true,
        status: 200,
        body: '[]',
        ...(header === undefined
          ? {}
          : { headers: { 'x-devices-revision': header } }),
      });
      expect(await fetchDevices(http, account, AGENT)).toEqual({
        ok: true,
        devices: [],
        ...(revision === undefined ? {} : { revision }),
      });
    },
  );

  it('sends the User-Agent it is given, and no other headers', async () => {
    const http = fakeHttp({ ok: true, status: 200, body: '[]' });
    await fetchDevices(http, account, AGENT);
    expect(
      Object.keys(http.calls[0]?.headers ?? {}).toSorted((left, right) =>
        left.localeCompare(right),
      ),
    ).toEqual(['authorization', 'user-agent']);
    expect(http.calls[0]?.headers['user-agent']).toBe(AGENT);
  });

  it.each([
    [
      { ok: true, status: 401, body: 'no' },
      'status',
      'web.example returned HTTP 401',
    ],
    [
      { ok: true, status: 200, body: '<html>' },
      'malformed',
      'the web API did not return JSON',
    ],
    [
      { ok: false, error: 'timeout', detail: 'no response in time' },
      'timeout',
      'no response from web.example within 10 s',
    ],
    [
      {
        ok: false,
        error: 'network',
        detail: 'getaddrinfo ENOTFOUND web.example',
      },
      'network',
      'web.example is unreachable (getaddrinfo ENOTFOUND web.example)',
    ],
  ] as const)('reports %j as %s', async (result, error, message) => {
    expect(await fetchDevices(fakeHttp(result), account, AGENT)).toEqual({
      ok: false,
      error,
      message,
      ...(error === 'status' ? { status: 401 } : {}),
    });
  });

  it.each([
    ['web.example', 'https://web.example/api/v1/devices'],
    ['my_web', 'https://my_web/api/v1/devices'],
    [
      'web-1.internal_net.example',
      'https://web-1.internal_net.example/api/v1/devices',
    ],
    ['127.0.0.1', 'https://127.0.0.1/api/v1/devices'],
    ['[::1]', 'https://[::1]/api/v1/devices'],
    ['[fd00::20]:8443', 'https://[fd00::20]:8443/api/v1/devices'],
    ['web.example:8443', 'https://web.example:8443/api/v1/devices'],
    ['my_web:3000', 'https://my_web:3000/api/v1/devices'],
  ])('accepts the host %j', async (webApiHost, url) => {
    const http = fakeHttp({ ok: true, status: 200, body: '[]' });
    expect(await fetchDevices(http, { ...account, webApiHost }, AGENT)).toEqual(
      {
        ok: true,
        devices: [],
      },
    );
    expect(http.calls.map((call) => call.url)).toEqual([url]);
  });

  it.each([
    'https://web.example',
    'http://web.example',
    'web.example/path',
    'web.example/',
    'web.example?x=1',
    'web.example#x',
    'user:pw@web.example',
    'user@web.example',
    '',
    'web example',
    ' web.example',
    'web.example\n',
    'web.example:',
    'web.example:99999',
    'web.example:port',
    '::1',
    '[::1',
    '[web.example]',
  ])('refuses the host %j without a request', async (webApiHost) => {
    const http = fakeHttp({ ok: true, status: 200, body: '[]' });
    expect(
      await fetchDevices(http, { ...account, webApiHost }, AGENT),
    ).toMatchObject({
      ok: false,
      error: 'invalid-host',
    });
    expect(http.calls).toEqual([]);
  });

  it('never puts the password in a message', async () => {
    const results: HttpResult[] = [
      { ok: true, status: 500, body: account.password },
      { ok: false, error: 'network', detail: 'x' },
      { ok: false, error: 'timeout', detail: 'x' },
    ];
    for (const result of results) {
      const outcome = await fetchDevices(fakeHttp(result), account, AGENT);
      expect(JSON.stringify(outcome)).not.toContain(account.password);
    }
  });
});
