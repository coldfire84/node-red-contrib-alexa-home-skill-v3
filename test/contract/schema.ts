/**
 * A small schema checker for the contract tests: each check returns the
 * problems it finds as `<JSON pointer> <message>`, an empty list when the
 * value fits. Test-only: the add-in checks what it reads by hand.
 */
export type Check = (value: unknown, path: string) => string[];

const at = (path: string): string => (path === '' ? '/' : path);
const got = (value: unknown): string =>
  value === undefined ? 'nothing' : JSON.stringify(value);
const fail = (path: string, expected: string, value: unknown): string[] => [
  `${at(path)} must be ${expected}; got ${got(value)}`,
];

export const text: Check = (value, path) =>
  typeof value === 'string' ? [] : fail(path, 'a string', value);

export const nonEmptyText: Check = (value, path) =>
  typeof value === 'string' && value !== ''
    ? []
    : fail(path, 'a non-empty string', value);

export const flag: Check = (value, path) =>
  typeof value === 'boolean' ? [] : fail(path, 'true or false', value);

export const anyNumber: Check = (value, path) =>
  typeof value === 'number' && Number.isFinite(value)
    ? []
    : fail(path, 'a number', value);

/** A whole number from 0 (a safe integer). */
export const wholeNumber: Check = (value, path) =>
  Number.isSafeInteger(value) && (value as number) >= 0
    ? []
    : fail(path, 'a whole number from 0', value);

export const numberIn =
  (min: number, max: number): Check =>
  (value, path) =>
    typeof value === 'number' && value >= min && value <= max
      ? []
      : fail(path, `a number from ${String(min)} to ${String(max)}`, value);

export const numberUpTo =
  (max: number): Check =>
  (value, path) =>
    typeof value === 'number' && Number.isFinite(value) && value <= max
      ? []
      : fail(path, `a number up to ${String(max)}`, value);

export const oneOf =
  (allowed: readonly unknown[]): Check =>
  (value, path) =>
    allowed.includes(value)
      ? []
      : fail(path, `one of ${allowed.map(got).join(', ')}`, value);

export const matching =
  (pattern: RegExp, description: string): Check =>
  (value, path) =>
    typeof value === 'string' && pattern.test(value)
      ? []
      : fail(path, description, value);

/** A field that may be left out (but not set to undefined in JSON). */
export interface Optional {
  readonly optional: Check;
}
export const optional = (check: Check): Optional => ({ optional: check });

type Shape = Readonly<Record<string, Check | Optional>>;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * An object with these fields. Closed: other keys are problems; open: other
 * keys are allowed (fields a reader ignores).
 */
export const object =
  (shape: Shape, { closed = false } = {}): Check =>
  (value, path) => {
    if (!isRecord(value)) return fail(path, 'an object', value);
    const problems: string[] = [];
    for (const [key, rule] of Object.entries(shape)) {
      const field = value[key];
      const isOptional = typeof rule !== 'function';
      if (field === undefined && isOptional) continue;
      const check = isOptional ? rule.optional : rule;
      problems.push(...check(field, `${path}/${key}`));
    }
    if (closed) {
      for (const key of Object.keys(value)) {
        if (!(key in shape)) problems.push(`${path}/${key} is not expected`);
      }
    }
    return problems;
  };

export const arrayOf =
  (
    item: Check,
    { min = 0, max = Number.POSITIVE_INFINITY, unique = false } = {},
  ): Check =>
  (value, path) => {
    if (!Array.isArray(value)) return fail(path, 'a list', value);
    if (value.length < min || value.length > max) {
      return fail(
        path,
        `a list of ${String(min)} to ${String(max)} items`,
        value.length,
      );
    }
    if (unique && new Set(value).size !== value.length) {
      return [`${at(path)} must not repeat an item`];
    }
    return value.flatMap((entry, index) =>
      item(entry, `${path}/${String(index)}`),
    );
  };

/** A string-to-string map, as an Alexa cookie is. */
export const stringMap: Check = (value, path) =>
  isRecord(value)
    ? Object.entries(value).flatMap(([key, entry]) =>
        text(entry, `${path}/${key}`),
      )
    : fail(path, 'an object of strings', value);
