/**
 * Errors at the add-in's entry points are reported with a code and never
 * escape: a failing publish or a bad input message. Admin requests:
 * test/unit/nodes/admin-routes.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  account,
  alexaDirective,
  commandNode,
  helper,
  loadFlow,
  out,
  stateNode,
  tick,
  useNodeRed,
} from './red.js';

useNodeRed();

const SETTLE_MS = 1600;
const coded = (code: string): unknown =>
  expect.objectContaining({
    message: expect.stringMatching(new RegExp(`^\\[${code}\\] `)) as unknown,
  });

describe('error policy', () => {
  it('reports a failed acknowledgement on the command node', async () => {
    const client = await loadFlow([account(), commandNode(), out()]);
    const error = vi.spyOn(helper.getNode('cmd'), 'error');
    vi.spyOn(client, 'publish').mockImplementation(() => {
      throw new Error('publish failed');
    });
    client.deliver('command/user/42', alexaDirective('TurnOn'));
    await tick();
    expect(error).toHaveBeenCalledWith(coded('command'));
  });

  it('reports a failed state report on the state node and keeps reporting', async () => {
    const client = await loadFlow([
      account(),
      commandNode(),
      stateNode(),
      out(),
    ]);
    const state = helper.getNode('state');
    const error = vi.spyOn(state, 'error');
    const publish = vi.spyOn(client, 'publish').mockImplementationOnce(() => {
      throw new Error('publish failed');
    });
    state.receive({ payload: { state: { power: 'ON' } } });
    await tick(SETTLE_MS);
    // The first change is sent at once, from the input handler.
    expect(error).toHaveBeenCalledWith(coded('input'), expect.anything());
    state.receive({ payload: { state: { power: 'OFF' } } });
    await tick(SETTLE_MS);
    expect(publish).toHaveBeenCalledTimes(2);
  }, 5000);

  it('reports a state input it cannot read with the message', async () => {
    await loadFlow([account(), commandNode(), stateNode(), out()]);
    const state = helper.getNode('state');
    const error = vi.spyOn(state, 'error');
    state.receive({ payload: { state: { power: 'ON' } } });
    state.receive({ payload: null });
    await tick();
    expect(error).toHaveBeenCalledWith(coded('input'), expect.anything());
  });
});
