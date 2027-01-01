/**
 * The state node (alexa-smart-home-v3-state): reports a device's state to
 * the service. The core does the work (src/core/state); this shell wires
 * it to the node and the account's session, which keeps the last state of
 * each device in memory, across deploys. The device is the one configured, or, with
 * "Device from message", the one each message names (web issue #142).
 */
import { randomUUID } from 'node:crypto';

import { deviceCapabilities, deviceRange } from '../core/state/capabilities.js';
import {
  messageDevice,
  type MessageDevice,
} from '../core/state/message-device.js';
import {
  createStateMemory,
  createWarnOnce,
  handleStateInput,
  type StateMemory,
} from '../core/state/state-input.js';

import { closeSafely, handleInput } from './closing.js';
import { findAccount, type AccountNode } from './config-node.js';
import type { DeviceLists } from './device-lists.js';
import type { Node, NodeAPI, NodeMessage } from './red-ports.js';
import { systemClock } from './system-clock.js';

type NodeDefinition = Parameters<NodeAPI['nodes']['createNode']>[1];

const STATE_NODE_TYPE = 'alexa-smart-home-v3-state';

/** The most refused device IDs warned about by one node; later ones go to debug. */
const MAX_WARNED_IDS = 100;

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

/** Whether the device's known value of a property came from the service. */
const isRestoredValue = (
  account: AccountNode | undefined,
  device: unknown,
  property: string,
): boolean =>
  account?.session.deviceState(String(device))?.[property]?.source ===
  'restored';

/** What the node keeps for one device it reports. */
interface DeviceInput {
  readonly name: unknown;
  readonly device: unknown;
  // This instance's own: a redeploy starts afresh, though the account's
  // known state is kept.
  readonly memory: StateMemory;
  readonly warnOnce: (property: string, message: string) => void;
}

function deviceInput(node: Node, device: unknown, name: unknown): DeviceInput {
  return {
    name,
    device,
    memory: createStateMemory(),
    warnOnce: createWarnOnce(
      (text) => {
        node.warn(text);
      },
      (text) => {
        node.debug(text);
      },
    ),
  };
}

type ShowStatus = (shown: Parameters<Node['status']>[0]) => void;

/** Handles one input message for one device. */
function reporter(
  node: Node,
  account: AccountNode | undefined,
  deviceList: () => unknown,
) {
  return (message: NodeMessage, input: DeviceInput): void => {
    const { name, device } = input;
    handleStateInput(message, {
      ...input,
      known: () => knownValues(account, device),
      isRestored: (property) => isRestoredValue(account, device, property),
      log: (text) => {
        node.debug(text);
      },
      warn: (text) => {
        node.warn(text);
      },
      // Read on each message: the list is fetched after the node starts.
      capabilities: () => deviceCapabilities(deviceList(), String(device)),
      range: () => deviceRange(deviceList(), String(device)),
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
  };
}

function setUp(
  red: NodeAPI,
  deviceLists: DeviceLists,
  node: Node,
  definition: NodeDefinition,
): void {
  const account = findAccount(red, definition.conf);
  const deviceList = (): unknown => deviceLists.get(String(definition.conf));
  const isFromMessage = definition.deviceFromMessage === true;
  const status: ShowStatus = (shown) => {
    node.status(shown);
  };
  const report = reporter(node, account, deviceList);
  const route = isFromMessage
    ? messageRouting({ node, deviceList, account, status })
    : undefined;
  const configured = isFromMessage
    ? undefined
    : deviceInput(node, definition.device, definition.name);

  node.on('input', (message, _send, done) => {
    handleInput('input', done, () => {
      const input = configured ?? route?.inputFor(message);
      if (input) report(message, input);
    });
  });

  if (account) {
    account.session.register({
      id: node.id,
      // With "Device from message", each device registers on first use.
      device: isFromMessage ? undefined : definition.device,
      status,
    });
  } else {
    node.warn('Unable to register state node, account not configured!');
  }
  node.on('close', (_removed, done) => {
    closeSafely(node, done, () => {
      route?.close();
      account?.session.deregister(node.id);
    });
  });
}

/** A warnOnce for the node's own messages, at most MAX_WARNED_IDS keys. */
function refusalWarnings(node: Node) {
  const warned = new Set<string>();
  const warnOnce = createWarnOnce(
    (text) => {
      node.warn(text);
    },
    (text) => {
      node.debug(text);
    },
  );
  return (key: string, text: string): void => {
    if (warned.size >= MAX_WARNED_IDS && !warned.has(key)) {
      node.debug(text);
      return;
    }
    warned.add(key);
    warnOnce(key, text);
  };
}

/** Why a message's device is refused, or undefined for a listed device. */
function refusal(
  found: MessageDevice,
): [key: string, text: string] | undefined {
  switch (found.kind) {
    case 'missing': {
      return [
        'missing',
        'State node: the message has no msg.endpointId or msg._endpointId, so no state is sent. Set msg.endpointId to the endpoint ID of a device on this account.',
      ];
    }
    case 'no-list': {
      return [
        'no-list',
        `State node: the account's device list has not loaded yet, so state for device ${found.id} is not sent. It is sent once the list has loaded.`,
      ];
    }
    case 'not-listed': {
      return [
        `device ${found.id}`,
        `State node: device ${found.id} is not on this account's device list, so its state is not sent. Check msg.endpointId, or add the device on the service website and press Refresh device list.`,
      ];
    }
    case 'device': {
      return undefined;
    }
  }
}

/**
 * "Device from message": a DeviceInput for each device on the account's
 * list that a message names, made on first use. Each one is registered
 * with the session under its own ID, so its known state is sent again
 * after a reconnect, as for a configured state node. A message naming no
 * device, or one not on the list, is not reported, with one warning.
 * Only listed devices are kept, so the map is no larger than the list: a
 * device that has left the list is not sent again after a reconnect, and
 * is dropped (its registration and known state) at the next message.
 */
function messageRouting({
  node,
  deviceList,
  account,
  status,
}: {
  readonly node: Node;
  readonly deviceList: () => unknown;
  readonly account: AccountNode | undefined;
  readonly status: ShowStatus;
}) {
  const inputs = new Map<string, DeviceInput>();
  const warn = refusalWarnings(node);
  const memberId = (endpointId: string): string => `${node.id}/${endpointId}`;
  /** False once the loaded list no longer has the device. */
  const isListed = (endpointId: string): boolean =>
    messageDevice({ endpointId }, deviceList()).kind !== 'not-listed';

  /** Drops the devices that have left the list. */
  function prune(): void {
    for (const endpointId of [...inputs.keys()]) {
      if (isListed(endpointId)) continue;
      inputs.delete(endpointId);
      account?.session.deregister(memberId(endpointId));
      account?.session.forgetState(endpointId);
    }
  }

  return {
    inputFor(message: NodeMessage): DeviceInput | undefined {
      prune();
      const found = messageDevice(message, deviceList());
      const refused = refusal(found);
      if (refused !== undefined || found.kind !== 'device') {
        if (refused) warn(...refused);
        return undefined;
      }
      const { endpointId, name } = found;
      let input = inputs.get(endpointId);
      if (input === undefined) {
        input = deviceInput(node, endpointId, name);
        inputs.set(endpointId, input);
        account?.session.register({
          id: memberId(endpointId),
          device: endpointId,
          status,
          isListed: () => isListed(endpointId),
        });
      }
      return input;
    },
    close(): void {
      for (const endpointId of inputs.keys()) {
        account?.session.deregister(memberId(endpointId));
      }
    },
  };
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
