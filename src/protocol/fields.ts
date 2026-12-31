/**
 * Property access on decoded JSON, the way the original add-in read it:
 * no checks, so reading a field of a missing object throws a TypeError, as
 * it always has. Only the mappers in this folder use these.
 */

/** `value[key]`, for a value from JSON.parse. */
export function get(value: unknown, key: string): unknown {
  return (value as Readonly<Record<string, unknown>>)[key];
}

/** `value.hasOwnProperty(key)`, for a value from JSON.parse. */
export function has(value: unknown, key: string): boolean {
  return Object.hasOwn(value as object, key);
}

/** `value[key]` when value is an object that has key; never throws. */
export function read(value: unknown, key: string): unknown {
  return typeof value === 'object' &&
    value !== null &&
    Object.hasOwn(value, key)
    ? (value as Readonly<Record<string, unknown>>)[key]
    : undefined;
}

/** The fields a mapper adds to the command node's message, in order. */
export type CommandFields = Readonly<Record<string, unknown>>;
