// Upgrade test: a Node-RED user directory set up with 0.4.68 from npm keeps
// working after an in-place upgrade to the packed add-in.
//
//  1. Installs 0.4.68 and deploys the 0.4.68 fixture flow with the
//     account's credentials through the admin API, so Node-RED stores them
//     encrypted with its credential secret, as a real install has them.
//  2. Installs the tarball over it with npm, in the same user directory.
//  3. Starts Node-RED again and checks that all four node types load, the
//     flow is unchanged, the account connects to a local TLS broker with the
//     stored username and password, and a command flows through the command,
//     state and response nodes to the broker.
//
// The new version connects with TLS only, on port 8883: the broker listens
// there, on 127.0.0.1, with a certificate made for this run.
//
// Usage: node scripts/upgrade-test.mjs [--tarball=<path>] [--node-red=<version>]
// Needs the npm registry and port 8883 free on 127.0.0.1.
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:tls';
import os from 'node:os';
import path from 'node:path';

import { Aedes } from 'aedes';

import {
  FIXTURE_FLOW,
  MODULE_NAME,
  checkFlows,
  checkNodeSets,
  fail,
  freePort,
  installedVersion,
  npmDir,
  npmInstall,
  startNodeRed,
  tarballFrom,
  waitFor,
  writeSettings,
} from './lib/node-red.mjs';
import { localCertificate } from './lib/certificate.mjs';

const OLD_VERSION = '0.4.68';
const TLS_PORT = 8883;
const USERNAME = 'upgrade-user';
const PASSWORD = 'upgrade-password';
const ACCOUNT_ID = 'e5f6a7b8.conf';
const ENDPOINT_ID = '42';

/** A certificate for 127.0.0.1, made for this run; Node-RED trusts it. */
async function brokerCertificate(workDir) {
  const { key, cert } = await localCertificate();
  const caFile = path.join(workDir, 'broker-ca.pem');
  writeFileSync(caFile, cert);
  return { key, cert, caFile };
}

/** A broker on 127.0.0.1:8883 that accepts only the test account. */
async function startBroker(workDir) {
  const { key, cert, caFile } = await brokerCertificate(workDir);
  const connections = [];
  const messages = [];
  const broker = await Aedes.createBroker({
    authenticate: (client, username, password, done) => {
      const isAccount = username === USERNAME && String(password) === PASSWORD;
      if (isAccount) connections.push(client.id);
      done(null, isAccount);
    },
  });
  broker.on('publish', (packet, client) => {
    if (client)
      messages.push({
        topic: packet.topic,
        payload: packet.payload.toString(),
      });
  });
  const subscriptions = new Set();
  broker.on('subscribe', (subscribed, client) => {
    for (const { topic } of subscribed)
      subscriptions.add(`${client.id} ${topic}`);
  });
  const server = createServer({ key, cert }, broker.handle);
  server.listen(TLS_PORT, '127.0.0.1');
  await once(server, 'listening');
  return {
    caFile,
    connections,
    messages,
    subscriptions,
    publish: (topic, payload) =>
      new Promise((resolve, reject) => {
        broker.publish(
          { cmd: 'publish', topic, payload, qos: 0, retain: false, dup: false },
          (error) => {
            if (error) reject(error);
            else resolve();
          },
        );
      }),
    close: async () => {
      server.close();
      await new Promise((resolve) => {
        broker.close(resolve);
      });
    },
  };
}

/**
 * Deploys the fixture flow, the account's credentials with it, and Auto
 * Acknowledge on, so a command is answered and its state sent.
 */
async function deployFixture(base) {
  const flow = JSON.parse(readFileSync(FIXTURE_FLOW, 'utf8')).map((node) => {
    if (node.id === ACCOUNT_ID) {
      return {
        ...node,
        credentials: { username: USERNAME, password: PASSWORD },
      };
    }
    return node.type === 'alexa-smart-home-v3'
      ? { ...node, acknowledge: true }
      : node;
  });
  const response = await fetch(`${base}/flows`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'node-red-api-version': 'v1',
      'node-red-deployment-type': 'full',
    },
    body: JSON.stringify(flow),
  });
  if (!response.ok)
    fail(`deploying the flow returned ${String(response.status)}`);
}

/**
 * Starts Node-RED trusting the broker's certificate, checks that the nodes
 * loaded, runs `run` with the editor's address, and stops Node-RED.
 */
async function withNodeRed({ runtimeDir, userDir, broker, port }, run) {
  const nodeRed = await startNodeRed(runtimeDir, userDir, {
    NODE_EXTRA_CA_CERTS: broker.caFile,
  });
  try {
    const base = `http://127.0.0.1:${String(port)}`;
    await checkNodeSets(base, nodeRed.output());
    await run(base, nodeRed);
  } finally {
    await nodeRed.stop();
  }
}

async function runOldVersion(runtimeDir, userDir, broker, port) {
  await withNodeRed({ runtimeDir, userDir, broker, port }, async (base) => {
    await deployFixture(base);
    await waitFor(`${OLD_VERSION} to connect`, () =>
      broker.connections.find((id) => id.startsWith(`${USERNAME}-`)),
    );
  });
  const stored = JSON.parse(
    readFileSync(path.join(userDir, 'flows_cred.json'), 'utf8'),
  );
  if (typeof stored.$ !== 'string')
    fail('the credentials were not stored encrypted');
  console.log(
    `${OLD_VERSION}: deployed, connected, credentials stored encrypted`,
  );
}

/** Slack on top of the add-in's own longest delay. */
const WAIT_MARGIN_MS = 5000;

/**
 * The longest the installed add-in may take to send a state update after
 * connecting: it holds state while it confirms the service's availability,
 * then sends what it held after a random wait. Read from the add-in under
 * test, so the wait follows its own timing.
 */
function stateWaitMs(userDir) {
  const dist = path.join(userDir, 'node_modules', MODULE_NAME, 'dist');
  const require = createRequire(import.meta.url);
  const { CONFIRM_AFTER_CONNACK_MS } = require(
    path.join(dist, 'core', 'platform-availability.js'),
  );
  const { RECOVERY_JITTER_MS } = require(
    path.join(dist, 'core', 'state', 'snapshot-sender.js'),
  );
  return CONFIRM_AFTER_CONNACK_MS + RECOVERY_JITTER_MS + WAIT_MARGIN_MS;
}

/** Sends an Alexa TurnOn and waits for the answer and the state. */
async function checkCommandFlows(broker, clientId, stateTimeoutMs) {
  await waitFor('the command subscription', () =>
    broker.subscriptions.has(`${clientId} command/${USERNAME}/#`)
      ? true
      : undefined,
  );
  const messageId = 'upgrade-test-message';
  await broker.publish(
    `command/${USERNAME}/${ENDPOINT_ID}`,
    JSON.stringify({
      directive: {
        header: {
          namespace: 'Alexa.PowerController',
          name: 'TurnOn',
          messageId,
        },
        endpoint: { endpointId: ENDPOINT_ID },
        payload: {},
      },
    }),
  );
  const answer = await waitFor('the response', () =>
    broker.messages.find(
      (message) => message.topic === `response/${USERNAME}/${ENDPOINT_ID}`,
    ),
  );
  const response = JSON.parse(answer.payload);
  if (
    response.messageId !== messageId ||
    response.success !== true ||
    typeof response.installId !== 'string'
  ) {
    fail(`unexpected response: ${answer.payload}`);
  }
  // A state update made while the add-in still confirms the service's
  // availability is held, then sent after a random wait.
  const state = await waitFor(
    'the state',
    () =>
      broker.messages.find(
        (message) => message.topic === `state/${USERNAME}/${ENDPOINT_ID}`,
      ),
    stateTimeoutMs,
  );
  if (JSON.parse(state.payload).payload?.state?.power !== 'ON') {
    fail(`unexpected state: ${state.payload}`);
  }
}

async function runNewVersion(runtimeDir, userDir, broker, port) {
  await withNodeRed(
    { runtimeDir, userDir, broker, port },
    async (base, nodeRed) => {
      await checkFlows(base);
      const clientId = await waitFor('the upgraded add-in to connect', () =>
        broker.connections.find((id) => id.startsWith(`${USERNAME}-nrash-`)),
      );
      await checkCommandFlows(broker, clientId, stateWaitMs(userDir));
      if (nodeRed.output().includes(PASSWORD))
        fail('the log shows the password');
    },
  );
}

const args = process.argv.slice(2);
const nodeRedVersion =
  args
    .find((arg) => arg.startsWith('--node-red='))
    ?.slice('--node-red='.length) ?? '5';
const workDir = mkdtempSync(
  path.join(os.tmpdir(), 'alexa-smart-home-upgrade-'),
);
const runtimeDir = npmDir('node-red-runtime-');
const userDir = npmDir('node-red-user-');
const broker = await startBroker(workDir);
try {
  const tarball = tarballFrom(args, workDir);
  npmInstall(runtimeDir, `node-red@${nodeRedVersion}`);
  npmInstall(userDir, `${MODULE_NAME}@${OLD_VERSION}`);
  const port = await freePort();
  writeSettings(userDir, {
    uiPort: port,
    credentialSecret: 'upgrade-test-secret',
  });
  writeFileSync(path.join(userDir, 'flows.json'), '[]\n');
  await runOldVersion(runtimeDir, userDir, broker, port);
  npmInstall(userDir, tarball);
  const upgraded = installedVersion(userDir, MODULE_NAME);
  await runNewVersion(runtimeDir, userDir, broker, port);
  console.log(
    `Upgrade ${OLD_VERSION} to ${upgraded} on Node-RED ${installedVersion(runtimeDir, 'node-red')}, Node.js ${process.version}: ok`,
  );
} finally {
  await broker.close();
  for (const dir of [workDir, runtimeDir, userDir])
    rmSync(dir, { recursive: true, force: true });
}
