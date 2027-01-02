/**
 * The Devices sidebar's admin routes, under the same root, permissions and
 * cap on requests in flight as the other editor routes (admin-routes.ts):
 * the status and the overview (read permission), and Send now and Clear
 * (write permission: a read-only viewer gets Node-RED's 403). The status is
 * read every 30 s by each open sidebar, so one answer is reused for
 * STATUS_REUSE_MS; Send now and Clear drop it. Each acts on the
 * account node named in the path, through its live session; any other ID
 * gets a 404 with no body. Nothing of a request body is read or logged:
 * the POSTs take JSON only (415 otherwise), as the account check does.
 * Every answer says Cache-Control: no-store.
 */
import type { SendNowResult } from '../core/session/types.js';

import { findAccount } from './config-node.js';
import type { DeviceLists } from './device-lists.js';
import {
  devicesOverview,
  devicesStatus,
  type AccountReading,
} from './devices-overview.js';
import type { NodeAPI } from './red-ports.js';

const ROUTE_STATUS = '/status/:id';
const ROUTE_OVERVIEW = '/overview/:id';
/** How long one status answer is reused for an account. */
export const STATUS_REUSE_MS = 2000;
const ROUTE_SEND_NOW = '/send-now/:id';
const ROUTE_CLEAR = '/clear/:id';

const HTTP_NO_CONTENT = 204;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNSUPPORTED_TYPE = 415;

type Handler = Parameters<NodeAPI['httpAdmin']['get']>[1];
type Request = Parameters<Handler>[0];
type Response = Parameters<Handler>[1];

/** What the admin routes share with these. */
export interface RouteKit {
  readonly root: string;
  readonly readPermission: string;
  readonly writePermission: string;
  /** The shared cap on requests in flight. */
  readonly limit: (handler: Handler) => Handler;
  /** Logs a coded error and answers 500 when the handler fails. */
  readonly safely: (
    handle: (request: Request, response: Response) => unknown,
  ) => Handler;
  readonly isJson: (request: Request) => boolean;
}

/** The answer to Send now: what it sends, or why it cannot. */
const sendNowAnswer = (
  result: SendNowResult,
): { readonly status?: number; readonly body: unknown } =>
  result.ok
    ? { body: { sending: result.sending, devices: result.devices } }
    : {
        status: HTTP_CONFLICT,
        body:
          result.reason === 'too-soon'
            ? { reason: result.reason, retryInMs: result.retryInMs }
            : { reason: result.reason },
      };

type Account = NonNullable<ReturnType<typeof findAccount>>;

/** What a route does for a deployed account. */
type Action = (account: Account, response: Response) => void;

/** A route's handler: a 404 for an ID that is no deployed account. */
function accountHandler(
  red: NodeAPI,
  kit: RouteKit,
  act: Action,
  isPost: boolean,
): Handler {
  return kit.limit(
    kit.safely((request, response) => {
      response.set('Cache-Control', 'no-store');
      if (isPost && !kit.isJson(request)) {
        response.status(HTTP_UNSUPPORTED_TYPE).send({
          ok: false,
          reason: 'invalid-request',
          message: 'Send now and Clear accept JSON only.',
        });
        return;
      }
      const account = findAccount(red, request.params.id ?? '');
      if (account === undefined) response.status(HTTP_NOT_FOUND).send();
      else act(account, response);
    }),
  );
}

const sendNow: Action = (account, response) => {
  const { status, body } = sendNowAnswer(account.session.sendNow());
  if (status !== undefined) response.status(status);
  response.send(body);
};

const clear: Action = (account, response) => {
  account.session.clearKnownState();
  response.status(HTTP_NO_CONTENT).send();
};

/** The status answers reused, by account node ID. */
function createStatusCache(now: () => number) {
  const answers = new Map<
    string,
    { readonly at: number; readonly body: unknown }
  >();
  return {
    get(id: string, make: () => unknown): unknown {
      const kept = answers.get(id);
      if (kept !== undefined && now() - kept.at < STATUS_REUSE_MS) {
        return kept.body;
      }
      const body = make();
      answers.set(id, { at: now(), body });
      return body;
    },
    drop: (id: string): void => {
      answers.delete(id);
    },
  };
}

export function registerDevicesRoutes(
  red: NodeAPI,
  kit: RouteKit,
  deviceLists: DeviceLists,
  now: () => number,
): void {
  const cache = createStatusCache(now);
  const reading = (account: Account): AccountReading => ({
    now: now(),
    list: deviceLists.get(account.id),
    fetchedAt: deviceLists.fetchedAt(account.id),
    failedAt: deviceLists.failedAt(account.id),
    session: account.session.overview(),
  });
  const status: Action = (account, response) => {
    response.send(cache.get(account.id, () => devicesStatus(reading(account))));
  };
  const overview: Action = (account, response) => {
    response.send(devicesOverview(reading(account)));
  };
  for (const [path, act] of [
    [ROUTE_STATUS, status],
    [ROUTE_OVERVIEW, overview],
  ] as const) {
    red.httpAdmin.get(
      kit.root + path,
      red.auth.needsPermission(kit.readPermission),
      accountHandler(red, kit, act, false),
    );
  }
  const dropping =
    (act: Action): Action =>
    (account, response) => {
      cache.drop(account.id);
      act(account, response);
    };
  for (const [path, act] of [
    [ROUTE_SEND_NOW, dropping(sendNow)],
    [ROUTE_CLEAR, dropping(clear)],
  ] as const) {
    red.httpAdmin.post(
      kit.root + path,
      red.auth.needsPermission(kit.writePermission),
      accountHandler(red, kit, act, true),
    );
  }
}
