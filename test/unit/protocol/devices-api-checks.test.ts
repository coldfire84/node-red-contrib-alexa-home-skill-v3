/** What fetchDevices passes on and reads back, exactly. */
import { describe, expect, it } from 'vitest';

import type { HttpClient, HttpResult } from '../../../src/core/ports.js';
import { fetchDevices } from '../../../src/protocol/devices-api.js';

const account = { webApiHost: 'web.example', username: 'a', password: 'p' };

function recordingHttp(result: HttpResult) {
  const options: Parameters<HttpClient['get']>[1][] = [];
  const http: HttpClient = {
    get(_url, given) {
      options.push(given);
      return Promise.resolve(result);
    },
  };
  return { http, options };
}

const ok = (headers?: Record<string, string>): HttpResult => ({
  ok: true,
  status: 200,
  body: '[]',
  ...(headers === undefined ? {} : { headers }),
});

describe('fetchDevices', () => {
  it('passes no signal option when it is given none', async () => {
    const { http, options } = recordingHttp(ok());
    await fetchDevices(http, account, 'agent');
    expect(options[0]).not.toHaveProperty('signal');
  });

  it('passes the signal it is given', async () => {
    const { http, options } = recordingHttp(ok());
    const { signal } = new AbortController();
    await fetchDevices(http, account, 'agent', signal);
    expect(options[0]?.signal).toBe(signal);
  });

  it('has no revision field without a revision header', async () => {
    const { http } = recordingHttp(ok());
    expect(await fetchDevices(http, account, 'agent')).toStrictEqual({
      ok: true,
      devices: [],
    });
  });

  it.each([
    [' 12 ', 12],
    ['0', 0],
    ['9007199254740991', 9_007_199_254_740_991],
  ])('reads the revision header %j', async (header, revision) => {
    const { http } = recordingHttp(ok({ 'x-devices-revision': header }));
    expect(await fetchDevices(http, account, 'agent')).toStrictEqual({
      ok: true,
      devices: [],
      revision,
    });
  });

  it.each(['', 'x', '-1', '1.5', '9007199254740992', '12345678901234567'])(
    'ignores the revision header %j',
    async (header) => {
      const { http } = recordingHttp(ok({ 'x-devices-revision': header }));
      expect(await fetchDevices(http, account, 'agent')).toStrictEqual({
        ok: true,
        devices: [],
      });
    },
  );

  it.each([
    'web.example/path',
    'user@web.example',
    'web.example?x=1',
    'web.example:99999',
    'https://web.example',
    'web example',
    '',
  ])('refuses the web API host %j without a request', async (webApiHost) => {
    const { http, options } = recordingHttp(ok());
    expect(
      await fetchDevices(http, { ...account, webApiHost }, 'agent'),
    ).toStrictEqual({
      ok: false,
      error: 'invalid-host',
      message: `the web API host ${JSON.stringify(webApiHost)} is not a host name`,
    });
    expect(options).toHaveLength(0);
  });

  it.each(['web.example', 'web_api:8443', '192.0.2.1', '[2001:db8::1]:443'])(
    'accepts the web API host %j',
    async (webApiHost) => {
      const { http, options } = recordingHttp(ok());
      await fetchDevices(http, { ...account, webApiHost }, 'agent');
      expect(options).toHaveLength(1);
    },
  );
});
