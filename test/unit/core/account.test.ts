import { describe, expect, it } from 'vitest';

import { isMqttHost } from '../../../src/core/account.js';

describe('isMqttHost', () => {
  it.each(['mq.example', ' mq.example '])('accepts %j', (host) => {
    expect(isMqttHost(host)).toBe(true);
  });

  it.each([undefined, null, '', '   ', 8883])('refuses %j', (host) => {
    expect(isMqttHost(host)).toBe(false);
  });
});
