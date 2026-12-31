/**
 * Shared Node-RED runtime setup for the characterisation suites.
 * Each test file gets its own runtime (Vitest isolates files).
 */
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest';

import type { Node, NodeMessage } from '../src/nodes/red-ports.js';
import {
  type FakeMqttClient,
  installFakes,
  lastClient,
  packageDir,
  resetFakes,
} from './harness.js';

const require = createRequire(import.meta.url);
installFakes();

/** A node in a flow loaded by the test helper. */
interface TestNode extends Omit<Node, 'on'> {
  /** Delivers a message to the node's input, as a wire would. */
  receive(message: NodeMessage): void;
  on(event: string, listener: (message: never) => void): void;
  once(event: string, listener: (message: never) => void): void;
  /** Runs the node's close handlers, as stopping the flow does. */
  close(removed: boolean): Promise<void>;
}

/** A supertest request against the admin API. */
interface AdminRequest extends PromiseLike<{
  readonly status: number;
  readonly body: unknown;
}> {
  set(header: string, value: string): AdminRequest;
  send(body: unknown): AdminRequest;
}

/** A Node-RED API object, before the harness wraps it. */
type NodeApi = Record<string, unknown>;

/**
 * The parts of node-red-node-test-helper (which ships no type declarations)
 * the suites use.
 */
interface NodeRedTestHelper {
  init(nodeRedPath: string): void;
  startServer(done: () => void): void;
  stopServer(done: () => void): void;
  load(
    nodes: unknown,
    flow: Record<string, unknown>[],
    credentials?: unknown,
  ): Promise<void>;
  unload(): Promise<void>;
  /** Deploys a new flow to the running runtime ("nodes": changed nodes only). */
  setFlows(
    flow: Record<string, unknown>[],
    type: 'full' | 'flows' | 'nodes',
    credentials?: unknown,
  ): Promise<void>;
  getNode(id: string): TestNode;
  /** The sinon spy on the runtime log; each call's arguments. */
  log(): { readonly args: readonly unknown[][] };
  request(): {
    get(url: string): AdminRequest;
    post(url: string): AdminRequest;
  };
  readonly _registryUtil: {
    createNodeApi: (...args: unknown[]) => NodeApi;
  };
}

export const helper = require('node-red-node-test-helper') as NodeRedTestHelper;
helper.init(require.resolve('node-red'));
/** The built add-in, loaded the way Node-RED loads it. */
export const alexaNode: unknown = require(packageDir + '/dist/alexa.js');

/**
 * The test helper gives nodes a pass-through RED.auth.needsPermission (it does
 * not run the editor API). Replace it with a stand-in that behaves like
 * adminAuth being enabled: requests need `Authorization: Bearer test-token`,
 * and every permission a route asks for is recorded.
 */
export const requestedPermissions: string[] = [];
export const ADMIN_TOKEN = 'Bearer test-token';
const createNodeApi = helper._registryUtil.createNodeApi;
helper._registryUtil.createNodeApi = (...args: unknown[]) => {
  const api = createNodeApi(...args);
  Object.defineProperty(api, 'auth', {
    value: {
      needsPermission(permission: string) {
        requestedPermissions.push(permission);
        return (
          request: { headers: Record<string, string | undefined> },
          response: { sendStatus(code: number): void },
          next: () => void,
        ) => {
          if (request.headers.authorization === ADMIN_TOKEN) next();
          else response.sendStatus(401);
        };
      },
    },
  });
  return api;
};

export function useNodeRed(): void {
  beforeAll(
    () =>
      new Promise<void>((resolve) => {
        helper.startServer(resolve);
      }),
  );
  afterAll(
    () =>
      new Promise<void>((resolve) => {
        helper.stopServer(resolve);
      }),
  );
  afterEach(async () => {
    await helper.unload();
    resetFakes();
    vi.restoreAllMocks();
  });
}

export const USER = 'user';
export const DEVICE = '42';

type FlowNode = Record<string, unknown>;

export const account = (extra: FlowNode = {}): FlowNode => ({
  id: 'conf',
  type: 'alexa-smart-home-v3-conf',
  username: USER,
  mqttserver: 'mq.example',
  webapiurl: 'web.example',
  ...extra,
});

export const commandNode = (extra: FlowNode = {}): FlowNode => ({
  id: 'cmd',
  type: 'alexa-smart-home-v3',
  conf: 'conf',
  device: DEVICE,
  acknowledge: true,
  name: 'Kitchen Light',
  topic: 'kitchen',
  wires: [['out']],
  ...extra,
});

export const stateNode = (extra: FlowNode = {}): FlowNode => ({
  id: 'state',
  type: 'alexa-smart-home-v3-state',
  conf: 'conf',
  device: DEVICE,
  name: 'Kitchen Light',
  ...extra,
});

export const responseNode = (extra: FlowNode = {}): FlowNode => ({
  id: 'resp',
  type: 'alexa-smart-home-v3-resp',
  ...extra,
});

export const out = (): FlowNode => ({ id: 'out', type: 'helper' });

export const credentials = {
  conf: { username: USER, password: 'pw' },
};

/** Load a flow and return the (connected) fake MQTT client. */
export async function loadFlow(
  flow: FlowNode[],
  opts: { connect?: boolean; creds?: unknown } = {},
): Promise<FakeMqttClient> {
  await helper.load(alexaNode, flow, opts.creds ?? credentials);
  const client = lastClient();
  if (opts.connect !== false) client.simulateConnect();
  return client;
}

/** Resolve with the next message received by the helper node `out`. */
export function nextOutput<T = Record<string, unknown>>(
  id = 'out',
): Promise<T> {
  return new Promise((resolve) => {
    helper.getNode(id).once('input', resolve);
  });
}

export const tick = (ms = 20): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function alexaDirective(
  name: string,
  payload: Record<string, unknown> = {},
  endpointId = DEVICE,
): Record<string, unknown> {
  return {
    directive: {
      header: {
        namespace: 'Alexa',
        name,
        payloadVersion: '3',
        messageId: 'msg-' + name,
      },
      endpoint: { endpointId, cookie: { room: 'kitchen' }, scope: {} },
      payload,
    },
  };
}

export function googleExecution(
  command: string,
  params: Record<string, unknown> = {},
  opts: { id?: string; devices?: string[] } = {},
): Record<string, unknown> {
  const id = opts.id ?? DEVICE;
  const devices = opts.devices ?? [id];
  return {
    requestId: 'req-1',
    id,
    execution: {
      devices: devices.map((device) => ({ id: device })),
      execution: [{ command: 'action.devices.commands.' + command, params }],
    },
  };
}

/**
 * The property names of a command node's output message, in order,
 * without the message ID Node-RED adds. They start with
 * `OUTPUT_HEAD`.
 */
export const outputKeys = (message: object): string[] =>
  Object.keys(message).filter((key) => key !== '_msgid');

/** The command node's output for one command message on device 42. */
export async function outputFor(
  message: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const client = await loadFlow([account(), commandNode(), out()]);
  const output = nextOutput();
  client.deliver(`command/${USER}/${DEVICE}`, message);
  return output;
}

export const OUTPUT_HEAD = [
  'topic',
  'name',
  '_messageId',
  '_endpointId',
  '_confId',
  'command',
];

/** Any install ID (a lower-case UUID), as state and response messages carry. */
export const anInstallId: unknown = expect.stringMatching(
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/,
);
