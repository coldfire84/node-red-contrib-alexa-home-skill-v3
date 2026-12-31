/**
 * The install ID of each account node: a random UUID made the first time
 * the account node runs, kept in a small file in the Node-RED user
 * directory so it stays the same across restarts and upgrades of the
 * add-in. The service keys its record of the install on it (with the
 * account), and the MQTT client ID ends with it.
 *
 * One ID per account node, because the account node is the unit of
 * connection: each one opens its own MQTT connection and keeps its own
 * availability message. Two account nodes in one Node-RED (two accounts, or the
 * same account twice) are two clients to the service.
 *
 * A copy of the user directory (a backup restored on a second machine, a
 * cloned container volume) carries the same IDs. Both copies then use the
 * same MQTT client ID, the broker keeps only one of the connections at a
 * time, and the two take it from each other in turn. Deleting the file in
 * the copy and restarting it gives the copy its own IDs.
 *
 * One writer: the file is read, changed and replaced without a lock, which
 * is safe for one Node-RED process (account nodes are created one after
 * another, and each change is a synchronous read and replace). Two Node-RED
 * processes sharing one user directory are not supported: both could add
 * an ID at once and one of the two would be lost (it is made again, as a new
 * install, on the next restart).
 *
 * The file is only ever replaced whole (a new file with a random name,
 * created exclusively and readable by the owner only, then renamed over the
 * old one). A file that cannot be read, or that holds anything other than
 * install IDs, is left as it is: the IDs it does hold are still used, new
 * ones last for this run only, and a warning says how to fix it. Without a
 * user directory, or when the file cannot be written, the ID is made for
 * this run only and the install appears as a new one after each restart;
 * that is logged once.
 */
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

/** A lower-case UUID, as randomUUID() makes it (the contracts' install ID). */
/** Owner read and write only, for the file. */
const OWNER_ONLY = 0o600;

const INSTALL_ID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const isInstallId = (value: unknown): value is string =>
  typeof value === 'string' && INSTALL_ID.test(value);

/** The file in the Node-RED user directory. */
export const INSTALL_ID_FILE = '.alexa-smart-home-installs.json';

export interface InstallIds {
  /** The account node's install ID, made and saved the first time. */
  forAccountNode(nodeId: string): string;
}

/** What the file holds: its IDs, and why it must not be replaced, if so. */
interface Saved {
  readonly installs: ReadonlyMap<string, string>;
  readonly keep?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Drops IDs given to more than one account node (they would make the nodes
 * one client); true if there were any.
 */
function dropShared(installs: Map<string, string>): boolean {
  const owners = new Map<string, number>();
  for (const id of installs.values()) owners.set(id, (owners.get(id) ?? 0) + 1);
  let isShared = false;
  for (const [nodeId, id] of installs) {
    if ((owners.get(id) ?? 0) > 1) {
      installs.delete(nodeId);
      isShared = true;
    }
  }
  return isShared;
}

/** The valid entries of the file's text; `keep` when anything else is in it. */
function parseInstalls(text: string): Saved {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { installs: new Map(), keep: 'it is not valid JSON' };
  }
  const entries = isRecord(parsed) ? parsed.installs : undefined;
  if (!isRecord(entries)) {
    return { installs: new Map(), keep: 'it holds no install IDs' };
  }
  const installs = new Map<string, string>();
  // Own properties only: JSON.parse makes "__proto__" an own key too.
  for (const [nodeId, id] of Object.entries(entries)) {
    if (isInstallId(id)) installs.set(nodeId, id);
  }
  // Both checks always run: a file with an invalid entry can share IDs too.
  const hasInvalid = installs.size < Object.keys(entries).length;
  const hasShared = dropShared(installs);
  return hasInvalid || hasShared
    ? {
        installs,
        keep: 'some of its entries are not valid or not unique install IDs',
      }
    : { installs };
}

/** Reads the file: missing is empty; unreadable is kept. */
function readInstalls(file: string): Saved {
  try {
    if (!lstatSync(file).isFile()) {
      return { installs: new Map(), keep: 'it is not a regular file' };
    }
    return parseInstalls(readFileSync(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { installs: new Map() }; // not there yet
    }
    return {
      installs: new Map(),
      keep: `it could not be read: ${(error as Error).message}`,
    };
  }
}

/**
 * Replaces the file with `installs`: a new file with a random name in the
 * same directory, created exclusively (never through a link someone left
 * there) and readable by the owner only, written and closed through its
 * descriptor, then renamed over the old one. Removes the new file if anything
 * after its creation fails (a partial write included).
 */
function writeInstalls(
  userDir: string,
  file: string,
  installs: ReadonlyMap<string, string>,
): void {
  // The mode applies only to directories this creates.
  mkdirSync(userDir, { recursive: true, mode: 0o700 });
  const temporary = path.join(
    userDir,
    `${INSTALL_ID_FILE}.${randomUUID()}.tmp`,
  );
  const text = `${JSON.stringify({ installs: Object.fromEntries(installs) }, undefined, 2)}\n`;
  // Ours from the moment openSync returns; never removed if it failed (the
  // name could then be someone else's).
  const descriptor = openSync(temporary, 'wx', OWNER_ONLY);
  let isOpen = true;
  try {
    writeFileSync(descriptor, text); // writes it all, through the descriptor
    isOpen = false;
    closeSync(descriptor);
    renameSync(temporary, file);
  } catch (error) {
    if (isOpen) closeSync(descriptor);
    rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Install IDs kept in `userDir`. `warn` is called once if they cannot be
 * kept, or if the file is damaged.
 */
export function createInstallIds(
  userDir: string | undefined,
  warn: (message: string) => void,
): InstallIds {
  const made = new Map<string, string>();
  let isWarned = false;
  const warnOnce = (message: string): void => {
    if (isWarned) return;
    isWarned = true;
    warn(message);
  };
  const cannotKeep = (why: string): void => {
    warnOnce(
      `The add-in could not keep its install ID (${why}), so each restart of Node-RED appears to the service as a new client.`,
    );
  };
  return {
    forAccountNode(nodeId) {
      const known = made.get(nodeId);
      if (known !== undefined) return known;
      if (userDir === undefined || userDir === '') {
        cannotKeep('no Node-RED user directory');
        const id = randomUUID();
        made.set(nodeId, id);
        return id;
      }
      const file = path.join(userDir, INSTALL_ID_FILE);
      const { installs, keep } = readInstalls(file);
      // A damaged file is reported even when this node's own ID is in it.
      if (keep !== undefined) {
        warnOnce(
          `The add-in left ${file} as it is because ${keep}. The install IDs in it are still used; any other is kept for this run only, so that install appears to the service as a new client after each restart; fix or delete it and restart Node-RED.`,
        );
      }
      const saved = installs.get(nodeId);
      if (saved !== undefined) {
        made.set(nodeId, saved);
        return saved;
      }
      const id = randomUUID();
      made.set(nodeId, id);
      if (keep !== undefined) return id;
      try {
        writeInstalls(userDir, file, new Map([...installs, [nodeId, id]]));
      } catch (error) {
        cannotKeep((error as Error).message);
      }
      return id;
    },
  };
}
