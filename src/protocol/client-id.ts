/**
 * The MQTT client ID of a Node-RED install: `<username>-nrash-<installId>`.
 * It starts with the account's username, so a broker can check that a
 * client ID belongs to the account that logs in with it, and ends with the
 * install ID (a lower-case UUID), so it is one per install and the same for
 * every version of it. An account node with no username uses
 * `nrash-<installId>`. Pure: no I/O.
 */
import { isInstallId } from './topics.js';

/** Between the username and the install ID. */
const MARKER = '-nrash-';

/**
 * The MQTT client ID of one install of one account. Throws when the
 * install ID is not a lower-case UUID.
 *
 * @example nodeRedClientId('alice', '0f8e…') // 'alice-nrash-0f8e…'
 */
export function nodeRedClientId(
  username: string | undefined,
  installId: string,
): string {
  if (!isInstallId(installId)) {
    throw new TypeError(
      `Cannot build a client ID: the install ID must be a lower-case UUID; got ${JSON.stringify(installId)}.`,
    );
  }
  return username
    ? `${username}${MARKER}${installId}`
    : `${MARKER.slice(1)}${installId}`;
}
