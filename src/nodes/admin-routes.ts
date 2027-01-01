/**
 * The editor's admin API for the account check and the device picker,
 * under /alexa-smart-home-v3/. Every route needs the editor user's
 * permission on the account node type (red.auth.needsPermission): reading
 * for the device list the runtime already has, writing (an editor, not a
 * read-only viewer) for the check, which signs in to the service.
 * The check takes JSON only (415 otherwise), of at most 4 KiB (413, account-check.ts):
 * Node-RED has parsed the body by then, so its declared and parsed sizes
 * are both checked. A device list is served only for a deployed account.
 * Both routes share one cap of 16 requests in flight, counted from when
 * the handler starts until the response is sent or the connection closes;
 * another request gets a 429 at once. The editor sends one or two at a
 * time per open dialog, so 16 leaves room for several editors, while
 * bounding the answers being written to 16 device lists.
 * Request bodies are never logged, and the devices' stored state (the
 * list's bridge details) never reaches the browser. The Devices sidebar's
 * routes (devices-routes.ts) share the cap.
 */
import { codedError } from '../core/errors.js';
import { withoutBridgeDetails } from '../core/state/restore.js';

import { createAccountCheck } from './account-check.js';
import { findAccount } from './config-node.js';
import type { DeviceLists } from './device-lists.js';
import { registerDevicesRoutes, type RouteKit } from './devices-routes.js';
import type { NodeAPI } from './red-ports.js';

const ROOT = '/alexa-smart-home-v3';
const READ = 'alexa-smart-home-v3-conf.read';
/** What acting on an account asks for; the Devices sidebar asks the same. */
export const WRITE_PERMISSION = 'alexa-smart-home-v3-conf.write';

const HTTP_NOT_FOUND = 404;
const HTTP_UNSUPPORTED_TYPE = 415;
const HTTP_TOO_MANY = 429;
const HTTP_SERVER_ERROR = 500;
const JSON_TYPE = 'application/json';

/** The most requests to these routes in flight at once. */
export const MAX_IN_FLIGHT = 16;

type Handler = Parameters<NodeAPI['httpAdmin']['get']>[1];
type Request = Parameters<Handler>[0];
type Response = Parameters<Handler>[1];

/**
 * A route handler whose errors (thrown or rejected) are logged with a code
 * and answered with a 500.
 */
function safely(
  red: NodeAPI,
  handle: (request: Request, response: Response) => unknown,
): Handler {
  const fail = (response: Response, error: unknown): void => {
    red.log.error(codedError('admin-route', error).message);
    response.sendStatus(HTTP_SERVER_ERROR);
  };
  return (request, response) => {
    try {
      Promise.resolve(handle(request, response)).catch((error: unknown) => {
        fail(response, error);
      });
    } catch (error) {
      fail(response, error);
    }
  };
}

/**
 * One cap on requests in flight, shared by the routes it wraps. A request
 * counts from when its handler starts until its response is sent
 * ('finish') or its connection closes ('close', also when the client
 * gives up), whichever comes first.
 */
function inFlightLimit(max: number) {
  let inFlight = 0;
  return {
    count: (): number => inFlight,
    wrap:
      (handle: Handler): Handler =>
      (request, response, next) => {
        if (inFlight >= max) {
          response.status(HTTP_TOO_MANY).send({
            ok: false,
            reason: 'busy',
            message: 'Node-RED is busy. Try again in a few seconds.',
          });
          return;
        }
        inFlight += 1;
        let isCounted = true;
        const release = (): void => {
          if (!isCounted) return;
          isCounted = false;
          inFlight -= 1;
        };
        response.once('finish', release);
        response.once('close', release);
        handle(request, response, next);
      },
  };
}

/** Whether the request says its body is JSON. */
function isJson(request: Request): boolean {
  const type = request.headers['content-type'];
  return (
    typeof type === 'string' &&
    type.split(';', 1)[0]?.trim().toLowerCase() === JSON_TYPE
  );
}

/**
 * The body's size in bytes: the larger of its Content-Length and its
 * parsed form, so a body sent without a length is measured too.
 */
function bodyBytes(request: Request): number {
  const length = Number(request.headers['content-length']);
  // Undefined when there is no body.
  const json = JSON.stringify(request.body) as string | undefined;
  const parsed = json === undefined ? 0 : Buffer.byteLength(json);
  return Math.max(Number.isFinite(length) ? length : 0, parsed);
}

/** What the Devices sidebar's routes share with these. */
const routeKit = (
  red: NodeAPI,
  limit: ReturnType<typeof inFlightLimit>,
): RouteKit => ({
  root: ROOT,
  readPermission: READ,
  writePermission: WRITE_PERMISSION,
  limit: limit.wrap,
  safely: (handle) => safely(red, handle),
  isJson,
});

export function registerAdminRoutes(
  red: NodeAPI,
  deviceLists: DeviceLists,
  now: () => number = Date.now,
): { readonly inFlight: () => number } {
  const limit = inFlightLimit(MAX_IN_FLIGHT);
  const check = createAccountCheck({
    deviceLists,
    now,
    findStored: (id) => {
      const account = findAccount(red, id);
      return account === undefined
        ? undefined
        : {
            username: account.username,
            password: account.password,
            webApiHost: account.webapiurl,
          };
    },
  });

  // Signs in with the editor's settings for an account (deployed or not)
  // and answers with its devices, or the reason it could not.
  red.httpAdmin.post(
    `${ROOT}/check-account`,
    red.auth.needsPermission(WRITE_PERMISSION),
    limit.wrap(
      safely(red, async (request, response) => {
        if (!isJson(request)) {
          response.status(HTTP_UNSUPPORTED_TYPE).send({
            ok: false,
            reason: 'invalid-request',
            message: 'The account check accepts JSON only.',
          });
          return;
        }
        const { status, body } = await check(request.body, bodyBytes(request));
        response.status(status).send(body);
      }),
    ),
  );

  // The device list a deployed account keeps current; fetched now when the
  // account has none yet (it waits a random time after starting). Any
  // other ID, deployed node or not, gets a 404.
  red.httpAdmin.get(
    `${ROOT}/devices/:id`,
    red.auth.needsPermission(READ),
    limit.wrap(
      safely(red, async (request, response) => {
        const id = request.params.id ?? '';
        const devices =
          findAccount(red, id) === undefined
            ? undefined
            : await deviceLists.load(id);
        if (devices) {
          // The stored state stays in Node-RED: the editor has no use for it.
          response.send(withoutBridgeDetails(devices));
        } else {
          response.status(HTTP_NOT_FOUND).send();
        }
      }),
    ),
  );
  registerDevicesRoutes(red, routeKit(red, limit), deviceLists, now);
  return { inFlight: limit.count };
}
