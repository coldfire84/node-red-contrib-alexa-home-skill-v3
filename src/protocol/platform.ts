/**
 * The service's availability: one retained message on
 * `availability/platform`, `{ "schema": 1, "status": "online", "since": … }`
 * once the service is ready, "offline" when it stops or is no longer ready,
 * and "offline" as its Last Will. Only the service publishes there; every
 * account may read it.
 *
 * No message, or an empty one (a cleared record), means the status is
 * unknown, which the add-in treats as online: only an explicit "offline"
 * makes it hold state. Fields it does not know are ignored. Pure: no I/O.
 */
import {
  AVAILABILITY_SCHEMA,
  PLATFORM_AVAILABILITY_MAX_PAYLOAD_BYTES,
  PLATFORM_STATUSES,
} from './constants.js';

type PlatformStatus = (typeof PLATFORM_STATUSES)[number];

export type PlatformReading =
  /** The status, or undefined for an empty payload (unknown). */
  | { readonly ok: true; readonly status: PlatformStatus | undefined }
  /** `problem` names the field and what it must be. */
  | { readonly ok: false; readonly problem: string };

const utf8 = new TextDecoder('utf-8');

const got = (value: unknown): string =>
  value === undefined ? 'nothing' : JSON.stringify(value);

const failure = (problem: string): PlatformReading => ({ ok: false, problem });

const isPlatformStatus = (value: unknown): value is PlatformStatus =>
  (PLATFORM_STATUSES as readonly unknown[]).includes(value);

/** The fields of the payload, or the first that breaks the format. */
function readFields(value: unknown): PlatformReading {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return failure(
      '/ must be a platform availability message: { schema, status: "online" | "offline", since? }',
    );
  }
  const { schema, status, since } = value as Readonly<Record<string, unknown>>;
  if (schema !== AVAILABILITY_SCHEMA) {
    return failure(
      `/schema must be ${String(AVAILABILITY_SCHEMA)} (the availability schema number); got ${got(schema)}`,
    );
  }
  if (!isPlatformStatus(status)) {
    return failure(
      `/status must be one of "online", "offline"; got ${got(status)}`,
    );
  }
  if (since !== undefined && (typeof since !== 'string' || since === '')) {
    return failure(
      `/since must be the time the status began (an ISO 8601 date and time); got ${got(since)}`,
    );
  }
  return { ok: true, status };
}

/**
 * Reads a service availability payload. The size is checked first: a
 * payload over the limit is never decoded or parsed.
 */
export function readPlatformAvailability(payload: Uint8Array): PlatformReading {
  if (payload.byteLength === 0) return { ok: true, status: undefined };
  if (payload.byteLength > PLATFORM_AVAILABILITY_MAX_PAYLOAD_BYTES) {
    return failure(
      `/ must be at most ${String(PLATFORM_AVAILABILITY_MAX_PAYLOAD_BYTES)} bytes`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(utf8.decode(payload));
  } catch {
    return failure('/ must be empty or JSON');
  }
  return readFields(value);
}
