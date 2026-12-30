// Helpers for the scripts that run the packed add-in in a real Node-RED:
// installing with npm, starting and stopping Node-RED, and asking its
// admin API. Each Node-RED gets its own user directory and port.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const PACKAGE_DIR = path.resolve(import.meta.dirname, '..', '..');
export const MODULE_NAME = 'node-red-contrib-alexa-smart-home';
export const NODE_TYPES = [
  'alexa-smart-home-v3-conf',
  'alexa-smart-home-v3',
  'alexa-smart-home-v3-resp',
  'alexa-smart-home-v3-state',
];
/** A flow as 0.4.68 saved it: an account, a command, a state and a response node. */
export const FIXTURE_FLOW = path.join(
  PACKAGE_DIR,
  'test',
  'fixtures',
  'flow-0.4.68.json',
);

const START_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 250;
const HTTP_OK = 200;

export function fail(message) {
  throw new Error(message);
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/** Runs npm in a directory, quietly unless it fails. */
function runNpm(args, cwd) {
  return execFileSync(npm, args, { cwd, encoding: 'utf8' });
}

const INSTALL = ['install', '--no-audit', '--no-fund', '--loglevel=error'];

/** A new directory with a private package.json, for npm to install into. */
export function npmDir(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  writeFileSync(path.join(dir, 'package.json'), '{"private":true}\n');
  return dir;
}

/** Installs packages (names, versions or tarball paths) into a directory. */
export function npmInstall(dir, ...specs) {
  runNpm([...INSTALL, ...specs], dir);
}

/** Packs the add-in as npm would publish it; returns the tarball path. */
function pack(destination) {
  runNpm(['pack', '--pack-destination', destination], PACKAGE_DIR);
  const tarball = readdirSync(destination).find((name) =>
    name.endsWith('.tgz'),
  );
  if (tarball === undefined) fail('npm pack wrote no tarball');
  return path.join(destination, tarball);
}

/** Reads a tarball path from --tarball=<path>, else packs one. */
export function tarballFrom(args, destination) {
  const given = args.find((arg) => arg.startsWith('--tarball='));
  return given === undefined
    ? pack(destination)
    : path.resolve(given.slice('--tarball='.length));
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        resolve(address.port);
      });
    });
  });
}

/** Writes settings.js for a Node-RED on 127.0.0.1 without editor login. */
export function writeSettings(userDir, settings) {
  writeFileSync(
    path.join(userDir, 'settings.js'),
    `module.exports = ${JSON.stringify({
      uiHost: '127.0.0.1',
      flowFile: 'flows.json',
      logging: { console: { level: 'info' } },
      ...settings,
    })};\n`,
  );
}

export function installedVersion(dir, name) {
  return JSON.parse(
    readFileSync(path.join(dir, 'node_modules', name, 'package.json'), 'utf8'),
  ).version;
}

/**
 * Starts Node-RED from runtimeDir on userDir and resolves once the flows
 * have started. `env` is added to this process's environment.
 */
export function startNodeRed(runtimeDir, userDir, env = {}) {
  const redJs = path.join(runtimeDir, 'node_modules', 'node-red', 'red.js');
  const child = spawn(
    process.execPath,
    [redJs, '--userDir', userDir, '--settings', 'settings.js'],
    {
      cwd: userDir,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  const collect = (chunk) => {
    output += chunk.toString();
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const handle = {
    output: () => output,
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        child.once('exit', () => {
          resolve();
        });
        child.kill();
      }),
  };
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (output.includes('Started flows')) {
        clearInterval(timer);
        resolve(handle);
      } else if (
        child.exitCode !== null ||
        Date.now() - started > START_TIMEOUT_MS
      ) {
        clearInterval(timer);
        child.kill();
        reject(new Error(`Node-RED did not start the flows:\n${output}`));
      }
    }, POLL_INTERVAL_MS);
  });
}

/** GETs an admin API path; fails unless it answers 200. */
export async function get(base, url, accept) {
  const response = await fetch(base + url, {
    headers: { accept, 'node-red-api-version': 'v1' },
  });
  if (response.status !== HTTP_OK) {
    fail(`GET ${url} returned ${String(response.status)}`);
  }
  return response;
}

/** All four node types are registered, enabled and without errors. */
export async function checkNodeSets(base, output) {
  if (output.includes('Waiting for missing types')) {
    fail(`Node-RED is missing node types:\n${output}`);
  }
  const sets = await (await get(base, '/nodes', 'application/json')).json();
  const ours = sets.filter((set) => set.module === MODULE_NAME);
  const types = new Set(ours.flatMap((set) => set.types));
  const missing = NODE_TYPES.filter((type) => !types.has(type));
  if (missing.length > 0) fail(`not registered: ${missing.join(', ')}`);
  const broken = ours.filter((set) => !set.enabled || set.err !== undefined);
  if (broken.length > 0) {
    fail(`the node set did not load: ${JSON.stringify(broken)}`);
  }
}

/** Every node of the fixture flow is running, with its type. */
export async function checkFlows(base) {
  const fixture = JSON.parse(readFileSync(FIXTURE_FLOW, 'utf8'));
  const flows = await (await get(base, '/flows', 'application/json')).json();
  const running = new Set(flows.map((node) => `${node.id} ${node.type}`));
  const lost = fixture.filter(
    (node) => !running.has(`${node.id} ${node.type}`),
  );
  if (lost.length > 0) {
    fail(`the saved flow lost ${lost.map((node) => node.id).join(', ')}`);
  }
}

/** Polls until check() returns a value other than undefined. */
export async function waitFor(what, check, timeoutMs = 30_000) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}
