import { describe, expect, it } from 'vitest';

import {
  decodeNotification,
  isDevicesRevision,
} from '../../../src/protocol/notifications.js';

const bytes = (value: unknown): Uint8Array =>
  new TextEncoder().encode(
    typeof value === 'string' ? value : JSON.stringify(value),
  );

const USER = 'alice';
const DEVICES = `notification/${USER}/system/devices`;
const ALERT = `notification/${USER}/user/42`;
const devicesChanged = (fields: Record<string, unknown> = {}) => ({
  schema: 1,
  type: 'devices.changed',
  revision: 7,
  time: '2026-12-01T10:00:00Z',
  ...fields,
});
const alert = (fields: Record<string, unknown> = {}) => ({
  schema: 1,
  severity: 'warn',
  message: 'Check the device',
  ...fields,
});
const ignoredOn = (topic: string, reason: string) => [
  { kind: 'ignored', detail: `Ignoring a notification on ${topic}: ${reason}` },
];
const notice = (message: string, severity = 'warn') => [
  { kind: 'notice', notice: { severity, message } },
];

describe('decodeNotification', () => {
  it('reads the device list revision', () => {
    expect(decodeNotification(DEVICES, bytes(devicesChanged()), USER)).toEqual([
      { kind: 'devices-changed', revision: 7 },
    ]);
  });

  it('reads revision 0 and the largest safe integer', () => {
    for (const revision of [0, Number.MAX_SAFE_INTEGER]) {
      expect(
        decodeNotification(DEVICES, bytes(devicesChanged({ revision })), USER),
      ).toEqual([{ kind: 'devices-changed', revision }]);
    }
  });

  it('reads an empty payload on system/devices as a cleared revision', () => {
    expect(decodeNotification(DEVICES, new Uint8Array(), USER)).toEqual([
      { kind: 'devices-changed', revision: undefined },
    ]);
  });

  it.each([
    ['user', ALERT],
    ['another system name', `notification/${USER}/system/other`],
  ])('ignores an empty payload on %s', (_label, topic) => {
    expect(decodeNotification(topic, new Uint8Array(), USER)).toEqual(
      ignoredOn(topic, 'the payload is empty (a cleared message)'),
    );
  });

  it('shows a user alert, with or without a code', () => {
    for (const fields of [{}, { code: 'state.unknownDevice' }]) {
      expect(decodeNotification(ALERT, bytes(alert(fields)), USER)).toEqual(
        notice('Check the device'),
      );
    }
    expect(
      decodeNotification(ALERT, bytes(alert({ severity: 'error' })), USER),
    ).toEqual(notice('Check the device', 'error'));
  });

  it('accepts a code of exactly the longest length', () => {
    const code = 'c'.repeat(64);
    expect(decodeNotification(ALERT, bytes(alert({ code })), USER)).toEqual(
      notice('Check the device'),
    );
  });

  it.each([
    ['notification/alice/user', 'has 3 levels, not 4: notification/alice/user'],
    [
      'notification/alice/user/42/x',
      'has 5 levels, not 4: notification/alice/user/42/x',
    ],
    [
      'notification//user/42',
      'has an empty or unsafe level: notification//user/42',
    ],
    [
      'notification/alice/user/',
      'has an empty or unsafe level: notification/alice/user/',
    ],
    [
      'notification/al+ce/user/42',
      'has an empty or unsafe level: notification/al+ce/user/42',
    ],
    [
      'notification/alice/user/4#',
      'has an empty or unsafe level: notification/alice/user/4#',
    ],
    [
      'notification/alice/other/42',
      'has a kind this version does not know: notification/alice/other/42',
    ],
    [
      'message/alice/user/42',
      'is not a notification topic: message/alice/user/42',
    ],
  ])('ignores the topic %s', (topic, problem) => {
    expect(decodeNotification(topic, bytes(alert()), USER)).toEqual(
      ignoredOn(topic, `the topic ${problem}`),
    );
  });

  it("ignores another account's notification", () => {
    const topic = 'notification/bob/user/42';
    for (const username of [USER, undefined]) {
      expect(decodeNotification(topic, bytes(alert()), username)).toEqual(
        ignoredOn(topic, `the topic is for another account: ${topic}`),
      );
    }
  });

  it('reads a payload at the size limit and ignores a larger one', () => {
    const base = JSON.stringify(alert());
    const atLimit = base.replace('{', `{${' '.repeat(8192 - base.length)}`);
    expect(atLimit).toHaveLength(8192);
    expect(decodeNotification(ALERT, bytes(atLimit), USER)).toEqual(
      notice('Check the device'),
    );
    expect(decodeNotification(ALERT, bytes(` ${atLimit}`), USER)).toEqual(
      ignoredOn(ALERT, 'the payload has 8193 bytes, more than 8192'),
    );
  });

  it.each([
    ['not JSON', '{', 'the payload is not JSON'],
    ['an array', '[1]', 'the payload is not a JSON object'],
    ['null', 'null', 'the payload is not a JSON object'],
    ['a number', '1', 'the payload is not a JSON object'],
  ])('ignores a payload that is %s', (_label, payload, reason) => {
    expect(decodeNotification(ALERT, bytes(payload), USER)).toEqual(
      ignoredOn(ALERT, reason),
    );
  });

  it.each([
    [{ schema: undefined }, 'the payload has no schema number'],
    [{ schema: '1' }, 'the payload has no schema number'],
    [{ schema: 1.5 }, 'the payload has no schema number'],
    [{ schema: 0 }, 'the payload has no schema number'],
    [{ schema: 2 }, 'schema 2 is newer than this version reads (1)'],
  ])('ignores the schema in %j', (fields, reason) => {
    expect(decodeNotification(ALERT, bytes(alert(fields)), USER)).toEqual(
      ignoredOn(ALERT, reason),
    );
  });

  it.each([
    [{ severity: 'info' }, '/severity must be "warn" or "error"; got "info"'],
    [
      { severity: undefined },
      '/severity must be "warn" or "error"; got nothing',
    ],
    [{ message: 5 }, '/message must be a string; got 5'],
    [{ code: '' }, '/code must be a string of 1 to 64 characters; got ""'],
    [{ code: 7 }, '/code must be a string of 1 to 64 characters; got 7'],
    [
      { code: 'c'.repeat(65) },
      `/code must be a string of 1 to 64 characters; got "${'c'.repeat(65)}"`,
    ],
  ])('ignores an alert with %j', (fields, reason) => {
    expect(decodeNotification(ALERT, bytes(alert(fields)), USER)).toEqual(
      ignoredOn(ALERT, reason),
    );
  });

  it('ignores an alert that is empty once cleaned', () => {
    expect(
      decodeNotification(
        ALERT,
        bytes(alert({ message: ' \u{200B}\n ' })),
        USER,
      ),
    ).toEqual([
      { kind: 'ignored', detail: `Ignoring an empty alert on ${ALERT}` },
    ]);
  });

  it.each([
    [
      'another system name',
      `notification/${USER}/system/other`,
      devicesChanged(),
      'system notification "other" is not one this version reads',
    ],
    [
      'another type',
      DEVICES,
      devicesChanged({ type: 'devices.removed' }),
      'system notification type "devices.removed" is not one this version reads',
    ],
    [
      'a negative revision',
      DEVICES,
      devicesChanged({ revision: -1 }),
      '/revision must be a whole number from 0 (a safe integer); got -1',
    ],
    [
      'a fractional revision',
      DEVICES,
      devicesChanged({ revision: 1.5 }),
      '/revision must be a whole number from 0 (a safe integer); got 1.5',
    ],
    [
      'a revision as text',
      DEVICES,
      devicesChanged({ revision: '7' }),
      '/revision must be a whole number from 0 (a safe integer); got "7"',
    ],
    [
      'no time',
      DEVICES,
      devicesChanged({ time: undefined }),
      '/time must be a non-empty string; got nothing',
    ],
    [
      'an empty time',
      DEVICES,
      devicesChanged({ time: '' }),
      '/time must be a non-empty string; got ""',
    ],
    [
      'a time that is a number',
      DEVICES,
      devicesChanged({ time: 5 }),
      '/time must be a non-empty string; got 5',
    ],
  ])(
    'ignores a system notification with %s',
    (_label, topic, payload, reason) => {
      expect(decodeNotification(topic, bytes(payload), USER)).toEqual(
        ignoredOn(topic, reason),
      );
    },
  );

  it('cleans the text of an alert and the topic in a log line', () => {
    expect(
      decodeNotification(
        ALERT,
        bytes(alert({ message: '  a\u{202E}b\r\nc\u{2028}d  ' })),
        USER,
      ),
    ).toEqual(notice('ab c d'));
    const topic = 'notification/alice/other/\u{202E}42';
    expect(decodeNotification(topic, bytes(alert()), USER)).toEqual(
      ignoredOn(
        'notification/alice/other/42',
        'the topic has a kind this version does not know: notification/alice/other/42',
      ),
    );
  });

  it('caps a long alert at 1000 characters', () => {
    const exact = 'x'.repeat(1000);
    expect(
      decodeNotification(ALERT, bytes(alert({ message: exact })), USER),
    ).toEqual(notice(exact));
    expect(
      decodeNotification(ALERT, bytes(alert({ message: `${exact}y` })), USER),
    ).toEqual(notice(`${'x'.repeat(999)}…`));
  });
});

describe('isDevicesRevision', () => {
  it.each([0, 1, Number.MAX_SAFE_INTEGER])('accepts %d', (value) => {
    expect(isDevicesRevision(value)).toBe(true);
  });

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, '1', null])(
    'refuses %j',
    (value) => {
      expect(isDevicesRevision(value)).toBe(false);
    },
  );
});
