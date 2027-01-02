// Upgrade test: a Node-RED user directory set up with an earlier version
// (0.4.68 from npm unless --from names another version or a tarball) keeps
// working after an in-place upgrade to the packed add-in.
//
//  1. Installs the earlier version and deploys the 0.4.68 fixture flow with the
//     account's credentials through the admin API, so Node-RED stores them
//     encrypted with its credential secret, as a real install has them.
//  2. Installs the tarball over it with npm, in the same user directory.
//  3. Starts Node-RED again and checks that all four node types load, the
//     flow and credentials files are unchanged, the Devices sidebar's script,
//     text, status and overview are served (with no kept state and no
//     counts: they live in memory only), the account connects to a local TLS broker with the stored
//     username and password, a command flows through the command, state and
//     response nodes to the broker, and a Google command the add-in cannot
//     read is answered as not supported, with the reason.
//
// The new version connects with TLS only, on port 8883: the broker listens
// there, on 127.0.0.1, with a certificate made for this run.
//
// Usage: node scripts/upgrade-test.mjs [--tarball=<path>] [--node-red=<version>]
//        [--from=<version or tarball path>]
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

const DEFAULT_FROM = '0.4.68';
const TLS_PORT = 8883;
const USERNAME = 'upgrade-user';
const PASSWORD = 'upgrade-password';
const ACCOUNT_ID = 'e5f6a7b8.conf';
const ENDPOINT_ID = '42';
const HTTP_OK = 200;
/** What GET overview/<id> answers, in order, and nothing else. */
const OVERVIEW_KEYS = [
  'now',
  'connection',
  'listFetchedAt',
  'listFailedAt',
  'listCurrent',
  'sending',
  'deviceCount',
  'waiting',
  'lastReportAt',
  'stats',
  'devices',
  'kept',
  'missing',
];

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

async function runOldVersion({ runtimeDir, userDir, broker, port, from }) {
  await withNodeRed({ runtimeDir, userDir, broker, port }, async (base) => {
    await deployFixture(base);
    await waitFor(`${from} to connect`, () =>
      broker.connections.find((id) => id.startsWith(`${USERNAME}-`)),
    );
  });
  const stored = JSON.parse(
    readFileSync(path.join(userDir, 'flows_cred.json'), 'utf8'),
  );
  if (typeof stored.$ !== 'string')
    fail('the credentials were not stored encrypted');
  console.log(`${from}: deployed, connected, credentials stored encrypted`);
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

/** The flow and credentials files, as Node-RED saved them. */
const savedFiles = (userDir) =>
  ['flows.json', 'flows_cred.json'].map((name) =>
    readFileSync(path.join(userDir, name), 'utf8'),
  );

/** GETs an admin path; fails unless it answers 200. */
async function getOk(base, url) {
  const response = await fetch(base + url);
  if (response.status !== HTTP_OK)
    fail(`GET ${url} returned ${String(response.status)}`);
  return response;
}

/**
 * The Devices sidebar's script and text are served, and the status and
 * the overview answer with their fields only, no kept state and no counts.
 */
async function checkSidebar(base) {
  await getOk(base, `/resources/${MODULE_NAME}/devices-sidebar.js`);
  const text = await getOk(base, `/locales/${MODULE_NAME}/alexa?lng=en-US`);
  if (!JSON.stringify(await text.json()).includes('Send now'))
    fail('the sidebar text is not served');
  const overview = await (
    await getOk(base, `/alexa-smart-home-v3/overview/${ACCOUNT_ID}`)
  ).json();
  if (Object.keys(overview).join() !== OVERVIEW_KEYS.join())
    fail(`unexpected overview: ${JSON.stringify(overview)}`);
  if (overview.kept.length > 0)
    fail(`state was kept across the restart: ${JSON.stringify(overview)}`);
  const status = await (
    await getOk(base, `/alexa-smart-home-v3/status/${ACCOUNT_ID}`)
  ).json();
  if (status.stats.commands !== 0 || 'devices' in status)
    fail(`unexpected status after the restart: ${JSON.stringify(status)}`);
}

/** A Google command the add-in cannot read is answered as not supported. */
async function checkUnsupportedCommand(broker) {
  const requestId = 'upgrade-test-unsupported';
  await broker.publish(
    `command/${USERNAME}/${ENDPOINT_ID}`,
    JSON.stringify({
      requestId,
      id: ENDPOINT_ID,
      execution: {
        devices: [{ id: ENDPOINT_ID }],
        execution: [{ command: 'action.devices.commands.Dock', params: {} }],
      },
    }),
  );
  const answer = await waitFor('the answer to the unsupported command', () =>
    broker.messages.find(
      (message) =>
        message.topic === `response/${USERNAME}/${ENDPOINT_ID}` &&
        JSON.parse(message.payload).success === false,
    ),
  );
  if (JSON.parse(answer.payload).reason !== 'unsupported')
    fail(`unexpected answer: ${answer.payload}`);
}

async function runNewVersion({ runtimeDir, userDir, broker, port }) {
  const before = savedFiles(userDir);
  await withNodeRed(
    { runtimeDir, userDir, broker, port },
    async (base, nodeRed) => {
      await checkFlows(base);
      await checkSidebar(base);
      const clientId = await waitFor('the upgraded add-in to connect', () =>
        broker.connections.find((id) => id.startsWith(`${USERNAME}-nrash-`)),
      );
      await checkCommandFlows(broker, clientId, stateWaitMs(userDir));
      await checkUnsupportedCommand(broker);
      if (nodeRed.output().includes(PASSWORD))
        fail('the log shows the password');
    },
  );
  if (savedFiles(userDir).join() !== before.join())
    fail('the upgrade changed the flow or credentials file');
}

const args = process.argv.slice(2);
const nodeRedVersion =
  args
    .find((arg) => arg.startsWith('--node-red='))
    ?.slice('--node-red='.length) ?? '5';
const fromArg =
  args.find((arg) => arg.startsWith('--from='))?.slice('--from='.length) ??
  DEFAULT_FROM;
/** A tarball path as an absolute path, a version as the npm spec. */
const fromSpec = fromArg.endsWith('.tgz')
  ? path.resolve(fromArg)
  : `${MODULE_NAME}@${fromArg}`;
const workDir = mkdtempSync(
  path.join(os.tmpdir(), 'alexa-smart-home-upgrade-'),
);
const runtimeDir = npmDir('node-red-runtime-');
const userDir = npmDir('node-red-user-');
const broker = await startBroker(workDir);
try {
  const tarball = tarballFrom(args, workDir);
  npmInstall(runtimeDir, `node-red@${nodeRedVersion}`);
  npmInstall(userDir, fromSpec);
  const from = installedVersion(userDir, MODULE_NAME);
  const port = await freePort();
  writeSettings(userDir, {
    uiPort: port,
    credentialSecret: 'upgrade-test-secret',
  });
  writeFileSync(path.join(userDir, 'flows.json'), '[]\n');
  await runOldVersion({ runtimeDir, userDir, broker, port, from });
  npmInstall(userDir, tarball);
  const upgraded = installedVersion(userDir, MODULE_NAME);
  await runNewVersion({ runtimeDir, userDir, broker, port });
  console.log(
    `Upgrade ${from} to ${upgraded} on Node-RED ${installedVersion(runtimeDir, 'node-red')}, Node.js ${process.version}: ok`,
  );
} finally {
  await broker.close();
  for (const dir of [workDir, runtimeDir, userDir])
    rmSync(dir, { recursive: true, force: true });
}
