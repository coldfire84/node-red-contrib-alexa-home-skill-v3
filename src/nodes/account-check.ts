/**
 * The editor's account check: signs in to the service with the
 * settings in the editor (before they are deployed) and answers with the
 * account's devices, or a plain reason why not. The account and device
 * pickers use it, so a new or changed account works without a deploy.
 *
 * Rules:
 *  - The settings come in the request body, never the URL. A password the
 *    editor does not have (Node-RED's "__PWRD__" placeholder, or none) is
 *    taken from the deployed account node with the same ID, and only from
 *    an account node, and only to sign in as the deployed username at the
 *    deployed Web API host: with another username or host the password must
 *    be entered again, so a saved password never goes to a host it was not
 *    saved for.
 *  - At most one request to the service per account at a time, and none
 *    within 2 s of the last one ending. The account is the Web API host and
 *    the username as typed: the service matches usernames exactly, so
 *    "Alice" and "alice" are two accounts. Node IDs do not count, so new
 *    nodes cannot get round it. A repeat of the same check in that time gets
 *    the same answer; a different one is refused (429).
 *  - At most 4 checks run at once over all accounts, and at most 8
 *    answers are held (running, or kept for a repeat); another check is
 *    refused (429), so a flood of node IDs can neither open a flood of
 *    requests nor hold a flood of device lists in memory.
 *  - Two checks are the same only with the same password: an HMAC of it,
 *    with a key made at random for this process, is part of the check's
 *    fingerprint (never the password itself), so a changed password never
 *    gets the answer for the old one.
 *  - A check with the stored password is never the same check as one with
 *    a typed password, whatever was typed: a repeat that guesses the stored
 *    password is refused like any other, and only a check that uses the
 *    stored password reaches the deployed account's own device list. So
 *    the answers never tell whether a guess was the stored password.
 *  - An answer, with its device list, is kept for the 2 s of a repeat and
 *    then dropped.
 *  - Nothing here logs, and no answer repeats the password.
 */
import { createHmac, randomBytes } from 'node:crypto';

import { withoutBridgeDetails } from '../core/state/restore.js';

import type { DeviceLists } from './device-lists.js';

/** Node-RED's stand-in for a stored password in the editor (4.1 and 5). */
export const STORED_PASSWORD = '__PWRD__';

/** The largest request body accepted, in bytes. */
export const MAX_BODY_BYTES = 4096;

/** The quiet time after a check, per account. */
export const CHECK_INTERVAL_MS = 2000;

/** The most checks that run at once, over all accounts. */
export const MAX_RUNNING_CHECKS = 4;

/** The most answers held at once (running or kept for a repeat). */
export const MAX_KEPT_ANSWERS = 8;

const MAX_ID_LENGTH = 64;
const MAX_FIELD_LENGTH = 1024;
const NODE_ID = /^[\w.-]+$/;

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_LARGE = 413;
const HTTP_TOO_MANY = 429;
const HTTP_BAD_GATEWAY = 502;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;

/** Why a check failed, for the editor to choose its wording. */
type CheckReason =
  | 'invalid-request'
  | 'too-large'
  | 'incomplete'
  | 'password-needed'
  | 'invalid-host'
  | 'busy'
  | 'credentials'
  | 'timeout'
  | 'unreachable'
  | 'service';

type CheckBody =
  | { readonly ok: true; readonly count: number; readonly devices: unknown[] }
  | {
      readonly ok: false;
      readonly reason: CheckReason;
      /** A sentence for the editor; never contains the password. */
      readonly message: string;
    };

export interface CheckAnswer {
  readonly status: number;
  readonly body: CheckBody;
}

/** A deployed account's stored settings. */
export interface StoredAccount {
  readonly username: unknown;
  readonly password: unknown;
  readonly webApiHost: unknown;
}

export interface AccountCheckServices {
  readonly deviceLists: DeviceLists;
  /** The deployed account node with this ID; undefined for any other node. */
  readonly findStored: (id: string) => StoredAccount | undefined;
  readonly now: () => number;
  /**
   * Runs `run` after `ms`, without keeping Node.js running; a timer by
   * default.
   */
  readonly later?: (ms: number, run: () => void) => void;
}

const unrefTimer = (ms: number, run: () => void): void => {
  setTimeout(run, ms).unref();
};

interface Settings {
  readonly id: string;
  readonly username: string;
  readonly password: string;
  readonly webApiHost: string;
  /** Whether the password is the deployed account's, not one typed. */
  readonly isStoredPassword: boolean;
}

const failure = (
  status: number,
  reason: CheckReason,
  message: string,
): CheckAnswer => ({ status, body: { ok: false, reason, message } });

const INCOMPLETE = failure(
  HTTP_BAD_REQUEST,
  'incomplete',
  'Enter the username, password and Web API Hostname.',
);

const PASSWORD_NEEDED = failure(
  HTTP_BAD_REQUEST,
  'password-needed',
  'The username or Web API Hostname has changed. Enter the password again.',
);

const INVALID = failure(
  HTTP_BAD_REQUEST,
  'invalid-request',
  'The add-in could not read the request.',
);

const BUSY = failure(
  HTTP_TOO_MANY,
  'busy',
  'Checked a moment ago. Try again in a few seconds.',
);

const ALL_BUSY = failure(
  HTTP_TOO_MANY,
  'busy',
  'Node-RED is checking other accounts. Try again in a few seconds.',
);

/** A string field of the body: absent, or a string of a sensible length. */
function field(
  body: Record<string, unknown>,
  name: string,
): string | null | undefined {
  const value = body[name];
  if (value === undefined || value === null) return undefined;
  return typeof value === 'string' && value.length <= MAX_FIELD_LENGTH
    ? value
    : null;
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';

interface Fields {
  readonly id: string;
  readonly username: string | undefined;
  readonly password: string | undefined;
  readonly webApiHost: string | undefined;
}

const isNodeId = (id: unknown): id is string =>
  typeof id === 'string' && id.length <= MAX_ID_LENGTH && NODE_ID.test(id);

/** The request body's fields, or null when it is not a check request. */
function readFields(body: unknown): Fields | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return null;
  }
  const fields = body as Record<string, unknown>;
  const username = field(fields, 'username');
  const password = field(fields, 'password');
  const webApiHost = field(fields, 'webapi');
  if (
    !isNodeId(fields.id) ||
    username === null ||
    password === null ||
    webApiHost === null
  ) {
    return null;
  }
  return { id: fields.id, username, password, webApiHost };
}

/**
 * The HTTPS origin a Web API host setting names, for comparing two
 * settings: lower case, without the default port.
 */
function originOf(host: string): string {
  try {
    return new URL(`https://${host}/`).host;
  } catch {
    return host.toLowerCase();
  }
}

/** Whether the settings sign in as the stored account at its host. */
const isStoredAccount = (
  settings: Pick<Settings, 'username' | 'webApiHost'>,
  stored: StoredAccount,
): boolean =>
  settings.username === text(stored.username) &&
  originOf(settings.webApiHost) === originOf(text(stored.webApiHost).trim());

/** Whether the editor sent a password of its own. */
const isTyped = (password: string | undefined): password is string =>
  password !== undefined && password !== STORED_PASSWORD;

/**
 * The password to sign in with: the editor's, else the deployed account's
 * when the settings are for that account; null when it must be entered.
 */
function passwordFor(
  fields: Fields,
  account: Pick<Settings, 'username' | 'webApiHost'>,
  stored: StoredAccount | undefined,
): string | null {
  if (isTyped(fields.password)) return fields.password;
  const password = text(stored?.password);
  if (stored === undefined || password === '') return password;
  return isStoredAccount(account, stored) ? password : null;
}

/** The settings to check: the editor's, with the stored ones filling gaps. */
function settingsFrom(
  body: unknown,
  findStored: AccountCheckServices['findStored'],
): Settings | CheckAnswer {
  const fields = readFields(body);
  if (fields === null) return INVALID;
  const stored = findStored(fields.id);
  const account = {
    username: fields.username ?? text(stored?.username),
    webApiHost: (fields.webApiHost ?? text(stored?.webApiHost)).trim(),
  };
  const password = passwordFor(fields, account, stored);
  if (password === null) return PASSWORD_NEEDED;
  if (password === '' || Object.values(account).includes('')) {
    return INCOMPLETE;
  }
  return {
    id: fields.id,
    ...account,
    password,
    isStoredPassword: !isTyped(fields.password),
  };
}

type Fetched = Awaited<ReturnType<DeviceLists['refresh']>>;
type Failed = Extract<Fetched, { ok: false }>;

/** Why a fetch failed, in plain words. */
function explain(result: Failed, host: string): CheckAnswer {
  switch (result.error) {
    case 'invalid-host': {
      return failure(
        HTTP_BAD_REQUEST,
        'invalid-host',
        'The Web API Hostname must be a host name, such as red.cb-net.co.uk.',
      );
    }
    case 'timeout': {
      return failure(
        HTTP_BAD_GATEWAY,
        'timeout',
        `${host} did not answer within 10 seconds. Try again later.`,
      );
    }
    case 'network': {
      return failure(
        HTTP_BAD_GATEWAY,
        'unreachable',
        `Can't reach ${host}. Check the Web API Hostname and the internet connection.`,
      );
    }
    case 'status': {
      return result.status === HTTP_UNAUTHORIZED ||
        result.status === HTTP_FORBIDDEN
        ? failure(
            HTTP_BAD_GATEWAY,
            'credentials',
            'Wrong username or password.',
          )
        : failure(
            HTTP_BAD_GATEWAY,
            'service',
            `${host} returned HTTP ${String(result.status)}. Try again later.`,
          );
    }
    default: {
      return failure(
        HTTP_BAD_GATEWAY,
        'service',
        `${host} did not return a device list.`,
      );
    }
  }
}

/** The editor's answer for a fetch. */
function answer(result: Fetched, host: string): CheckAnswer {
  if (!result.ok) return explain(result, host);
  return Array.isArray(result.devices)
    ? {
        status: HTTP_OK,
        body: {
          ok: true,
          count: result.devices.length,
          // The stored state stays in Node-RED.
          devices: withoutBridgeDetails(result.devices) as unknown[],
        },
      }
    : failure(
        HTTP_BAD_GATEWAY,
        'service',
        `${host} did not return a device list.`,
      );
}

/** The settings to sign in with, as the device lists take them. */
const accountOf = ({ id, webApiHost, username, password }: Settings) => ({
  id,
  webApiHost,
  username,
  password,
});

/** The key of the fingerprints: random, made once per process, never stored. */
const FINGERPRINT_KEY_BYTES = 32;
const FINGERPRINT_KEY = randomBytes(FINGERPRINT_KEY_BYTES);

/**
 * The account a check signs in to, for its quiet time: the Web API host's
 * origin and the exact username.
 */
const accountKey = ({ username, webApiHost }: Settings): string =>
  JSON.stringify([originOf(webApiHost), username]);

/**
 * A one-way digest of the settings, to spot a repeated check: an HMAC
 * with a per-process key, so the password cannot be recovered from it or
 * compared outside this process. Whether the password was the stored one
 * is part of it, so a typed password never matches a stored one.
 */
function fingerprint(settings: Settings): string {
  return createHmac('sha256', FINGERPRINT_KEY)
    .update(
      JSON.stringify([
        accountKey(settings),
        settings.isStoredPassword,
        settings.password,
      ]),
    )
    .digest('hex');
}

interface Recent {
  readonly fingerprint: string;
  readonly answer: Promise<CheckAnswer>;
  /** When the fetch ended; undefined while it runs. */
  endedAt: number | undefined;
}

/**
 * The account check. `check(body, bodyBytes)` never rejects; bodyBytes is
 * the request's Content-Length, when it has one.
 */
export function createAccountCheck(
  services: AccountCheckServices,
): (body: unknown, bodyBytes?: number) => Promise<CheckAnswer> {
  const recent = new Map<string, Recent>();
  let running = 0;

  const isQuiet = (entry: Recent, now: number): boolean =>
    entry.endedAt === undefined || now - entry.endedAt < CHECK_INTERVAL_MS;

  const forget = (now: number): void => {
    for (const [key, entry] of recent) {
      if (!isQuiet(entry, now)) recent.delete(key);
    }
  };

  return (body, bodyBytes = 0) => {
    if (bodyBytes > MAX_BODY_BYTES) {
      return Promise.resolve(
        failure(HTTP_TOO_LARGE, 'too-large', 'The request is too large.'),
      );
    }
    const settings = settingsFrom(body, services.findStored);
    if ('status' in settings) return Promise.resolve(settings);
    const now = services.now();
    forget(now);
    const digest = fingerprint(settings);
    const key = accountKey(settings);
    const last = recent.get(key);
    if (last !== undefined) {
      return last.fingerprint === digest ? last.answer : Promise.resolve(BUSY);
    }
    if (running >= MAX_RUNNING_CHECKS || recent.size >= MAX_KEPT_ANSWERS) {
      return Promise.resolve(ALL_BUSY);
    }
    running += 1;
    const entry: Recent = {
      fingerprint: digest,
      endedAt: undefined,
      answer: services.deviceLists
        .refresh(accountOf(settings), {
          quiet: true,
          usesStoredPassword: settings.isStoredPassword,
        })
        .then((result) => answer(result, settings.webApiHost))
        .finally(() => {
          running -= 1;
          entry.endedAt = services.now();
          // Drops the answer and its device list once no repeat can use it.
          (services.later ?? unrefTimer)(CHECK_INTERVAL_MS, () => {
            if (recent.get(key) === entry) recent.delete(key);
          });
        }),
    };
    recent.set(key, entry);
    return entry.answer;
  };
}
