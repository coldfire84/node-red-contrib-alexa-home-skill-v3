/**
 * The command node (alexa-smart-home-v3): passes on the commands for one
 * device. The account's session routes them here and the protocol adapter
 * reads them; this shell only builds the output message, in the order
 * flows have always seen it, and acknowledges when the node is set to.
 */
import type { CommandReading } from '../core/model.js';

import { closeSafely } from './closing.js';
import { findAccount } from './config-node.js';
import type { Node, NodeAPI, NodeMessage } from './red-ports.js';

type NodeDefinition = Parameters<NodeAPI['nodes']['createNode']>[1];

const COMMAND_NODE_TYPE = 'alexa-smart-home-v3';

function setUp(red: NodeAPI, node: Node, definition: NodeDefinition): void {
  const account = findAccount(red, definition.conf);
  const { device } = definition;
  const shouldAcknowledge = Boolean(definition.acknowledge);
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- every falsy topic becomes "", as before
  const topic = definition.topic || '';

  function onCommand(reading: CommandReading): void {
    if (reading.kind === 'unsupported') {
      node.warn(reading.warning);
      return;
    }
    const { messageId, endpointId, fields } = reading.command;
    const message: NodeMessage = {
      topic,
      name: definition.name,
      _messageId: messageId,
      _endpointId: endpointId,
      _confId: definition.conf,
      ...fields,
      acknowledge: shouldAcknowledge,
    };
    node.send(message);
    if (shouldAcknowledge && messageId) {
      // The device as configured, sent as given.
      account?.session.acknowledge({
        messageId: messageId as string,
        endpointId: device as string,
        success: true,
        auto: true,
      });
    }
  }

  if (account) {
    account.session.register({
      id: node.id,
      device,
      status: (status) => {
        node.status(status);
      },
      command: onCommand,
      reportError: (error) => {
        node.error(error);
      },
    });
  } else {
    node.warn('Unable to register device node, account not configured!');
  }
  node.on('close', (_removed, done) => {
    closeSafely(node, done, () => {
      account?.session.deregister(node.id);
    });
  });
}

export function registerCommandNode(red: NodeAPI): void {
  red.nodes.registerType(
    COMMAND_NODE_TYPE,
    function commandNode(this: Node, definition) {
      red.nodes.createNode(this, definition);
      setUp(red, this, definition);
    },
  );
}
