/**
 * Node-RED entry point. Node-RED `require`s the built file (dist/alexa.js)
 * and calls `module.exports` with its runtime API, so this module must
 * compile to `module.exports = function (RED) { … }`, never to
 * `exports.default`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { userAgent } from './core/client-identity.js';
import { registerAdminRoutes } from './nodes/admin-routes.js';
import { registerCommandNode } from './nodes/command-node.js';
import { registerConfigNode } from './nodes/config-node.js';
import { createDeviceLists } from './nodes/device-lists.js';
import type { NodeAPI } from './nodes/red-ports.js';
import { registerResponseNode } from './nodes/response-node.js';
import { registerStateNode } from './nodes/state-node.js';
import { mqttAdapter } from './protocol/adapter.js';
import { fetchDevices } from './protocol/devices-api.js';
import { createHttpClient } from './transport/http.js';
import { createMqttTransport } from './transport/mqtt-transport.js';

/** The add-in's version, from the package.json installed next to dist/. */
const { version } = JSON.parse(
  readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'),
) as { readonly version: string };

const registerNodes = (red: NodeAPI): void => {
  const http = createHttpClient();
  const agent = userAgent({
    addIn: version,
    nodeRed: red.version?.(),
    node: process.versions.node,
  });
  const deviceLists = createDeviceLists(red.log, (account, signal) =>
    fetchDevices(http, account, agent, signal),
  );
  registerConfigNode(red, {
    deviceLists,
    adapter: mqttAdapter,
    connectTransport: createMqttTransport(),
    version,
  });
  registerCommandNode(red);
  registerResponseNode(red);
  registerStateNode(red, deviceLists);
  registerAdminRoutes(red, deviceLists);
};

export = registerNodes;
