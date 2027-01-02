/** A fake Node-RED admin API and Express responses, for the route tests. */
import { EventEmitter } from 'node:events';

import { vi } from 'vitest';

import type { DeviceLists } from '../../src/nodes/device-lists.js';
import type { NodeAPI } from '../../src/nodes/red-ports.js';

export type Handler = (
  request: unknown,
  response: unknown,
  next: () => void,
) => unknown;

/** What a route answered, with the headers it set. */
export interface Answer {
  status: number;
  body: unknown;
  /** Only when the route set any. */
  headers?: Record<string, string>;
}

export const JSON_TYPE = 'application/json';

/** A deployed account node, as Node-RED's registry returns it. */
export const deployed = (id: string) => ({
  id,
  type: 'alexa-smart-home-v3-conf',
});

export function fakeRed(getNode: (id: string) => unknown) {
  const routes = new Map<string, Handler[]>();
  const log = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
  };
  const add =
    (method: string) =>
    (path: string, ...handlers: Handler[]) => {
      routes.set(`${method} ${path}`, handlers);
    };
  const red = {
    nodes: { getNode },
    log,
    httpAdmin: { get: add('GET'), post: add('POST'), use: vi.fn() },
    auth: { needsPermission: (permission: string) => permission },
  } as unknown as NodeAPI;
  return { red, routes, log };
}

/** A response as Express gives it: sending ends it ('finish'). */
function fakeResponse(resolve: (answer: Answer) => void) {
  let status = 200;
  const headers: Record<string, string> = {};
  const events = new EventEmitter();
  const end = (answer: Omit<Answer, 'headers'>): void => {
    resolve(Object.keys(headers).length > 0 ? { ...answer, headers } : answer);
    events.emit('finish');
    events.emit('close');
  };
  const response = {
    status(code: number) {
      status = code;
      return response;
    },
    set(field: string, value: string) {
      headers[field.toLowerCase()] = value;
      return response;
    },
    send(body?: unknown) {
      end({ status, body });
    },
    sendStatus(code: number) {
      end({ status: code, body: undefined });
    },
    once(event: string, listener: () => void) {
      events.once(event, listener);
      return response;
    },
    /** The client gives up before the answer: the connection closes. */
    abort() {
      events.emit('close');
    },
  };
  return response;
}

export function open(
  handler: Handler | undefined,
  request: Record<string, unknown>,
) {
  let response: ReturnType<typeof fakeResponse> | undefined;
  const answer = new Promise<Answer>((resolve) => {
    response = fakeResponse(resolve);
  });
  void handler?.(
    { params: {}, headers: {}, ...request },
    response,
    () => undefined,
  );
  return { answer, abort: () => response?.abort() };
}

export const call = (
  handler: Handler | undefined,
  request: Record<string, unknown>,
) => open(handler, request).answer;

export const lists = (): DeviceLists => ({
  refresh: vi.fn(() => Promise.resolve({ ok: true as const, devices: [] })),
  get: () => undefined,
  fetchedAt: () => undefined,
  failedAt: () => undefined,
  track: () => undefined,
  untrack: vi.fn(),
  load: () => Promise.resolve(undefined),
});
