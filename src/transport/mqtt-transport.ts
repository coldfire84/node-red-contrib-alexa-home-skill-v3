/**
 * MQTT over the mqtt package (v5): the only module that imports it.
 * Connects with TLS only, on port 8883 (brokerFor), reconnects every 5 s
 * plus up to a fifth at random (backing off when the broker refuses the
 * credentials or connections keep being taken over), and reports
 * connection events and messages to the session.
 */
import { connect, type IClientOptions, type MqttClient } from 'mqtt';

import type { ConnectPlan, Outbound } from '../core/model.js';
import { STABLE_CONNECTION_MS } from '../core/takeover-watch.js';
import type { ConnectTransport, TransportEvents } from '../core/ports.js';

const TLS_PORT = 8883;
/** mqtt's wait for the answer to a connect request (connectTimeout). */
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

/** How long to wait between connection attempts. */
export interface ReconnectTiming {
  /** The first wait, and the wait after a stable connection is lost (5 s). */
  readonly periodMs: number;
  /**
   * The longest wait, after attempts that keep failing or connections that
   * keep ending soon after they start (60 s).
   */
  readonly maxBackoffMs: number;
  /**
   * How long a connection must last to count as stable (90 s): longer than
   * the longest wait, so a copy taking the connection back after waiting
   * that long never makes the other side's connection look stable.
   */
  readonly stableMs: number;
}

const RECONNECT_TIMING: ReconnectTiming = {
  periodMs: 5000,
  maxBackoffMs: 60_000,
  stableMs: STABLE_CONNECTION_MS,
};

/**
 * CONNACK codes that mean the credentials were refused: "bad user name or
 * password" and "not authorized" (MQTT 3.1.1: 4 and 5; MQTT 5: 134 and
 * 135). Every refused attempt, for these or any other reason, backs off.
 */
const BAD_CREDENTIALS_V3 = 4;
const NOT_AUTHORIZED_V3 = 5;
const BAD_CREDENTIALS_V5 = 134;
const NOT_AUTHORIZED_V5 = 135;
const CREDENTIAL_REFUSALS = new Set([
  BAD_CREDENTIALS_V3,
  NOT_AUTHORIZED_V3,
  BAD_CREDENTIALS_V5,
  NOT_AUTHORIZED_V5,
]);
const BACKOFF_FACTOR = 2;

/**
 * The most added at random to each wait between attempts: a fifth of it.
 * Two copies taking the connection from each other then drift apart instead
 * of retrying in step. The longest wait with it (72 s) stays below the
 * stability threshold (90 s).
 */
export const RECONNECT_JITTER = 0.2;

/** A random number from 0 up to 1, as Math.random gives. */
export type RandomSource = () => number;

/** A wait with its random part added, in whole milliseconds. */
const jittered = (ms: number, random: RandomSource): number =>
  Math.round(ms * (1 + RECONNECT_JITTER * random()));
const REFUSED_PREFIX = 'Connection refused: ';

/**
 * The broker, always over TLS on port 8883. The certificate must be valid
 * and trusted and must name the host: mqtt passes the host to Node.js as
 * the server name, and Node.js checks both. There is no unencrypted path.
 */
export function brokerFor(host: unknown): {
  readonly protocol: 'mqtts';
  readonly host: string;
  readonly port: number;
  readonly rejectUnauthorized: true;
} {
  // The account node's host as configured. The session never opens a
  // transport without one: mqtt would connect to localhost instead.
  return {
    protocol: 'mqtts',
    host: host as string,
    port: TLS_PORT,
    rejectUnauthorized: true,
  };
}

type Connect = (options: IClientOptions) => MqttClient;

/** The broker's refusal, from the error mqtt emits for a CONNACK code. */
export function refusalOf(
  error: Error,
): { readonly reason: string; readonly isCredentials: boolean } | undefined {
  const { code } = error as Error & { code?: unknown };
  if (typeof code !== 'number' || !error.message.startsWith(REFUSED_PREFIX)) {
    return undefined;
  }
  return {
    reason: error.message.slice(REFUSED_PREFIX.length).toLowerCase(),
    isCredentials: CREDENTIAL_REFUSALS.has(code),
  };
}

/**
 * The waits between consecutive attempts: the period, doubling up to the
 * cap. Starts again after reset.
 */
export function createBackoff(
  timing: Pick<ReconnectTiming, 'periodMs' | 'maxBackoffMs'>,
): {
  next(): number;
  reset(): void;
} {
  let wait = timing.periodMs;
  return {
    next() {
      const current = wait;
      wait = Math.min(wait * BACKOFF_FACTOR, timing.maxBackoffMs);
      return current;
    },
    reset() {
      wait = timing.periodMs;
    },
  };
}

/**
 * Seconds between keepalive pings when nothing else is sent: mqtt's
 * default is 60. A connection that dies without a clean close (a Wi-Fi
 * drop, a router restart) is noticed about one and a half intervals
 * later, so in about 45 s instead of about 90 s; until then, commands sent
 * to it wait on the dead connection and are lost when it reconnects.
 */
export const KEEPALIVE_SECONDS = 30;

/** The mqtt options for a connect plan. */
function clientOptions(plan: ConnectPlan, firstWait: number): IClientOptions {
  return {
    ...(plan.username === undefined ? {} : { username: plan.username }),
    // As bytes: mqtt-packet logs every string it writes (writeString),
    // which with DEBUG=mqtt-packet* would include the password.
    ...(plan.password === undefined
      ? {}
      : { password: Buffer.from(plan.password, 'utf8') }),
    clientId: plan.clientId,
    // Connected by the transport once the client's log is wrapped.
    manualConnect: true,
    keepalive: KEEPALIVE_SECONDS,
    reconnectPeriod: firstWait,
    // mqtt 5 stops reconnecting after a refused CONNACK unless told to;
    // mqtt 4 kept trying, and the add-in relies on that.
    reconnectOnConnackError: true,
    // The session subscribes again on every connect and waits for the
    // broker's answer before it reports availability; mqtt's own resubscription
    // would answer those requests with no grant at all.
    resubscribe: false,
    ...brokerFor(plan.host),
    // The broker clears the availability message when the client vanishes.
    ...(plan.availability
      ? {
          will: {
            topic: plan.availability.offline.topic,
            payload: plan.availability.offline.payload,
            qos: 1,
            retain: true,
          },
        }
      : {}),
  };
}

/**
 * True when the SUBACK grants this filter: exactly one grant, for this
 * filter, at QoS 0, 1 or 2. An empty answer (mqtt's reply to a request it
 * did not send) or a refusal (128, or an MQTT 5 reason code) is not a grant.
 */
function isGrantedFor(filter: string, grants: unknown): boolean {
  if (!Array.isArray(grants) || grants.length !== 1) return false;
  const [grant] = grants as { topic?: unknown; qos?: unknown }[];
  return (
    grant?.topic === filter &&
    (grant.qos === 0 || grant.qos === 1 || grant.qos === 2)
  );
}

/**
 * Keeps an online availability message from a lost connection from being sent
 * again on the next one. mqtt keeps a QoS 1 message until the broker
 * acknowledges it and sends it again first thing after reconnecting, before
 * the new connection's subscriptions are granted; by then the broker may
 * have published the Last Will, and the replay would report the install
 * online again too early. So the availability messages still waiting for their
 * acknowledgement are dropped when the connection closes; the session
 * publishes a fresh one once the new subscriptions are granted.
 */
function dropUnackedAvailability(client: MqttClient, topic: string): void {
  const waiting = new Set<number>();
  client.on('packetsend', (packet) => {
    if (
      packet.cmd === 'publish' &&
      packet.topic === topic &&
      packet.qos > 0 &&
      packet.messageId !== undefined
    ) {
      waiting.add(packet.messageId);
    }
  });
  client.on('packetreceive', (packet) => {
    if (packet.cmd === 'puback' && packet.messageId !== undefined) {
      waiting.delete(packet.messageId);
    }
  });
  client.on('close', () => {
    for (const messageId of waiting) client.removeOutgoingMessage(messageId);
    waiting.clear();
  });
}

/** A stream that may be a TCP or TLS socket (setNoDelay) or not (WebSocket). */
interface MaybeSocket {
  readonly setNoDelay?: (noDelay?: boolean) => unknown;
}

/**
 * Turns off Nagle's algorithm (TCP_NODELAY) on every connection: mqtt
 * sets nothing, and with Nagle on a small packet such as a
 * command's answer can wait for the previous packet's acknowledgement
 * (about 40 ms at p99). mqtt builds a new socket for each connect and
 * reconnect and writes CONNECT on it at once, so it is set then, before any
 * command can arrive; the first socket already exists when the client is
 * returned, so it is set straight away. A socket not yet connected keeps
 * the setting and applies it once connected.
 */
function disableNagle(client: MqttClient): void {
  const set = (): void => {
    (client.stream as MaybeSocket | undefined)?.setNoDelay?.(true);
  };
  set();
  client.on('packetsend', (packet) => {
    if (packet.cmd === 'connect') set();
  });
}

/**
 * The wait before each new connection attempt. It advances once per
 * attempt, so it doubles up to the cap while attempts keep failing (the
 * broker unreachable, DNS, TLS, a refused or missing CONNACK) or keep ending
 * soon after they start, as when another running copy with the same install
 * ID (so the same client ID) takes the connection over each time. It starts
 * again from the period once a connection has lasted `stableMs`.
 *
 * mqtt emits 'reconnect' as it starts an attempt, and reads the period when
 * that attempt fails or its connection is lost, to schedule the next one; so
 * the period for after an attempt is set as it starts. The first attempt's
 * is in the client options.
 */
function reconnectBackoff(
  client: MqttClient,
  backoff: ReturnType<typeof createBackoff>,
  timing: ReconnectTiming,
  random: RandomSource,
) {
  let stable: ReturnType<typeof setTimeout> | undefined;
  const advance = (): number => jittered(backoff.next(), random);
  const stop = (): void => {
    clearTimeout(stable);
    stable = undefined;
  };
  return {
    attempt(): void {
      client.options.reconnectPeriod = advance();
    },
    connected(): void {
      stop();
      stable = setTimeout(() => {
        stable = undefined;
        backoff.reset();
        client.options.reconnectPeriod = advance();
      }, timing.stableMs);
      stable.unref();
    },
    stop,
    /** Stops for good: no timer, and no reconnecting. */
    halt(): void {
      stop();
      client.options.reconnectPeriod = 0;
    },
  };
}

const REDACTED = '[redacted]';
/** How deep a logged value is searched for a password. */
const REDACT_DEPTH = 3;

/** A copy of a logged value with every password field replaced. */
function redacted(value: unknown, depth = 0): unknown {
  if (
    typeof value !== 'object' ||
    value === null ||
    ArrayBuffer.isView(value) ||
    depth > REDACT_DEPTH
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => redacted(item, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === 'password' ? REDACTED : redacted(item, depth + 1),
    ]),
  );
}

/** The debug logger's switch (the debug package); true for any other log. */
const isEnabled = (log: unknown): boolean =>
  (log as { readonly enabled?: unknown }).enabled !== false;

/**
 * Keeps the password out of mqtt's debug log: with DEBUG=mqttjs* it dumps
 * every packet it writes, the CONNECT packet (and its password) included,
 * on each connect and reconnect. The packets are logged with the password
 * replaced; nothing is copied while the log is off.
 */
function quietPasswords(client: MqttClient): void {
  const log = client.log;
  client.log = (...args: unknown[]): void => {
    if (isEnabled(log)) log(...args.map((arg) => redacted(arg)));
  };
}

/** The parts of a socket that say whether it has closed. */
interface ClosableStream {
  readonly closed?: boolean;
  readonly destroyed?: boolean;
  readonly once?: (event: 'close', listener: () => void) => unknown;
}

/**
 * Runs `then` once the client's current socket has closed: at once when it
 * already has, or when it is not a socket. mqtt's graceful end can call
 * back while the socket is still open (during the CONNECT handshake), and
 * a new connection made then would overlap it. How long this may wait
 * is bounded by the session's shutdown deadline, which terminates.
 */
function afterSocketClose(client: MqttClient): (then: () => void) => void {
  const stream = client.stream as ClosableStream | undefined;
  let isClosed =
    stream?.once === undefined ||
    stream.closed === true ||
    (stream.closed === undefined && stream.destroyed === true);
  let waiting: (() => void) | undefined;
  if (!isClosed) {
    stream?.once?.('close', () => {
      isClosed = true;
      waiting?.();
      waiting = undefined;
    });
  }
  return (then) => {
    if (isClosed) then();
    else waiting = then;
  };
}

/**
 * Sends what is queued (the cleared availability message), then DISCONNECT,
 * then calls back once the socket has closed too. Ending stops
 * reconnecting.
 */
function endGracefully(client: MqttClient, ended?: () => void): void {
  const closed = afterSocketClose(client);
  client.end(false, {}, () => {
    closed(() => {
      ended?.();
    });
  });
}

/** What every client needs before it is used. */
function prepareClient(client: MqttClient, plan: ConnectPlan): void {
  quietPasswords(client);
  // Every node of the account listens through this one client.
  client.setMaxListeners(0);
  disableNagle(client);
  if (plan.availability)
    dropUnackedAvailability(client, plan.availability.offline.topic);
}

/** How far one connection attempt got: for a clear message when it fails. */
interface Attempt {
  /** The TCP connection is open. */
  isOpen: boolean;
  readonly isTls: boolean;
  /** The TLS handshake has finished (TLS only). */
  isHandshaken: boolean;
  /** The first bytes the server sent, until it answers the connect request. */
  firstBytes: Buffer | undefined;
  /** The server answered the connect request (CONNACK). */
  isAnswered: boolean;
  /** The port connected to, once open; until then the usual port. */
  port: number;
}

/** The parts of the attempt's socket it is watched by. */
interface AttemptSocket {
  readonly encrypted?: boolean;
  readonly remotePort?: number;
  readonly once?: (event: string, listener: (chunk: Buffer) => void) => unknown;
  readonly prependOnceListener?: (
    event: 'data',
    listener: (chunk: Buffer) => void,
  ) => unknown;
}

/** The most bytes of a server's first answer kept, and shown. */
const FIRST_BYTES_KEPT = 64;
const SHOWN_LENGTH = 60;
/** How many bytes of an answer that is not text are shown, in hex. */
const SHOWN_BYTES = 8;
const HEX = 16;
const MS_PER_SECOND = 1000;
/** mqtt's reason code for a packet it cannot read (MQTT 5: 0x81). */
const MALFORMED_PACKET = 129;
const CONNACK_TIMEOUT = 'connack timeout';
const PRINTABLE = /^[\x20-\x7e]+$/;

/**
 * Watches each connection attempt: mqtt writes CONNECT on the new socket as
 * the attempt starts, so the socket is watched from then.
 */
function watchAttempts(client: MqttClient): () => Attempt | undefined {
  let attempt: Attempt | undefined;
  client.on('packetsend', (packet) => {
    if (packet.cmd !== 'connect') return;
    const socket = client.stream as AttemptSocket | undefined;
    const isTls = socket?.encrypted === true;
    const current: Attempt = {
      isOpen: false,
      isTls,
      isHandshaken: false,
      firstBytes: undefined,
      isAnswered: false,
      port: TLS_PORT,
    };
    attempt = current;
    socket?.once?.('connect', () => {
      current.isOpen = true;
      current.port = socket.remotePort ?? current.port;
    });
    socket?.once?.('secureConnect', () => {
      current.isOpen = true;
      current.isHandshaken = true;
    });
    // Before mqtt's own reader, which reports what it cannot read at once.
    socket?.prependOnceListener?.('data', (chunk) => {
      current.firstBytes = Buffer.from(chunk.subarray(0, FIRST_BYTES_KEPT));
    });
  });
  client.on('packetreceive', (packet) => {
    if (packet.cmd === 'connack' && attempt) attempt.isAnswered = true;
  });
  return () => attempt;
}

/** The first line of a text answer, or its first bytes in hex. */
function shownAnswer(bytes: Buffer): string {
  const text = bytes.toString('latin1').split(/[\r\n]/, 1)[0] ?? '';
  if (PRINTABLE.test(text)) return `"${text.slice(0, SHOWN_LENGTH)}"`;
  return Array.from(
    bytes.subarray(0, SHOWN_BYTES),
    (byte) => `0x${byte.toString(HEX).padStart(2, '0')}`,
  ).join(' ');
}

const CHECK_HOST =
  'Check the MQTT Hostname, and any DNS entry or proxy in between.';

/** Why an attempt that timed out got no answer, from how far it got. */
function stalledAt(attempt: Attempt | undefined): string {
  if (attempt?.isOpen !== true) {
    return 'no connection could be opened (the name lookup or the TCP connect did not finish).';
  }
  if (attempt.isTls && !attempt.isHandshaken) {
    return 'the connection opened, but the TLS handshake did not finish.';
  }
  return 'the connection is open, but the server sent no answer to the connect request (CONNACK).';
}

/**
 * mqtt's error in words a user can act on, when it is one of two that
 * otherwise mislead: a server that answered something other than MQTT
 * (mqtt reports a malformed packet, for an HTTP answer a "PUBACK"), and no
 * answer in time (mqtt says "connack timeout", whatever stalled). Any
 * other error, a refused connection included, is returned as it is.
 */
export function explainedError(
  error: Error,
  attempt: Attempt | undefined,
  host: string,
  timeoutMs: number,
): Error {
  const where =
    attempt === undefined ? host : `${host}:${String(attempt.port)}`;
  const { code } = error as Error & { code?: unknown };
  const bytes = attempt?.firstBytes;
  if (code === MALFORMED_PACKET && attempt?.isAnswered === false && bytes) {
    const message = bytes.toString('latin1').startsWith('HTTP/')
      ? `The server at ${where} answered in HTTP, not MQTT (${shownAnswer(bytes)}): the MQTT host name leads to a web server or proxy, not to the MQTT server. ${CHECK_HOST}`
      : `The server at ${where} did not answer in MQTT (it sent ${shownAnswer(bytes)}): the MQTT host name or port leads to another kind of server. ${CHECK_HOST}`;
    return new Error(message, { cause: error });
  }
  if (error.message === CONNACK_TIMEOUT) {
    const seconds = String(Math.round(timeoutMs / MS_PER_SECOND));
    return new Error(
      `No answer from the MQTT server at ${where} within ${seconds} s: ${stalledAt(attempt)}`,
      { cause: error },
    );
  }
  return error;
}

/**
 * Passes mqtt's errors on, a refusal first, each in words a user can act
 * on (explainedError).
 */
function reportErrors(
  client: MqttClient,
  plan: ConnectPlan,
  events: Pick<TransportEvents, 'onError' | 'onRefused'>,
): void {
  const currentAttempt = watchAttempts(client);
  client.on('error', (error) => {
    const refusal = refusalOf(error);
    if (refusal) events.onRefused(refusal.reason);
    events.onError(
      explainedError(
        error,
        currentAttempt(),
        String(plan.host),
        client.options.connectTimeout ?? DEFAULT_CONNECT_TIMEOUT_MS,
      ),
    );
  });
}

/** Publishes with the QoS and retain flag the message asks for. */
function publishTo(
  client: MqttClient,
  { topic, payload, qos, retain }: Outbound,
): void {
  if (qos === undefined && retain === undefined) {
    client.publish(topic, payload);
  } else {
    client.publish(topic, payload, {
      qos: qos ?? 0,
      retain: retain ?? false,
    });
  }
}

export function createMqttTransport(
  connectClient: Connect = connect,
  timing: ReconnectTiming = RECONNECT_TIMING,
  random: RandomSource = Math.random,
): ConnectTransport {
  return (plan, events) => {
    const backoff = createBackoff(timing);
    // The wait after the first attempt, should it fail.
    const firstWait = jittered(backoff.next(), random);
    const client = connectClient(clientOptions(plan, firstWait));
    prepareClient(client, plan);
    const stability = reconnectBackoff(client, backoff, timing, random);
    client.on('connect', () => {
      stability.connected();
      // Listening before the session subscribes: a retained message (the
      // service's availability) can follow the grant at once.
      client.removeAllListeners('message');
      client.on('message', (topic, payload, packet) => {
        events.onMessage(topic, payload, packet.retain);
      });
      events.onConnect();
    });
    client.on('offline', () => {
      stability.stop();
      events.onOffline();
    });
    client.on('reconnect', () => {
      stability.attempt();
      events.onReconnect();
    });
    reportErrors(client, plan, events);
    client.connect();
    return {
      get connected() {
        return client.connected;
      },
      subscribe({ filter, qos }, granted) {
        client.subscribe(filter, { qos }, (error, grants) => {
          granted?.(!error && isGrantedFor(filter, grants));
        });
      },
      publish(message) {
        publishTo(client, message);
      },
      end(ended) {
        stability.stop();
        endGracefully(client, ended);
      },
      terminate() {
        // Also when a graceful end is still waiting for acknowledgements:
        // mqtt then ignores a second end, so the socket is closed directly.
        stability.halt();
        client.end(true);
        client.stream.destroy();
      },
    };
  };
}
