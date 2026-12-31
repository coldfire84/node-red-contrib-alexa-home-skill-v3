import { once } from 'node:events';
import { createServer, type AddressInfo, type Server } from 'node:net';

import { Aedes, type AuthenticateError, type Client } from 'aedes';
import { connectAsync } from 'mqtt';

import { DEFAULT_WAIT_MS, TestClient } from './client.js';

/** The account the add-in tests connect as, unless a test names another. */
export const TEST_USERNAME = 'user';
/** A placeholder: test brokers run in memory and never hold real passwords. */
export const TEST_PASSWORD = 'test-password';
/** The service's own account, which may use every user's topics. */
const SERVICE_USERNAME = 'service';

/** Each account may use `<root>/<username>/#` for these roots. */
const USER_TOPIC_ROOTS = ['command', 'state', 'response', 'message'];

type AclAction = 'publish' | 'subscribe';

/** How often subscribed() checks for the subscription. */
const POLL_MS = 10;

/** CONNACK codes a test can make the broker answer with (MQTT 3.1.1). */
export type RefusalCode =
  /** Server unavailable. */
  | 3
  /** Bad user name or password. */
  | 4
  /** Not authorized. */
  | 5;

export interface TestBrokerOptions {
  /** Username to password. Defaults to one account, TEST_USERNAME. */
  readonly accounts?: Readonly<Record<string, string>>;
  /**
   * Called for each connection attempt before the password is checked: a
   * code refuses the attempt with it, undefined checks the password.
   */
  readonly refuse?: (username: string | undefined) => RefusalCode | undefined;
  /**
   * More topic roots each account may use as `<root>/<username>/#`, as a
   * pattern in the broker's acls collection adds them (for example
   * `availability`). Without them only the four device roots are allowed.
   */
  readonly extraUserTopicRoots?: readonly string[];
}

export interface TestBroker {
  /** The broker's port on 127.0.0.1. */
  readonly port: number;
  /** `mqtt://127.0.0.1:<port>` */
  readonly url: string;
  /** Connects as an account; the password defaults to the configured one. */
  connectAs(username: string, password?: string): Promise<TestClient>;
  /**
   * Connects as the service: subscribed to every response/ and state/
   * topic.
   */
  connectService(): Promise<TestClient>;
  /**
   * Resolves once some client has subscribed to exactly this filter, for
   * example when the add-in under test is ready for commands.
   */
  subscribed(filter: string, timeoutMs?: number): Promise<void>;
  /**
   * Topics of the publishes the broker dropped because the account may not
   * use them, in order. Like Mosquitto, it acknowledges them (QoS 1) and keeps
   * the connection open.
   */
  readonly denied: readonly string[];
  /** Closes the broker and every client still connected to it. */
  close(): Promise<void>;
}

/** The username each connection authenticated with. */
type Usernames = WeakMap<Client, string>;

function authenticator(
  accounts: Readonly<Record<string, string>>,
  usernames: Usernames,
  refuse: TestBrokerOptions['refuse'],
) {
  return (
    client: Client,
    username: string | undefined,
    password: Buffer | undefined,
    done: (error: AuthenticateError | null, success: boolean) => void,
  ): void => {
    const code = refuse?.(username);
    if (code !== undefined) {
      // aedes answers with the error's returnCode.
      done(Object.assign(new Error('refused'), { returnCode: code }), false);
      return;
    }
    const expected = username === undefined ? undefined : accounts[username];
    if (
      username !== undefined &&
      expected !== undefined &&
      password?.toString('utf8') === expected
    ) {
      usernames.set(client, username);
      done(null, true);
      return;
    }
    // aedes answers a refusal without an error with "not authorized".
    done(null, false);
  };
}

/**
 * Where denied publishes go. Topics starting with "$" match no wildcard
 * subscription (MQTT 3.1.1 section 4.7.2), and no test subscribes to it.
 */
const DENIED_PREFIX = '$denied/';

/** Whether a topic or filter lies in `<root>/<username>/…`. */
const isWithin = (topic: string, root: string, username: string): boolean =>
  topic === `${root}/${username}` || topic.startsWith(`${root}/${username}/`);

/**
 * The topic rules: the service's account may use every topic; each other
 * account only `<root>/<username>/#` for the device roots and any extra
 * roots. Wildcards are never allowed in the username level.
 */
function allows(
  username: string | undefined,
  action: AclAction,
  topic: string,
  extraRoots: readonly string[],
): boolean {
  if (username === undefined) return false;
  if (username === SERVICE_USERNAME) return true;
  if (action === 'publish' && /[#+]/u.test(topic)) return false;
  return [...USER_TOPIC_ROOTS, ...extraRoots].some((root) =>
    isWithin(topic, root, username),
  );
}

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

function createAedes(
  accounts: Readonly<Record<string, string>>,
  options: TestBrokerOptions,
  denied: string[],
): Promise<Aedes> {
  const usernames: Usernames = new WeakMap();
  const usernameOf = (client: Client | null): string | undefined =>
    client === null ? undefined : usernames.get(client);
  const extraRoots = options.extraUserTopicRoots ?? [];
  return Aedes.createBroker({
    authenticate: authenticator(accounts, usernames, options.refuse),
    authorizePublish: (client, packet, callback) => {
      const { topic } = packet;
      if (allows(usernameOf(client), 'publish', topic, extraRoots)) {
        callback(null);
        return;
      }
      // Mosquitto drops a denied publish (acknowledging QoS 1) and keeps the
      // connection; aedes would disconnect an MQTT 3.1.1 client. Send it
      // where no subscriber can match, never retained, to behave like
      // Mosquitto.
      denied.push(topic);
      packet.topic = `${DENIED_PREFIX}${topic}`;
      packet.retain = false;
      callback(null);
    },
    authorizeSubscribe: (client, subscription, callback) => {
      const isAllowed = allows(
        usernameOf(client),
        'subscribe',
        subscription.topic,
        extraRoots,
      );
      callback(null, isAllowed ? subscription : null);
    },
  });
}

/** Records every topic filter any client has subscribed to. */
function trackSubscriptions(aedes: Aedes): Set<string> {
  const filters = new Set<string>();
  aedes.on('subscribe', (subscriptions) => {
    for (const subscription of subscriptions) {
      filters.add(subscription.topic);
    }
  });
  return filters;
}

async function waitFor(
  filters: ReadonlySet<string>,
  filter: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!filters.has(filter)) {
    if (Date.now() > deadline) {
      throw new Error(
        `No client subscribed to ${filter} within ${String(timeoutMs)} ms.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/**
 * Starts an in-process MQTT broker (aedes) with the service's topic rules:
 * each account may use only `command|response|state|message/<username>/#`.
 */
export async function startTestBroker(
  options: TestBrokerOptions = {},
): Promise<TestBroker> {
  const accounts: Readonly<Record<string, string>> = {
    ...(options.accounts ?? { [TEST_USERNAME]: TEST_PASSWORD }),
    [SERVICE_USERNAME]: `${TEST_PASSWORD}-${SERVICE_USERNAME}`,
  };
  const denied: string[] = [];
  const aedes = await createAedes(accounts, options, denied);
  const filters = trackSubscriptions(aedes);
  const server = createServer((socket) => aedes.handle(socket));
  const port = await listen(server);
  const url = `mqtt://127.0.0.1:${String(port)}`;
  const clients: TestClient[] = [];

  async function connectAs(
    username: string,
    password = accounts[username] ?? '',
  ): Promise<TestClient> {
    const client = new TestClient(
      username,
      await connectAsync(url, { username, password, reconnectPeriod: 0 }),
    );
    clients.push(client);
    return client;
  }

  return {
    port,
    url,
    denied,
    connectAs,
    subscribed: (filter, timeoutMs = DEFAULT_WAIT_MS) =>
      waitFor(filters, filter, timeoutMs),
    async connectService() {
      const service = await connectAs(SERVICE_USERNAME);
      await service.subscribe('response/#');
      await service.subscribe('state/#');
      return service;
    },
    async close() {
      await Promise.all(clients.map((client) => client.close()));
      await new Promise<void>((resolve) => {
        aedes.close(() => {
          resolve();
        });
      });
      server.close();
    },
  };
}
