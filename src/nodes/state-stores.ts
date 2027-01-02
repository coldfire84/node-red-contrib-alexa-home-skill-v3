/**
 * Each account node's known device state and stats (the Devices
 * sidebar's counts), kept in Node-RED's memory outside the node, so a
 * deploy that recreates the account node (a full deploy, or a change to
 * the account) does not lose them. A store belongs to
 * one account node and one account: a change of MQTT host, Web API host
 * or username starts an empty store and new stats, so one account's values
 * never reach another. The password is not part of it: changing it keeps the state.
 * Each session gets a lease on the store (core/state/state-lease.ts). A
 * removed or disabled account node drops its store. Nothing is written to
 * disk: a restart starts empty.
 */
import { createHash } from 'node:crypto';

import {
  createDeviceStates,
  type DeviceStates,
} from '../core/state/device-state.js';
import { leaseStates, type StateLease } from '../core/state/state-lease.js';
import {
  createSessionStats,
  type SessionStats,
} from '../core/session/stats.js';
import type { Clock } from '../core/ports.js';

import { systemClock } from './system-clock.js';

/** The settings that say which account a store holds. */
interface StoreAccount {
  readonly mqttHost: unknown;
  readonly webApiHost: unknown;
  readonly username: unknown;
}

export interface StateStores {
  /**
   * A lease on the account node's store: the one it had, when the account
   * is the same, else a new empty one that replaces it, with the stats
   * that go with it.
   */
  lease(
    nodeId: string,
    account: StoreAccount,
  ): StateLease & { readonly stats: SessionStats };
  /** Drops the account node's store (the node was removed or disabled). */
  remove(nodeId: string): void;
}

/** A one-way digest of the account a store holds. */
const digest = ({ mqttHost, webApiHost, username }: StoreAccount): string =>
  createHash('sha256')
    .update(JSON.stringify([mqttHost, webApiHost, username]))
    .digest('hex');

export function createStateStores(clock: Clock = systemClock): StateStores {
  const stores = new Map<
    string,
    {
      readonly account: string;
      readonly store: DeviceStates;
      readonly stats: SessionStats;
    }
  >();
  return {
    lease(nodeId, account) {
      const key = digest(account);
      let entry = stores.get(nodeId);
      if (entry?.account !== key) {
        entry = {
          account: key,
          store: createDeviceStates(),
          stats: createSessionStats(clock),
        };
        stores.set(nodeId, entry);
      }
      return { ...leaseStates(entry.store), stats: entry.stats };
    },
    remove(nodeId) {
      stores.delete(nodeId);
    },
  };
}
