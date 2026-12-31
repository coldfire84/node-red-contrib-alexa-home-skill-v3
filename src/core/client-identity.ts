/**
 * How the add-in names itself to the service: a User-Agent on web requests
 * (the MQTT client ID is built in protocol/client-id.ts). Versions only: no host names, user names, paths
 * or operating system details. Pure.
 */

const PRODUCT = 'node-red-contrib-alexa-smart-home';

/** A version as it may appear in either: letters, digits, dots, hyphens. */
const VERSION = /^[\d.A-Z-]{1,32}$/i;

const versionToken = (value: unknown): string =>
  typeof value === 'string' && VERSION.test(value) ? value : 'unknown';

export interface ClientVersions {
  /** The add-in's version, from package.json at build time. */
  readonly addIn: unknown;
  /** Node-RED's version, as the runtime reports it. */
  readonly nodeRed: unknown;
  /** Node.js's version (process.versions.node); only the major is sent. */
  readonly node: unknown;
}

/**
 * The User-Agent for requests to the service, for example
 * "node-red-contrib-alexa-smart-home/0.5.0 node-red/5.0.12 node/24".
 */
export function userAgent({ addIn, nodeRed, node }: ClientVersions): string {
  const nodeMajor = typeof node === 'string' ? node.split('.')[0] : undefined;
  return [
    `${PRODUCT}/${versionToken(addIn)}`,
    `node-red/${versionToken(nodeRed)}`,
    `node/${versionToken(nodeMajor)}`,
  ].join(' ');
}

/** The add-in's version as the service may see it, else "unknown". */
export function addInVersion(addIn: unknown): string {
  return versionToken(addIn);
}
