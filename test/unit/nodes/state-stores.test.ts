import { describe, expect, it } from 'vitest';

import { createStateStores } from '../../../src/nodes/state-stores.js';

const ACCOUNT = {
  mqttHost: 'mq.example',
  webApiHost: 'web.example',
  username: 'alice',
};

describe('createStateStores', () => {
  it('gives the same account node the same store after a deploy', () => {
    const stores = createStateStores();
    const before = stores.lease('conf', ACCOUNT);
    before.states.recordState('42', { brightness: 50 }, 1);
    before.release();
    const after = stores.lease('conf', ACCOUNT);
    expect(after.states.deviceState('42')?.brightness?.value).toBe(50);
  });

  it.each([
    ['username', { username: 'bob' }],
    ['MQTT host', { mqttHost: 'mq.other.example' }],
    ['Web API host', { webApiHost: 'web.other.example' }],
  ])('starts empty when the %s changes', (_label, change) => {
    const stores = createStateStores();
    stores.lease('conf', ACCOUNT).states.recordState('42', { power: 'ON' }, 1);
    const other = stores.lease('conf', { ...ACCOUNT, ...change });
    expect(other.states.deviceState('42')).toBeUndefined();
    // Back to the first account: its old values are gone too.
    expect(
      stores.lease('conf', ACCOUNT).states.deviceState('42'),
    ).toBeUndefined();
  });

  it('keeps one store per account node', () => {
    const stores = createStateStores();
    stores.lease('one', ACCOUNT).states.recordState('42', { power: 'ON' }, 1);
    expect(
      stores.lease('two', ACCOUNT).states.deviceState('42'),
    ).toBeUndefined();
    expect(
      stores.lease('one', ACCOUNT).states.deviceState('42')?.power?.value,
    ).toBe('ON');
  });

  it('drops the store of a removed account node', () => {
    const stores = createStateStores();
    stores.lease('conf', ACCOUNT).states.recordState('42', { power: 'ON' }, 1);
    stores.remove('conf');
    expect(
      stores.lease('conf', ACCOUNT).states.deviceState('42'),
    ).toBeUndefined();
  });

  it('ignores writes from a session that was retired', () => {
    const stores = createStateStores();
    const retired = stores.lease('conf', ACCOUNT);
    retired.release();
    const current = stores.lease('conf', ACCOUNT);
    retired.states.recordState('42', { power: 'OFF' }, 1);
    expect(current.states.deviceState('42')).toBeUndefined();
  });

  it('keeps the stats with the store: across a deploy, new for another account, gone when removed', () => {
    const stores = createStateStores({
      now: () => 0,
      after: () => () => undefined,
    });
    stores.lease('conf', ACCOUNT).stats.routed();
    expect(stores.lease('conf', ACCOUNT).stats.read().commands).toBe(1);
    expect(
      stores.lease('conf', { ...ACCOUNT, username: 'bob' }).stats.read()
        .commands,
    ).toBe(0);
    stores.lease('conf', ACCOUNT).stats.routed();
    stores.remove('conf');
    expect(stores.lease('conf', ACCOUNT).stats.read().commands).toBe(0);
  });
});
