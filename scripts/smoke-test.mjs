// Smoke test of the packed add-in: installs the tarball outside the
// checkout into a fresh Node-RED user directory, loads a flow saved by
// 0.4.68 and checks that:
//  - the packed version is the one in package.json, and mqtt is a
//    dependency, not bundled;
//  - Node-RED registers all four node types without errors;
//  - the editor HTML, the editor script and the icon are served;
//  - the saved flow starts with every node in place;
//  - the editor's account check reads a JSON body and never shows the
//    password.
//
// Usage: node scripts/smoke-test.mjs [--tarball=<path>] [node-red version…]
// The versions are npm versions or ranges of Node-RED (default: 5). Without
// --tarball the add-in is packed first. Needs the npm registry.
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  FIXTURE_FLOW,
  MODULE_NAME,
  NODE_TYPES,
  PACKAGE_DIR,
  checkFlows,
  checkNodeSets,
  fail,
  freePort,
  get,
  installedVersion,
  npmDir,
  npmInstall,
  startNodeRed,
  tarballFrom,
  writeSettings,
} from './lib/node-red.mjs';

const HTTP_BAD_GATEWAY = 502;

/** The installed package is this version, and mqtt is a dependency. */
function checkInstalled(userDir) {
  const installed = JSON.parse(
    readFileSync(
      path.join(userDir, 'node_modules', MODULE_NAME, 'package.json'),
      'utf8',
    ),
  );
  const source = JSON.parse(
    readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'),
  );
  if (installed.version !== source.version) {
    fail(
      `the package says ${installed.version}, package.json says ${source.version}`,
    );
  }
  if (installed.dependencies?.mqtt === undefined) {
    fail('mqtt is not a dependency');
  }
}

async function checkEditor(base) {
  const html = await (await get(base, '/nodes', 'text/html')).text();
  const missing = NODE_TYPES.filter(
    (type) => !html.includes(`data-template-name="${type}"`),
  );
  if (missing.length > 0)
    fail(`the editor HTML is not served for ${missing.join(', ')}`);
  const script = await (
    await get(base, `/resources/${MODULE_NAME}/alexa-editor.js`, '*/*')
  ).text();
  if (!script.includes('window.alexaSmartHomeV3 ='))
    fail('the editor script is not served');
  const icon = await get(base, `/icons/${MODULE_NAME}/alexa.png`, 'image/*');
  if (icon.headers.get('content-type') !== 'image/png')
    fail('the node icon is not served');
}

/**
 * Checks a new account's settings. Nothing listens on port 443 here, so
 * the answer says the service is unreachable, which proves Node-RED parsed
 * the JSON body. Neither the answer nor the log may show the password.
 */
async function checkAdminApi(base, output) {
  const response = await fetch(`${base}/alexa-smart-home-v3/check-account`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'smoke-account',
      username: 'smoke-new-user',
      password: 'smoke-password',
      webapi: '127.0.0.1',
    }),
  });
  const answer = await response.text();
  if (response.status !== HTTP_BAD_GATEWAY || !answer.includes('unreachable')) {
    fail(`POST check-account returned ${String(response.status)} ${answer}`);
  }
  if (answer.includes('smoke-password')) fail('the answer shows a password');
  if (output().includes('smoke-password')) fail('the log shows a password');
}

async function smokeTest(nodeRedVersion, tarball) {
  const runtimeDir = npmDir('node-red-runtime-');
  const userDir = npmDir('node-red-user-');
  try {
    npmInstall(runtimeDir, `node-red@${nodeRedVersion}`);
    npmInstall(userDir, tarball);
    checkInstalled(userDir);
    const port = await freePort();
    writeSettings(userDir, { uiPort: port, credentialSecret: false });
    copyFileSync(FIXTURE_FLOW, path.join(userDir, 'flows.json'));
    // Credentials as 0.4.68 stored them: a username but no password, so the
    // account does not connect or fetch the device list.
    writeFileSync(
      path.join(userDir, 'flows_cred.json'),
      JSON.stringify({ 'e5f6a7b8.conf': { username: 'smoke-user' } }),
    );
    const nodeRed = await startNodeRed(runtimeDir, userDir);
    try {
      const base = `http://127.0.0.1:${String(port)}`;
      await checkNodeSets(base, nodeRed.output());
      await checkEditor(base);
      await checkFlows(base);
      await checkAdminApi(base, nodeRed.output);
      console.log(
        `Node-RED ${installedVersion(runtimeDir, 'node-red')} on Node.js ${process.version}: ok`,
      );
    } finally {
      await nodeRed.stop();
    }
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true });
    rmSync(userDir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const versions = args.filter((arg) => !arg.startsWith('--'));
const workDir = mkdtempSync(path.join(os.tmpdir(), 'alexa-smart-home-pack-'));
try {
  const tarball = tarballFrom(args, workDir);
  for (const version of versions.length > 0 ? versions : ['5']) {
    await smokeTest(version, tarball);
  }
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
