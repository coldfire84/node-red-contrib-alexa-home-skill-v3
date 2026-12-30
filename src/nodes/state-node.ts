/**
 * The state node (alexa-smart-home-v3-state): reports a device's state to
 * the service. The core does the work (src/core/state); this shell wires
 * it to the node and the account's session, which keeps the last state of
 * each device in memory.
 */
import { randomUUID } from 'node:crypto';

import { deviceCapabilities } from '../core/state/capabilities.js';
import {
  createStateMemory,
  createWarnOnce,
  handleStateInput,
} from '../core/state/state-input.js';

import { closeSafely, handleInput } from './closing.js';
import { findAccount, type AccountNode } from './config-node.js';
import type { DeviceLists } from './device-lists.js';
import type { Node, NodeAPI } from './red-ports.js';
import { systemClock } from './system-clock.js';

type NodeDefinition = Parameters<NodeAPI['nodes']['createNode']>[1];

const STATE_NODE_TYPE = 'alexa-smart-home-v3-state';

/** The state of a queued update (`msg.payload.state`, checked by then). */
const stateOf = (payload: unknown): Readonly<Record<string, unknown>> =>
  (payload as { readonly state: Readonly<Record<string, unknown>> }).state;

/** The device's known property values, from the account's session. */
function knownValues(
  account: AccountNode | undefined,
  device: unknown,
): Readonly<Record<string, unknown>> {
  const known = account?.session.deviceState(String(device)) ?? {};
  return Object.fromEntries(
    Object.entries(known).map(([name, { value }]) => [name, value]),
  );
}

/** How the node warns about properties that have no effect. */
function propertyChecks(
  node: Node,
  deviceLists: DeviceLists,
  { conf, device }: NodeDefinition,
) {
  return {
    warnOnce: createWarnOnce(
      (text) => {
        node.warn(text);
      },
      (text) => {
        node.debug(text);
      },
    ),
    // Read on each message: the list is fetched after the node starts.
    capabilities: () =>
      deviceCapabilities(deviceLists.get(String(conf)), String(device)),
  };
}

function setUp(
  red: NodeAPI,
  deviceLists: DeviceLists,
  node: Node,
  definition: NodeDefinition,
): void {
  const account = findAccount(red, definition.conf);
  const { device, name } = definition;
  // This instance's own: a redeploy starts afresh, as the session does.
  const memory = createStateMemory();
  const checks = propertyChecks(node, deviceLists, definition);

  node.on('input', (message, _send, done) => {
    handleInput('input', done, () => {
      handleStateInput(message, {
        name,
        device,
        memory,
        known: () => knownValues(account, device),
        log: (text) => {
          node.debug(text);
        },
        warn: (text) => {
          node.warn(text);
        },
        ...checks,
        newId: randomUUID,
        queue: (update) => {
          const endpointId = String(update.endpointId);
          const state = stateOf(update.payload);
          // Sampled now, when the node receives it, not when it is sent.
          account?.session.recordState(endpointId, state, systemClock.now());
          account?.session.reportState(
            { messageId: update.messageId, endpointId, state },
            name,
          );
        },
      });
    });
  });

  if (account) {
    account.session.register({
      id: node.id,
      device,
      status: (status) => {
        node.status(status);
      },
    });
  } else {
    node.warn('Unable to register state node, account not configured!');
  }
  node.on('close', (_removed, done) => {
    closeSafely(node, done, () => {
      account?.session.deregister(node.id);
    });
  });
}

export function registerStateNode(
  red: NodeAPI,
  deviceLists: DeviceLists,
): void {
  red.nodes.registerType(
    STATE_NODE_TYPE,
    function stateNode(this: Node, definition) {
      red.nodes.createNode(this, definition);
      setUp(red, deviceLists, this, definition);
    },
  );
}
