/**
 * This install's availability message: online with the devices it has
 * command nodes for, again when they change, and offline on a clean close.
 */
import type { ConnectPlan, Outbound, Availability } from '../model.js';
import type { Clock, Logger, Transport } from '../ports.js';
import type { SessionDependencies } from './types.js';
import { byCodeUnit, type Members } from './commands.js';

/**
 * How long the device list must stay without a removal before the removal
 * is published: a deploy stops and starts many nodes at once, and a device
 * whose node comes straight back should not be reported gone.
 */
export const AVAILABILITY_SETTLE_MS = 1500;

const sameDevices = (left: ReadonlySet<string>, right: readonly string[]) =>
  left.size === right.length && right.every((device) => left.has(device));

/** A one-shot timer on the clock that can be restarted or stopped. */
function createTimer(clock: Clock, delayMs: number, run: () => void) {
  let cancel: (() => void) | undefined;
  const stop = (): void => {
    cancel?.();
    cancel = undefined;
  };
  return {
    stop,
    /** Starts it, or starts it again from now. */
    restart(): void {
      stop();
      cancel = clock.after(delayMs, () => {
        cancel = undefined;
        run();
      });
    },
    /** Starts it unless it is already waiting. */
    startOnce(): void {
      if (!cancel) this.restart();
    },
  };
}

/**
 * The two waits of the availability message: added devices are published on
 * the next turn (with those that went still listed), removals once the list
 * has had none for AVAILABILITY_SETTLE_MS.
 */
function changeTimers(
  clock: Clock,
  members: Members,
  reporter: {
    readonly published: () => ReadonlySet<string>;
    readonly publish: (devices: readonly string[], why: string) => void;
  },
) {
  return {
    added: createTimer(clock, 0, () => {
      const listed = new Set([...reporter.published(), ...members.devices()]);
      reporter.publish(
        [...listed].sort(byCodeUnit),
        'Command nodes added: reporting availability',
      );
    }),
    removed: createTimer(clock, AVAILABILITY_SETTLE_MS, () => {
      reporter.publish(
        members.devices(),
        'Deployed devices changed: reporting availability again',
      );
    }),
  };
}

/**
 * Starts the waits for a change of the deployed devices: additions at
 * once; a removal restarts the wait only when it is new (additions do not
 * put off one already waiting); nothing waits when every published device
 * is deployed again.
 */
function scheduleChange(
  devices: readonly string[],
  before: {
    readonly published: ReadonlySet<string>;
    readonly deployed: ReadonlySet<string>;
  },
  { added, removed }: ReturnType<typeof changeTimers>,
): void {
  const isRemoval = [...before.deployed].some(
    (device) => !devices.includes(device),
  );
  const kept = devices.filter((device) => before.published.has(device)).length;
  if (kept < devices.length) added.startOnce();
  if (kept === before.published.size) removed.stop();
  else if (isRemoval) removed.restart();
}

/** The error logged when availability cannot list every device. */
const availabilityListError = (problem: string): string =>
  `This Node-RED cannot report which devices it handles: ${problem}. It reports itself online without a device list, never a partial one, and the service may send it no commands until the list fits. Remove command nodes, or move some devices to another account node.`;

/**
 * The online message, saying clearly when it cannot list every device:
 * logged once for each new problem, so a list that stays too large logs once.
 */
function createOnlineMessage(log: Logger) {
  let loggedProblem: string | undefined;
  return (availability: Availability, devices: readonly string[]): Outbound => {
    const problem = availability.listProblem(devices);
    if (problem !== undefined && problem !== loggedProblem) {
      log.error(availabilityListError(problem));
    }
    loggedProblem = problem;
    return availability.online(devices);
  };
}

/**
 * The availability message: published once a connection's command
 * subscriptions are granted, with the current device list. Devices added
 * later are published on the next turn of the event loop (so the nodes one
 * deploy starts together cost one message), with the devices that went
 * still listed; a removal is published once the list has had no removal for
 * AVAILABILITY_SETTLE_MS. Each message carries the whole list.
 */
export function createAvailabilityReporter({
  plan,
  members,
  clock,
  log,
  transport,
}: Pick<SessionDependencies, 'clock' | 'log'> & {
  readonly plan: ConnectPlan;
  readonly members: Members;
  readonly transport: () => Transport | undefined;
}) {
  /** The list in the last message published on this connection. */
  let published = new Set<string>();
  /** The deployed devices when last looked at, to tell a new removal. */
  let deployed = new Set<string>();
  /** Whether this connection has published its first message. */
  let isAnnounced = false;

  const onlineMessage = createOnlineMessage(log);
  /** Publishes `devices` when this connection may report availability. */
  function publish(devices: readonly string[], why?: string): void {
    const current = transport();
    if (!plan.availability || !isAnnounced || !current?.connected) return;
    if (why !== undefined && sameDevices(published, devices)) return;
    if (why !== undefined) log.debug(why);
    published = new Set(devices);
    current.publish(onlineMessage(plan.availability, devices));
  }

  const { added, removed } = changeTimers(clock, members, {
    published: () => published,
    publish,
  });
  const reset = (): void => {
    added.stop();
    removed.stop();
    published = new Set();
    deployed = new Set();
  };

  return {
    /** A new connection: nothing is published until it is announced. */
    announcing: (): void => {
      reset();
      isAnnounced = false;
    },
    /** The connection's subscriptions are granted: report it online. */
    connected: (): void => {
      reset();
      isAnnounced = true;
      const devices = members.devices();
      deployed = new Set(devices);
      publish(devices);
    },
    /** Nodes came or went. */
    changed: (): void => {
      if (!plan.availability || !isAnnounced || !transport()?.connected) return;
      const devices = members.devices();
      scheduleChange(devices, { published, deployed }, { added, removed });
      deployed = new Set(devices);
    },
    /**
     * The session ends. A clean close discards the Last Will, so this
     * clears the availability message; when not connected the broker has
     * already published the Will.
     */
    end: (current: Transport | undefined): void => {
      reset();
      isAnnounced = false;
      if (current?.connected && plan.availability) {
        current.publish(plan.availability.offline);
      }
    },
  };
}
