// A certificate for 127.0.0.1, made for one test run, for the test
// brokers that the add-in reaches over TLS (upgrade-test.mjs, mosquitto.mjs).
import { generate } from 'selfsigned';

/** A self-signed certificate for 127.0.0.1 and its key, as PEM. */
export async function localCertificate() {
  const pems = await generate([{ name: 'commonName', value: 'localhost' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    extensions: [
      { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] },
    ],
  });
  return { key: pems.private, cert: pems.cert };
}
