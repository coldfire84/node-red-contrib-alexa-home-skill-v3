// Starts or stops the Mosquitto container for the integration tests, with
// docker or podman (whichever is found). It listens with TLS only, on
// 127.0.0.1:18883, with a certificate for 127.0.0.1 made at each start; the
// tests trust it through MOSQUITTO_CA, as the add-in trusts the service's.
//
// Usage: node scripts/mosquitto.mjs start|stop
// Then, with the values start prints:
//   MOSQUITTO_URL=mqtts://127.0.0.1:18883 MOSQUITTO_CA=<file> npm run test:integration
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { localCertificate } from './lib/certificate.mjs';

/** eclipse-mosquitto 2.0.23, pinned by digest. */
const IMAGE =
  'docker.io/library/eclipse-mosquitto@sha256:6a332cc7a8dbe011cbc076180cbb76b37c6f0f55809682ea08e7980ef0112ad9';
const NAME = 'alexa-smart-home-mosquitto';
const PORT = '18883';
/** Where the test certificate and key are written, for the container and the tests. */
const TLS_DIR = path.join(os.tmpdir(), 'alexa-smart-home-mosquitto-tls');
const CA_FILE = path.join(TLS_DIR, 'ca.pem');
/** The users the tests sign in as (test/integration/mosquitto.test.ts). */
const USERS = [
  ['service', 'service-password'],
  ['addin-user', 'addin-password'],
  ['other-user', 'other-password'],
];

const config = path.resolve(
  import.meta.dirname,
  '..',
  'test',
  'integration',
  'mosquitto',
);

function engine() {
  for (const candidate of ['docker', 'podman']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Not installed: try the next one.
    }
  }
  throw new Error('Neither docker nor podman was found.');
}

const run = (args) => execFileSync(engine(), args, { encoding: 'utf8' }).trim();

function stop() {
  try {
    run(['rm', '--force', NAME]);
  } catch {
    // Not running.
  }
}

/** A certificate for 127.0.0.1, made for this run, and its key. */
async function writeCertificate() {
  const pems = await localCertificate();
  rmSync(TLS_DIR, { recursive: true, force: true });
  mkdirSync(TLS_DIR, { recursive: true });
  writeFileSync(CA_FILE, pems.cert);
  writeFileSync(path.join(TLS_DIR, 'server.pem'), pems.cert);
  // Readable by the container's mosquitto user; a throwaway test key.
  writeFileSync(path.join(TLS_DIR, 'server.key'), pems.key);
  chmodSync(path.join(TLS_DIR, 'server.key'), 0o644);
}

async function start() {
  stop();
  await writeCertificate();
  run([
    'run',
    '--detach',
    '--name',
    NAME,
    '--publish',
    `127.0.0.1:${PORT}:8883`,
    '--volume',
    `${config}:/mosquitto/config:ro,Z`,
    '--volume',
    `${TLS_DIR}:/mosquitto/tls:ro,Z`,
    '--tmpfs',
    '/mosquitto/data',
    '--entrypoint',
    'sh',
    IMAGE,
    '-c',
    [
      ...USERS.map(
        ([user, password], index) =>
          `mosquitto_passwd ${index === 0 ? '-c ' : ''}-b /mosquitto/data/passwd ${user} ${password}`,
      ),
      // Mosquitto wants its password and ACL files private to it.
      'cp /mosquitto/config/acl /mosquitto/data/acl',
      'chown mosquitto:mosquitto /mosquitto/data/passwd /mosquitto/data/acl',
      'chmod 0700 /mosquitto/data/passwd /mosquitto/data/acl',
      'exec mosquitto -c /mosquitto/config/mosquitto.conf',
    ].join(' && '),
  ]);
  console.log(
    `Mosquitto is listening with TLS on 127.0.0.1:${PORT} (container ${NAME}).`,
  );
  console.log(
    `MOSQUITTO_URL=mqtts://127.0.0.1:${PORT} MOSQUITTO_CA=${CA_FILE}`,
  );
}

const [command] = process.argv.slice(2);
if (command === 'start') await start();
else if (command === 'stop') stop();
else {
  console.error('Usage: node scripts/mosquitto.mjs start|stop');
  process.exitCode = 2;
}
