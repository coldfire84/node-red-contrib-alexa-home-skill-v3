/**
 * The device list the editor shows in the device picker, from the
 * service's `GET https://<web API host>/api/v1/devices` with the account's
 * credentials (HTTP basic authentication). Failures are values with a
 * message for the log. Pure apart from the injected HTTP client.
 */
import type { HttpClient } from '../core/ports.js';

import { isDevicesRevision } from './notifications.js';

/**
 * The response header that names the revision the list was read at: digits
 * only. The same revision the devices notification carries.
 */
const DEVICES_REVISION_HEADER = 'x-devices-revision';

/** Digits only, as the revision header carries it. */
const DIGITS = /^\d{1,16}$/u;

/**
 * The revision in the header, or undefined when it is missing or not digits
 * only (the revision is then unknown).
 */
function parseDevicesRevision(header: string | undefined): number | undefined {
  const value = header?.trim() ?? '';
  if (!DIGITS.test(value)) return undefined;
  const revision = Number(value);
  return isDevicesRevision(revision) ? revision : undefined;
}

/** How long to wait for the service. */
export const DEVICES_REQUEST_TIMEOUT_MS = 10_000;
/** The largest device list read, in bytes. */
export const DEVICES_MAX_BYTES = 5_000_000;
const BYTES_PER_MB = 1_000_000;

const HTTP_OK = 200;
const MS_PER_SECOND = 1000;

/**
 * The web API setting: a host name (underscores allowed, as in Docker
 * Compose service names), an IPv4 address or a bracketed IPv6 address,
 * optionally with a port. Nothing else: no scheme, path, credentials,
 * query or whitespace.
 */
const WEB_API_HOST = /^(?:[\w.-]+|\[[\da-f:.]+\])(?::\d{1,5})?$/i;

/** Whether the setting is a host (and port) the URL can be built from. */
function isWebApiHost(value: string): boolean {
  return WEB_API_HOST.test(value) && URL.canParse(`https://${value}/`);
}

export interface DevicesAccount {
  /** The "Web API Hostname" setting, for example red.cb-net.co.uk. */
  readonly webApiHost: string;
  readonly username: string;
  readonly password: string;
}

export type DevicesResult =
  /**
   * The parsed JSON the service returned (a list of devices), and the
   * revision it names in X-Devices-Revision, when it names a valid one.
   */
  | { readonly ok: true; readonly devices: unknown; readonly revision?: number }
  | {
      readonly ok: false;
      readonly error:
        'invalid-host' | 'timeout' | 'network' | 'status' | 'malformed';
      /** Completes "Could not fetch the device list: …". */
      readonly message: string;
      /** The service's HTTP status, for the 'status' error. */
      readonly status?: number;
    };

/**
 * HTTP basic authentication, UTF-8 encoded. Buffer, not a spread of the
 * bytes into String.fromCodePoint: that passes each byte as an argument and
 * throws for a long enough credential.
 */
function basicAuth(username: string, password: string): string {
  const credentials = Buffer.from([username, password].join(':'));
  return `Basic ${credentials.toString('base64')}`;
}

function parseDevices(body: string, revisionHeader?: string): DevicesResult {
  const revision = parseDevicesRevision(revisionHeader);
  try {
    return {
      ok: true,
      devices: JSON.parse(body) as unknown,
      ...(revision === undefined ? {} : { revision }),
    };
  } catch {
    return {
      ok: false,
      error: 'malformed',
      message: 'the web API did not return JSON',
    };
  }
}

/**
 * Fetches an account's device list. Never rejects. `userAgent` names the
 * add-in and its versions (core/client-identity.ts).
 */
export async function fetchDevices(
  http: HttpClient,
  account: DevicesAccount,
  userAgent: string,
  signal?: AbortSignal,
): Promise<DevicesResult> {
  if (!isWebApiHost(account.webApiHost)) {
    return {
      ok: false,
      error: 'invalid-host',
      message: `the web API host ${JSON.stringify(account.webApiHost)} is not a host name`,
    };
  }
  const result = await http.get(
    `https://${account.webApiHost}/api/v1/devices`,
    {
      headers: {
        authorization: basicAuth(account.username, account.password),
        'user-agent': userAgent,
      },
      timeoutMs: DEVICES_REQUEST_TIMEOUT_MS,
      maxBytes: DEVICES_MAX_BYTES,
      ...(signal === undefined ? {} : { signal }),
    },
  );
  if (!result.ok && result.error === 'too-large') {
    return {
      ok: false,
      error: 'malformed',
      message: `the device list from ${account.webApiHost} is larger than ${String(DEVICES_MAX_BYTES / BYTES_PER_MB)} MB`,
    };
  }
  if (!result.ok) {
    return result.error === 'timeout'
      ? {
          ok: false,
          error: 'timeout',
          message: `no response from ${account.webApiHost} within ${String(DEVICES_REQUEST_TIMEOUT_MS / MS_PER_SECOND)} s`,
        }
      : {
          ok: false,
          error: 'network',
          message: `${account.webApiHost} is unreachable (${result.detail})`,
        };
  }
  if (result.status !== HTTP_OK) {
    return {
      ok: false,
      error: 'status',
      status: result.status,
      message: `${account.webApiHost} returned HTTP ${String(result.status)}`,
    };
  }
  return parseDevices(result.body, result.headers?.[DEVICES_REVISION_HEADER]);
}
