/**
 * Opening the transport, subscribing, and reading what the broker
 * delivers; closing it on shutdown.
 */
import type { AccountConfig, ConnectionStatus, ConnectPlan } from '../model.js';
import { isMqttHost } from '../account.js';
import { guard } from '../errors.js';
import { TAKEN_OVER, type TakeoverWatch } from '../takeover-watch.js';
import type { Clock, Logger, Transport, TransportEvents } from '../ports.js';
import type { SessionDependencies } from './types.js';
import {
  NO_HOST,
  NO_CREDENTIALS,
  CONNECTED,
  DISCONNECTED,
  RECONNECTING,
  COMMANDS_REFUSED,
  refused,
} from './status.js';
import {
  type Members,
  type Responder,
  type PlatformLink,
  type DeliveryServices,
  deliver,
} from './commands.js';

/**
 * Status and log for a lost or refused connection. A refusal stays on the
 * nodes' status while the transport retries, until it connects. The log
 * records changes, not every retry: the first reconnect attempt and each
 * new error are logged, repeats go to debug, and the connect after an
 * outage says how many attempts it took.
 */
function connectionLossEvents(
  log: Logger,
  server: string,
  setStatus: (status: ConnectionStatus) => void,
  links: {
    /** The connection went: stops what was being sent on it. */
    readonly disconnected: () => void;
    readonly watch: TakeoverWatch;
  },
): Pick<
  TransportEvents,
  'onOffline' | 'onReconnect' | 'onError' | 'onRefused'
> & { readonly connected: () => number } {
  const { disconnected, watch } = links;
  let refusal: ConnectionStatus | undefined;
  let attempts = 0;
  let lastError: string | undefined;
  /** A refusal first, then a suspected takeover, then the given status. */
  const show = (status: ConnectionStatus): void => {
    setStatus(refusal ?? (watch.isSuspected ? TAKEN_OVER : status));
  };
  return {
    /**
     * A connection is made; returns the attempts it took. Its status is
     * shown once the command subscription is answered (ready).
     */
    connected: () => {
      const made = attempts;
      refusal = undefined;
      attempts = 0;
      lastError = undefined;
      watch.connected();
      return made;
    },
    onOffline() {
      disconnected();
      watch.lost();
      show(DISCONNECTED);
    },
    onReconnect() {
      attempts += 1;
      const message = `Re-connecting to Alexa/ Google Home Skill ${server}`;
      if (attempts === 1) log.info(message);
      else log.debug(`${message} (attempt ${String(attempts)})`);
      show(RECONNECTING);
    },
    onError(error) {
      show(DISCONNECTED);
      if (error.message === lastError) {
        log.debug(`Connection error again: ${error.message}`);
      } else {
        lastError = error.message;
        log.error(error);
      }
    },
    onRefused(reason) {
      refusal = refused(reason);
      setStatus(refusal);
    },
  };
}

/** The status once the command subscription is answered. */
function readiness(
  setStatus: (status: ConnectionStatus) => void,
  watch: TakeoverWatch,
) {
  return {
    /** Commands can arrive: connected, or a suspected takeover. */
    ready: (): void => {
      setStatus(watch.isSuspected ? TAKEN_OVER : CONNECTED);
    },
    commandsRefused: (): void => {
      setStatus(COMMANDS_REFUSED);
    },
  };
}

/**
 * Transport events whose errors are logged on the account node. Events
 * from a transport the session has retired are ignored: a client still
 * closing never changes the status or delivers a command.
 */
function guardEvents(
  log: Logger,
  isLive: () => boolean,
  events: TransportEvents,
): TransportEvents {
  const report = (error: Error): void => {
    log.error(error);
  };
  const live =
    <Args extends unknown[]>(handle: (...args: Args) => void) =>
    (...args: Args): void => {
      if (isLive()) handle(...args);
    };
  return {
    onConnect: live(
      guard('mqtt-event', report, () => {
        events.onConnect();
      }),
    ),
    onOffline: live(
      guard('mqtt-event', report, () => {
        events.onOffline();
      }),
    ),
    onReconnect: live(
      guard('mqtt-event', report, () => {
        events.onReconnect();
      }),
    ),
    onError: live(
      guard('mqtt-event', report, (error: Error) => {
        events.onError(error);
      }),
    ),
    onRefused: live(
      guard('mqtt-event', report, (reason: string) => {
        events.onRefused(reason);
      }),
    ),
    onMessage: live(
      guard(
        'mqtt-message',
        report,
        (topic: string, payload: Uint8Array, isRetained?: boolean) => {
          events.onMessage(topic, payload, isRetained);
        },
      ),
    ),
  };
}

/** The first wait before asking again for a refused command subscription. */
export const SUBSCRIBE_RETRY_MS = 5000;
/** The longest wait between those requests. */
export const SUBSCRIBE_RETRY_MAX_MS = 60_000;

const COMMANDS_REFUSED_WARNING =
  'The MQTT server refused the subscription for commands, so this Node-RED is not reported as connected and receives no commands: check the account details. It asks again, waiting longer each time (up to a minute).';

/** The notification filter's refusal: commands still work. */
const notificationsRefused = (filter: string): string =>
  `The MQTT server refused the subscription ${filter}, so messages from the service are not shown here and the device list is not kept current. Commands still work.`;

/**
 * Logs a refused notification subscription: once at info level for the
 * session (it is asked for again on every connect), then at debug level.
 */
export function createRefusalNote(log: Logger): (filter: string) => void {
  let isNoted = false;
  return (filter) => {
    if (isNoted) log.debug(notificationsRefused(filter));
    else log.info(notificationsRefused(filter));
    isNoted = true;
  };
}

/**
 * Subscribes on a new connection. The first filter carries the commands:
 * only once it is granted can commands reach this install, so only then
 * is it shown as connected and reported online. A refusal is shown on the
 * nodes and the request is made again, waiting longer each time (from
 * SUBSCRIBE_RETRY_MS, doubling up to SUBSCRIBE_RETRY_MAX_MS), while the
 * connection lasts. Any other filter (the notifications) is only logged
 * when refused: it never keeps commands from working. An answer for an
 * earlier connection is ignored.
 */
function subscribeThenReport({
  opened,
  plan,
  log,
  clock,
  isCurrent,
  reportAvailability,
  ready,
  commandsRefused,
  othersRefused,
}: {
  readonly opened: Transport;
  readonly plan: ConnectPlan;
  readonly log: Logger;
  readonly clock: Clock;
  readonly isCurrent: () => boolean;
  readonly reportAvailability: (transport: Transport) => void;
  /** The command subscription is granted. */
  readonly ready: () => void;
  readonly commandsRefused: () => void;
  readonly othersRefused: (filter: string) => void;
}): void {
  const isUp = (): boolean => isCurrent() && opened.connected;
  const [commands, ...others] = plan.subscriptions;
  let wait = SUBSCRIBE_RETRY_MS;
  let isWarned = false;
  const granted = (): void => {
    ready();
    reportAvailability(opened);
  };
  const onRefusal = (): void => {
    commandsRefused();
    if (isWarned) log.debug(COMMANDS_REFUSED_WARNING);
    else log.warn(COMMANDS_REFUSED_WARNING);
    isWarned = true;
    const retryIn = wait;
    wait = Math.min(wait * 2, SUBSCRIBE_RETRY_MAX_MS);
    clock.after(retryIn, () => {
      if (isUp()) subscribeCommands();
    });
  };
  function subscribeCommands(): void {
    if (commands === undefined) {
      granted();
      return;
    }
    opened.subscribe(commands, (isGranted) => {
      if (!isUp()) return;
      if (isGranted) granted();
      else onRefusal();
    });
  }
  subscribeCommands();
  for (const subscription of others) {
    opened.subscribe(subscription, (isGranted) => {
      if (!isGranted && isUp()) othersRefused(subscription.filter);
    });
  }
}

/**
 * Asks for the service's availability record, if the plan has one, after
 * the other subscriptions.
 */
function subscribePlatform(
  opened: Transport,
  plan: ConnectPlan,
  isUp: () => boolean,
  platform: PlatformLink,
): void {
  if (plan.platform === undefined) {
    platform.subscribed(false);
    return;
  }
  opened.subscribe(plan.platform, (isGranted) => {
    if (isUp()) platform.subscribed(isGranted);
  });
}

/**
 * Subscribes on a new connection: commands and notifications first, then
 * the service's availability record.
 */
function subscribeAll({
  platform,
  ...options
}: Parameters<typeof subscribeThenReport>[0] & {
  readonly platform: PlatformLink;
}): void {
  subscribeThenReport(options);
  const { opened, plan, isCurrent } = options;
  subscribePlatform(
    opened,
    plan,
    () => isCurrent() && opened.connected,
    platform,
  );
}

/** Decodes an inbound message for the account and delivers what it means. */
function receive(
  message: {
    readonly topic: string;
    readonly payload: Uint8Array;
    readonly isRetained: boolean | undefined;
  },
  plan: ConnectPlan,
  members: Members,
  services: DeliveryServices,
): void {
  const delivery = {
    username: plan.username,
    isRetained: message.isRetained === true,
  };
  const { topic, payload } = message;
  for (const inbound of services.adapter.decode(topic, payload, delivery)) {
    deliver(inbound, members, services);
  }
}

/** What openTransport needs. */
type OpenOptions = Pick<
  SessionDependencies,
  'adapter' | 'connectTransport' | 'log' | 'clock' | 'devices'
> &
  Responder & {
    readonly plan: ConnectPlan;
    readonly server: string;
    readonly members: Members;
    readonly setStatus: (status: ConnectionStatus) => void;
    /** Publishes the availability message on a new connection. */
    readonly reportAvailability: (transport: Transport) => void;
    /** A new connection: hold availability until its subscriptions are granted. */
    readonly announcing: () => void;
    readonly disconnected: () => void;
    readonly watch: TakeoverWatch;
    /** Logs a refused notification subscription. */
    readonly othersRefused: (filter: string) => void;
    readonly platform: PlatformLink;
    /**
     * False once the session has retired this transport (it is closing or
     * closed): its events and answers are then ignored.
     */
    readonly isLive: () => boolean;
  };

/** " after N attempt(s)" for a connection that took more than one. */
const attemptsNote = (attempts: number): string =>
  attempts > 0 ? ` after ${String(attempts)} attempt(s)` : '';

/** Opens the connection and handles its events. */
function openTransport({
  adapter,
  connectTransport,
  log,
  clock,
  plan,
  server,
  members,
  setStatus,
  fail,
  received,
  seen,
  reportAvailability,
  announcing,
  disconnected,
  watch,
  othersRefused,
  platform,
  isLive,
  devices,
}: OpenOptions): Transport {
  const { connected, ...loss } = connectionLossEvents(log, server, setStatus, {
    disconnected,
    watch,
  });
  const { ready, commandsRefused } = readiness(setStatus, watch);
  const services = { adapter, log, fail, received, seen, devices, platform };
  /** Counts connections, so an answer for an earlier one is ignored. */
  let connection = 0;
  const opened = connectTransport(
    plan,
    guardEvents(log, isLive, {
      onConnect() {
        log.info(
          `Successfully connected to Alexa/ Google Home Skill ${server}${attemptsNote(connected())}`,
        );
        connection += 1;
        const current = connection;
        announcing();
        const isCurrent = (): boolean => isLive() && current === connection;
        subscribeAll({
          opened,
          plan,
          log,
          clock,
          isCurrent,
          reportAvailability,
          ready,
          commandsRefused,
          othersRefused,
          platform,
        });
      },
      ...loss,
      onMessage(topic, payload, isRetained) {
        receive({ topic, payload, isRetained }, plan, members, services);
      },
    }),
  );
  return opened;
}

/**
 * Whether the account can connect: without an MQTT host it warns and shows
 * that on the nodes instead.
 */
function hasMqttHost(
  { account, log }: Pick<SessionDependencies, 'account' | 'log'>,
  setStatus: (status: ConnectionStatus) => void,
): boolean {
  if (isMqttHost(account.host)) return true;
  log.warn(
    `MQTT Hostname is empty for account ${String(account.username)}: open the account configuration and enter the MQTT server's host name.`,
  );
  setStatus(NO_HOST);
  return false;
}

const isSet = (value: string | undefined): boolean =>
  value !== undefined && value !== '';

/**
 * Whether the account has a username and a password. Without them the
 * broker refuses the connection, and the client would retry for ever: so
 * it does not connect, warns once and shows why on the nodes.
 */
function hasCredentials(
  { account, log }: Pick<SessionDependencies, 'account' | 'log'>,
  setStatus: (status: ConnectionStatus) => void,
): boolean {
  if (isSet(account.username) && isSet(account.password)) return true;
  const missing = isSet(account.username) ? 'password' : 'username';
  log.warn(
    `The ${missing} is not set for this account, so it will not connect: open the account configuration and enter the username and password of your account.`,
  );
  setStatus(NO_CREDENTIALS);
  return false;
}

const serverName = (account: AccountConfig): string =>
  `MQTT server: ${String(account.host)}, account username: ${String(account.username)}`;

/** Logs the start and opens the connection, if the account can connect. */
export function startTransport(
  options: Omit<Parameters<typeof openTransport>[0], 'server'> &
    Pick<SessionDependencies, 'account' | 'version'>,
): Transport | undefined {
  const { log, version, setStatus } = options;
  const server = serverName(options.account);
  log.info(`Node-RED contrib version: v${version}`);
  if (!hasMqttHost(options, setStatus)) return undefined;
  if (!hasCredentials(options, setStatus)) return undefined;
  log.info(`Connecting to Alexa/ Google Home Skill ${server}`);
  return openTransport({ ...options, server });
}

/**
 * The longest a retired client may take to disconnect cleanly (it waits
 * for the broker to acknowledge what it sent): after this it is closed at
 * once, and the broker publishes the Last Will.
 */
export const SHUTDOWN_WAIT_MS = 2000;

/**
 * Ends connections, and keeps those still ending until they have closed,
 * or until SHUTDOWN_WAIT_MS, when they are closed at once. `finish` runs
 * first (it clears availability); the client is ended even if it throws.
 * `whenIdle` runs once no client is ending: the session opens a new one,
 * and the account node's close completes, only then, so two clients with
 * the same client ID never overlap.
 */
export function createClosing(
  finish: (current: Transport | undefined) => void,
  clock: Clock,
) {
  /** The clients still ending, and the deadline of each. */
  const closing = new Map<Transport, () => void>();
  let waiting: (() => void)[] = [];
  const settle = (): void => {
    if (closing.size > 0) return;
    const ready = waiting;
    waiting = [];
    for (const run of ready) run();
  };
  const closed = (current: Transport): void => {
    const cancel = closing.get(current);
    if (cancel === undefined) return;
    cancel();
    closing.delete(current);
    settle();
  };
  const whenIdle = (run: () => void): (() => void) => {
    waiting.push(run);
    settle();
    return () => {
      waiting = waiting.filter((other) => other !== run);
    };
  };
  return {
    whenIdle,
    end: (current: Transport | undefined, done?: () => void): void => {
      try {
        finish(current);
      } finally {
        if (current) {
          closing.set(
            current,
            clock.after(SHUTDOWN_WAIT_MS, () => {
              current.terminate();
              closed(current);
            }),
          );
          current.end(() => {
            closed(current);
          });
        }
        if (done) whenIdle(done);
      }
    },
    terminate: (): void => {
      for (const current of [...closing.keys()]) {
        current.terminate();
        closed(current);
      }
    },
  };
}
