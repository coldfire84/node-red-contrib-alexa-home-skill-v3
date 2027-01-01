/**
 * The nodes that use the account, and the routing of each inbound command
 * to the command nodes for its device.
 */
import type { Inbound, PlatformReport } from '../model.js';
import { guard } from '../errors.js';
import type { SeenCommands } from '../seen-commands.js';
import type { SessionMember, SessionDependencies } from './types.js';

/** Sorts strings the same way everywhere, whatever the locale. */
export const byCodeUnit = (left: string, right: string): number =>
  left < right ? -1 : Number(left > right);

/** String device IDs, sorted and without repeats. */
const listable = (devices: Iterable<unknown>): string[] =>
  [...new Set(devices)]
    .filter((device): device is string => typeof device === 'string')
    .sort(byCodeUnit);

/** The nodes of an account, and its command nodes by device. */
export function createMembers() {
  const members = new Map<string, SessionMember>();
  /** Command nodes by device, in the order they registered. */
  const routes = new Map<unknown, Map<string, SessionMember>>();

  function unroute(id: string): void {
    for (const [device, nodes] of routes) {
      nodes.delete(id);
      if (nodes.size === 0) routes.delete(device);
    }
  }

  return {
    get size() {
      return members.size;
    },
    all: () => members.values(),
    add(member: SessionMember): void {
      unroute(member.id);
      members.set(member.id, member);
      if (member.command) {
        const nodes =
          routes.get(member.device) ?? new Map<string, SessionMember>();
        nodes.set(member.id, member);
        routes.set(member.device, nodes);
      }
    },
    /** False when the node was not registered. */
    remove(id: string): boolean {
      unroute(id);
      return members.delete(id);
    },
    commandNodesFor: (endpointId: unknown) =>
      routes.get(endpointId)?.values() ?? [],
    /**
     * The devices with a command node here, sorted and without repeats.
     * Only string IDs count: commands name their device with a string, so
     * no other value is ever routed to.
     */
    devices: (): string[] => listable(routes.keys()),
    /**
     * The devices with any node here (command or state), sorted, leaving
     * out those whose node says they have left the device list.
     */
    allDevices: (): string[] =>
      listable(
        [...members.values()]
          .filter((member) => member.isListed?.() !== false)
          .map((member) => member.device),
      ),
  };
}

export type Members = ReturnType<typeof createMembers>;

export type CommandInbound = Extract<Inbound, { kind: 'command' }>;

/**
 * Routes a command to the command nodes for its device. A command that no
 * node supports is answered as failed at once, so Alexa or Google report
 * the failure instead of waiting for the timeout. A command for a device
 * without a command node here is left unanswered: another Node-RED
 * instance on the same account may own the device.
 */
/** How the session answers commands for the nodes. */
export interface Responder {
  /** Answers a command that no node supports as failed, saying why. */
  readonly fail: (inbound: CommandInbound) => void;
  /** Notes when a command for one of the nodes' devices arrived. */
  readonly received: (messageId: unknown, endpointId: unknown) => void;
  /** The command IDs taken so far, to ignore a repeat. */
  readonly seen: SeenCommands;
}

function routeCommand(
  inbound: CommandInbound,
  members: Members,
  {
    adapter,
    log,
    fail,
    received,
    seen,
  }: Pick<SessionDependencies, 'adapter' | 'log'> & Responder,
): void {
  const nodes = [...members.commandNodesFor(inbound.endpointId)];
  if (nodes.length === 0) {
    log.debug(
      `No command node for device ${String(inbound.endpointId)}: command not handled here`,
    );
    return;
  }
  // Recorded before any node acts on it; a repeat is dropped silently.
  if (inbound.commandId !== undefined && !seen.record(inbound.commandId)) {
    log.debug(
      `Command ${String(inbound.messageId)} for device ${String(inbound.endpointId)} already received: ignored`,
    );
    return;
  }
  received(inbound.messageId, inbound.endpointId);
  // Set inside the guarded callbacks below.
  const outcome = { isUnsupported: false };
  for (const member of nodes) {
    // Read for each node, as each node always has; one node's error
    // does not stop the others.
    const report =
      member.reportError ??
      ((error: Error) => {
        log.error(error);
      });
    guard('command', report, () => {
      const reading = adapter.readCommand(inbound.message);
      if (reading.kind === 'unsupported') outcome.isUnsupported = true;
      member.command?.(reading);
    })();
  }
  if (outcome.isUnsupported) fail(inbound);
}

/** Where the broker's answers about the service's availability go. */
export interface PlatformLink {
  /** The broker answered the subscription for the service's record. */
  readonly subscribed: (isGranted: boolean) => void;
  /** The record arrived. */
  readonly reported: (report: PlatformReport) => void;
}

/** What delivering a message needs. */
export type DeliveryServices = Pick<
  SessionDependencies,
  'adapter' | 'log' | 'devices'
> &
  Responder & { readonly platform: PlatformLink };

/** Logs and routes what a message means. */
export function deliver(
  inbound: Inbound,
  members: Members,
  services: DeliveryServices,
): void {
  const { log } = services;
  switch (inbound.kind) {
    case 'invalid': {
      log.warn(inbound.warning);
      break;
    }
    case 'ignored': {
      log.debug(inbound.detail);
      break;
    }
    case 'notice': {
      if (inbound.notice.severity === 'warn') log.warn(inbound.notice.message);
      else log.error(inbound.notice.message);
      break;
    }
    case 'devices-changed': {
      log.debug(
        inbound.revision === undefined
          ? "The service's device list revision was cleared"
          : `The service's device list is at revision ${String(inbound.revision)}`,
      );
      services.devices?.announced(inbound.revision);
      break;
    }
    case 'platform': {
      services.platform.reported(inbound.status);
      break;
    }
    default: {
      routeCommand(inbound, members, services);
    }
  }
}
