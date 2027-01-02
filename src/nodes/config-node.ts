/**
 * The account node (alexa-smart-home-v3-conf): reads its settings and
 * credentials, and gives the command, response and state nodes that use
 * it one AccountSession (`node.session`). The account's known device
 * state is kept outside the node (state-stores.ts), so a deploy keeps it.
 */
import { randomUUID } from 'node:crypto';

import { addInVersion } from '../core/client-identity.js';
import type {
  ConnectTransport,
  Logger,
  ProtocolAdapter,
} from '../core/ports.js';
import {
  SHUTDOWN_WAIT_MS,
  createAccountSession,
  type AccountSession,
} from '../core/session.js';

import {
  createChangeSignal,
  type ChangeSignal,
} from '../core/session/change-signal.js';
import { closeSafely } from './closing.js';
import type { DeviceLists } from './device-lists.js';
import { createInstallIds } from './install-id.js';
import type { Node, NodeAPI } from './red-ports.js';
import { createStateStores, type StateStores } from './state-stores.js';
import { systemClock } from './system-clock.js';

const CONFIG_NODE_TYPE = 'alexa-smart-home-v3-conf';

/**
 * Where an account's change signal goes, over Node-RED's comms, with the
 * account node's ID after a slash: data {what: 'status' | 'list'} and
 * nothing else, so an editor learns no figures from it.
 */
export const CHANGED_TOPIC = 'alexa-smart-home/changed';

/**
 * This run of the Node-RED process: made once when the add-in loads and
 * never stored, so each start reports a new one in availability. A copy of the
 * user directory has the same install IDs but never the same run ID.
 */
const RUN_ID = randomUUID();

/**
 * The longest an account node waits for its client to disconnect on close:
 * the session's own bound, kept here as a backstop.
 */
export const CLOSE_WAIT_MS = SHUTDOWN_WAIT_MS;

/** What the account node adds to a Node-RED node. */
export interface AccountNode extends Node {
  username: string | undefined;
  password: string | undefined;
  mqttserver: unknown;
  webapiurl: unknown;
  /** The account's connection, for the command, response and state nodes. */
  session: AccountSession;
}

/** The account node with this ID, if there is one. */
export function findAccount(
  red: NodeAPI,
  id: unknown,
): AccountNode | undefined {
  const node = red.nodes.getNode(String(id));
  return node?.type === CONFIG_NODE_TYPE ? (node as AccountNode) : undefined;
}

export interface ConfigNodeServices {
  readonly deviceLists: DeviceLists;
  readonly adapter: ProtocolAdapter;
  readonly connectTransport: ConnectTransport;
  readonly version: string;
  /** Where install IDs are kept; Node-RED's user directory by default. */
  readonly userDir?: string;
}

/** `value || fallback`: an empty string counts as unset, as it always has. */
const orElse = (value: unknown, fallback: unknown): unknown =>
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- every falsy value falls back, as before
  value || fallback;

type NodeDefinition = Parameters<NodeAPI['nodes']['createNode']>[1];

/** Copies the saved settings onto the node, as the add-in always has. */
function readSettings(node: AccountNode, definition: NodeDefinition): void {
  // The username moved to the credential store; older flows keep it in the node.
  node.username = orElse(node.credentials.username, definition.username) as
    string | undefined;
  node.password = node.credentials.password;
  node.mqttserver = definition.mqttserver;
  node.webapiurl = definition.webapiurl;
  // contextName and statefilter, saved by earlier versions, are ignored.
}

/** The node's own log, looked up on each call. */
function nodeLogger(node: Node): Logger {
  return {
    debug: (message) => {
      node.debug(message);
    },
    info: (message) => {
      node.log(message);
    },
    warn: (message) => {
      node.warn(message);
    },
    error: (error) => {
      node.error(error);
    },
  };
}

/**
 * Closes the account's session and calls done once its client has
 * disconnected, so a new account node with the same install ID (a full
 * deploy) connects after this one has gone and its cleared availability message
 * comes first. At CLOSE_WAIT_MS a client still ending is closed at once
 * (the broker then publishes the Last Will), so no old client outlives the
 * node. done is called exactly once.
 */
export function closeWhenDisconnected(
  node: Pick<Node, 'error'>,
  session: Pick<AccountSession, 'close' | 'terminate'>,
  done: () => void,
): void {
  let isDone = false;
  const finish = (): void => {
    if (isDone) return;
    isDone = true;
    clearTimeout(timer);
    done();
  };
  const timer = setTimeout(() => {
    closeSafely(node, finish, () => {
      session.terminate();
    });
  }, CLOSE_WAIT_MS);
  // If closing throws, closeSafely logs it; the session still ends its
  // client, and the deadline above finishes if it never says so.
  closeSafely(
    node,
    () => undefined,
    () => {
      session.close(finish);
    },
  );
}

/** The account details its device list is fetched with. */
const deviceListAccount = (node: AccountNode) => ({
  id: node.id,
  webApiHost: node.webapiurl,
  username: node.username,
  password: node.password,
});

/** What a session takes of its lease: the known state and the stats. */
const leased = ({ states, stats }: ReturnType<StateStores['lease']>) => ({
  states,
  stats,
});

/** The account a known state store holds (state-stores.ts). */
const storeAccount = (node: AccountNode) => ({
  mqttHost: node.mqttserver,
  webApiHost: node.webapiurl,
  username: node.username,
});

/**
 * Keeps the account's list current. Each list brings the known state in
 * line with the account, and gives back the service's stored state after
 * a start. Lists arrive from a fetch, so after the node's session is made.
 */
const trackList = (
  deviceLists: DeviceLists,
  node: AccountNode,
  log: Logger,
  signal: ChangeSignal,
) =>
  deviceLists.track(
    deviceListAccount(node),
    log,
    (devices) => {
      node.session.applyDeviceList(devices);
    },
    () => {
      signal.changed('status');
    },
  );

export function registerConfigNode(
  red: NodeAPI,
  services: ConfigNodeServices,
): void {
  const installIds = createInstallIds(
    services.userDir ?? red.settings?.userDir,
    (message) => {
      red.log.warn(message);
    },
  );
  // Made once, when the add-in loads: it outlives every deploy.
  const stateStores = createStateStores();
  function accountNode(this: Node, definition: NodeDefinition): void {
    red.nodes.createNode(this, definition);
    // Node-RED creates the node; this constructor adds the account's fields.
    const node = this as AccountNode;
    readSettings(node, definition);
    const log = nodeLogger(node);
    const lease = stateStores.lease(node.id, storeAccount(node));
    const signal = createChangeSignal(systemClock, (what) => {
      red.comms?.publish(`${CHANGED_TOPIC}/${node.id}`, { what }, false);
    });
    const directory = trackList(services.deviceLists, node, log, signal);
    const session = createAccountSession({
      account: {
        username: node.username,
        password: node.password,
        host: node.mqttserver,
        installId: installIds.forAccountNode(node.id),
        addInVersion: addInVersion(services.version),
        runId: RUN_ID,
      },
      adapter: services.adapter,
      connectTransport: services.connectTransport,
      log,
      clock: systemClock,
      version: services.version,
      newId: randomUUID,
      random: Math.random,
      ...(directory === undefined ? {} : { devices: directory }),
      ...leased(lease),
      changed: signal.changed,
    });
    node.session = session;
    node.on('close', (removed, done) => {
      if (directory !== undefined) {
        services.deviceLists.untrack(node.id, directory, removed);
      }
      // Whatever this session still does once closing cannot change the
      // state the next one uses.
      lease.release();
      if (removed) stateStores.remove(node.id);
      // Open sidebars read the account again: it went, or was redeployed.
      signal.close();
      closeWhenDisconnected(node, session, done);
    });
  }

  red.nodes.registerType(CONFIG_NODE_TYPE, accountNode, {
    credentials: {
      username: { type: 'text' },
      password: { type: 'password' },
    },
  });
}
