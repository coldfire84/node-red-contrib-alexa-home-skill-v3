/**
 * One account's MQTT session: the connection, the nodes that use it, and
 * the routing of commands to the command nodes for each device. Pure: the
 * transport, the protocol and the log come in through ports.
 */
import type { Transport } from './ports.js';
import type { AccountSession, SessionDependencies } from './session/types.js';
import type { DeviceStates } from './state/device-state.js';
import { createMembers } from './session/commands.js';
import {
  createRefusalNote,
  startTransport,
  createClosing,
} from './session/connection.js';
import { createStatusBoard } from './session/status.js';
import { createPublishing } from './session/state-publishing.js';

export type {
  AccountSession,
  SessionDependencies,
  SessionMember,
} from './session/types.js';
export { AVAILABILITY_SETTLE_MS } from './session/availability.js';
export {
  SHUTDOWN_WAIT_MS,
  SUBSCRIBE_RETRY_MAX_MS,
  SUBSCRIBE_RETRY_MS,
} from './session/connection.js';
export {
  UNLISTED_WARNING_INTERVAL_MS,
  UNLISTED_WARNINGS_PER_HOUR,
} from './session/state-publishing.js';

/**
 * The session's one live transport: opened once no retired client is
 * still closing, and retired when the session ends. A retired transport's
 * events are ignored (`isLive`).
 */
function createLifecycle(
  closing: ReturnType<typeof createClosing>,
  openWith: (isLive: () => boolean) => Transport | undefined,
) {
  let transport: Transport | undefined;
  /** Marks the live transport. */
  let live: object | undefined;
  /** Cancels a start still waiting for a retired client to close. */
  let cancelStart: (() => void) | undefined;
  /** Set while the session is open, connected or not. */
  let isStarted = false;
  return {
    current: (): Transport | undefined => transport,
    isStarted: (): boolean => isStarted,
    start(): void {
      isStarted = true;
      cancelStart = closing.whenIdle(() => {
        cancelStart = undefined;
        const token = {};
        live = token;
        transport = openWith(() => live === token);
      });
    },
    /** Ends the session's use of its transport; returns it to close. */
    retire(): Transport | undefined {
      cancelStart?.();
      cancelStart = undefined;
      const current = transport;
      transport = undefined;
      live = undefined;
      isStarted = false;
      return current;
    },
  };
}

/** What the session's nodes may do with the account's known state. */
const knownState = (
  { recordState, deviceState, forgetState }: DeviceStates,
  applyDeviceList: (devices: unknown) => void,
) => ({
  recordState,
  deviceState,
  forgetState,
  applyDeviceList,
});

export function createAccountSession(
  dependencies: SessionDependencies,
): AccountSession {
  const members = createMembers();
  const plan = dependencies.adapter.connectPlan(dependencies.account);
  const status = createStatusBoard(members, dependencies);
  const publishing = createPublishing(dependencies, {
    plan,
    members,
    transport: () => lifecycle.current(),
    serviceDown: status.serviceDown,
  });
  const { responder, availability, states } = publishing;
  const closing = createClosing(publishing.finish, dependencies.clock);
  // Kept for the session: a refusal on every reconnect is logged once.
  const othersRefused = createRefusalNote(dependencies.log);
  const lifecycle = createLifecycle(closing, (isLive) =>
    startTransport({
      ...dependencies,
      plan,
      members,
      ...status.links,
      ...responder,
      reportAvailability: publishing.announce,
      announcing: publishing.announcing,
      disconnected: publishing.disconnected,
      othersRefused,
      platform: publishing.platform,
      isLive,
    }),
  );

  function end(closed?: () => void): void {
    const current = lifecycle.retire();
    status.clear();
    closing.end(current, closed);
  }

  return {
    ...knownState(states, publishing.applyDeviceList),
    register(member) {
      members.add(member);
      // A node that registers again (same ID) must not open a second client.
      if (lifecycle.isStarted()) {
        status.show(member);
        availability.changed();
      } else {
        lifecycle.start();
      }
    },
    deregister(id) {
      if (!members.remove(id)) return;
      if (members.size === 0) end();
      else availability.changed();
    },
    acknowledge: publishing.acknowledge,
    publishState: publishing.publishState,
    reportState: publishing.reportState,
    close(closed) {
      // Connected, connecting or reconnecting: no client keeps running.
      end(closed);
    },
    terminate: closing.terminate,
  };
}
