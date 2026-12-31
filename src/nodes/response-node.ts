/**
 * The response node (alexa-smart-home-v3-resp): tells the service whether
 * a command node's command succeeded. Only a boolean true is success.
 */
import { handleInput } from './closing.js';
import { findAccount } from './config-node.js';
import type { Node, NodeAPI } from './red-ports.js';

/** A value from a message, for an error message. */
const describe = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

/** Why a late acknowledgement did not count, and what to do instead. */
const lateWarning = (lateBy: number): string =>
  `This response came ${String(Math.round(lateBy))} ms after the command, longer than the service waits, so Alexa or Google may already have reported the device as not responding. Answer sooner, or tick Auto Acknowledge on the command node.`;

type NodeDefinition = Parameters<NodeAPI['nodes']['createNode']>[1];

export function registerResponseNode(red: NodeAPI): void {
  function responseNode(this: Node, definition: NodeDefinition): void {
    red.nodes.createNode(this, definition);
    this.on('input', (message, _send, done) => {
      const {
        _messageId: messageId,
        _endpointId: endpointId,
        _confId: accountId,
      } = message;
      if (!messageId || !endpointId || !accountId) {
        done();
        return;
      }
      const account = findAccount(red, accountId);
      if (!account) {
        done(
          new Error(
            `No account node with ID ${describe(accountId)}: msg._confId must be the one a command node set.`,
          ),
        );
        return;
      }
      handleInput('input', done, () => {
        // The IDs the message carries, sent as given.
        const lateBy = account.session.acknowledge({
          messageId: messageId as string,
          endpointId: endpointId as string,
          success: message.acknowledge === true,
        });
        if (lateBy !== undefined) this.warn(lateWarning(lateBy));
      });
    });
  }

  red.nodes.registerType('alexa-smart-home-v3-resp', responseNode);
}
