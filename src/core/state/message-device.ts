/**
 * The device a state node set to "Device from message" reports: the one
 * named in msg.endpointId, or msg._endpointId (set by the command node),
 * and only when it is on the account's device list. Pure: no I/O.
 */
import { canonicalEndpointId } from '../device-list-sync.js';

export type MessageDevice =
  /** A device on the list: its endpoint ID as the list spells it. */
  | {
      readonly kind: 'device';
      readonly endpointId: string;
      readonly name: string;
    }
  /** The message names no device, or not with an endpoint ID. */
  | { readonly kind: 'missing' }
  /** The account's device list has not loaded. */
  | { readonly kind: 'no-list'; readonly id: string }
  /** The device is not on the list. */
  | { readonly kind: 'not-listed'; readonly id: string };

interface ListedDevice {
  readonly endpointId?: unknown;
  readonly friendlyName?: unknown;
}

/** msg.endpointId, else msg._endpointId, as given. */
function namedId(message: Readonly<Record<string, unknown>>): unknown {
  return Object.hasOwn(message, 'endpointId')
    ? message.endpointId
    : message._endpointId;
}

/**
 * The message's device, read against the account's device list (the
 * shape GET /api/v1/devices answers with). "7", "007" and 7 are one
 * device, as the service reads them.
 */
export function messageDevice(
  message: Readonly<Record<string, unknown>>,
  devices: unknown,
): MessageDevice {
  const id = canonicalEndpointId(namedId(message));
  if (id === undefined) return { kind: 'missing' };
  if (!Array.isArray(devices)) return { kind: 'no-list', id };
  const found = (devices as unknown[]).find(
    (entry): entry is ListedDevice =>
      typeof entry === 'object' &&
      entry !== null &&
      canonicalEndpointId((entry as ListedDevice).endpointId) === id,
  );
  if (found === undefined) return { kind: 'not-listed', id };
  const endpointId = String(found.endpointId);
  return {
    kind: 'device',
    endpointId,
    name:
      typeof found.friendlyName === 'string' && found.friendlyName !== ''
        ? found.friendlyName
        : endpointId,
  };
}
