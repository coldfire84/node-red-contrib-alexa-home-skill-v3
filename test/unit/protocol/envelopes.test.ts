import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { UNSUPPORTED_REASON } from '../../../src/core/model.js';
import { MQTT_STATE_PROPERTIES } from '../../../src/protocol/constants.js';
import {
  decodeInbound,
  encodeAck,
  stateMessage,
} from '../../../src/protocol/envelopes.js';
import {
  validateResponseMessage,
  validateStateMessage,
} from '../../contract/messages.js';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const BYTE_ORDER_MARK = String.fromCodePoint(0xfe_ff);

describe('encodeAck', () => {
  it.each([true, false])(
    'success=%s matches the response contract',
    (success) => {
      const json = encodeAck({ messageId: 'm-1', endpointId: '42', success });
      expect(json).toBe(`{"messageId":"m-1","success":${String(success)}}`);
      expect(validateResponseMessage(JSON.parse(json))).toMatchObject({
        ok: true,
      });
    },
  );

  it('marks an automatic acknowledgement with auto: true, and matches the response contract', () => {
    const json = encodeAck({
      messageId: 'm-1',
      endpointId: '42',
      success: true,
      auto: true,
    });
    expect(json).toBe('{"messageId":"m-1","success":true,"auto":true}');
    expect(validateResponseMessage(JSON.parse(json))).toMatchObject({
      ok: true,
    });
  });

  it('adds the install ID and handledMs, and matches the response contract', () => {
    const json = encodeAck(
      { messageId: 'm-1', endpointId: '42', success: true },
      '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
      125,
    );
    expect(json).toBe(
      '{"messageId":"m-1","success":true,"installId":"0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908","handledMs":125}',
    );
    expect(validateResponseMessage(JSON.parse(json))).toMatchObject({
      ok: true,
    });
  });

  it('says why a failure was answered by the add-in, and matches the response contract', () => {
    const json = encodeAck(
      {
        messageId: 'm-1',
        endpointId: '42',
        success: false,
        reason: UNSUPPORTED_REASON,
      },
      '0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908',
      3,
    );
    expect(json).toBe(
      '{"messageId":"m-1","success":false,"reason":"unsupported","installId":"0f8e6a52-3c1d-4b7e-9a2f-5d4c3b2a1908","handledMs":3}',
    );
    expect(validateResponseMessage(JSON.parse(json))).toMatchObject({
      ok: true,
    });
  });

  it.each(['invalidValue', '', 7])(
    'the response contract refuses the reason %j',
    (reason) => {
      expect(
        validateResponseMessage({ messageId: 'm-1', success: false, reason }),
      ).toMatchObject({ ok: false });
    },
  );

  it.each([-1, 1.5, '125', null])(
    'the response contract refuses handledMs %j',
    (handledMs) => {
      expect(
        validateResponseMessage({ messageId: 'm-1', success: true, handledMs }),
      ).toMatchObject({ ok: false });
    },
  );
});

describe('stateMessage', () => {
  it('keeps the contract properties in the original order', () => {
    const state = Object.fromEntries(
      [...MQTT_STATE_PROPERTIES].reverse().map((key) => [key, key]),
    );
    const message = stateMessage('m-1', state);
    expect(Object.keys(message.payload.state)).toEqual([
      ...MQTT_STATE_PROPERTIES,
    ]);
  });

  it('drops unknown keys and undefined values when sent as JSON', () => {
    const message = stateMessage('m-1', {
      power: 'ON',
      brightness: undefined,
      colour: 'red',
    });
    expect(JSON.stringify(message)).toBe(
      '{"messageId":"m-1","payload":{"state":{"power":"ON"}}}',
    );
  });

  it('passes values through unchecked (the state node checks them)', () => {
    const message = stateMessage('m-1', { brightness: 'abc' });
    expect(message.payload.state).toMatchObject({ brightness: 'abc' });
  });

  it('a valid state matches the state contract', () => {
    const message = stateMessage('00000000-0000-4000-8000-000000000000', {
      power: 'ON',
      brightness: 80,
      mute: true,
    });
    expect(
      validateStateMessage(JSON.parse(JSON.stringify(message))),
    ).toMatchObject({ ok: true });
  });
});

describe('decodeInbound', () => {
  it('decodes a JSON object', () => {
    expect(decodeInbound(bytes('{"a":1}'))).toEqual({
      ok: true,
      value: { a: 1 },
    });
  });

  it('decodes a JSON array as an object, as before', () => {
    expect(decodeInbound(bytes('[1]'))).toEqual({ ok: true, value: [1] });
  });

  it.each(['null', '42', '"text"', 'true'])(
    'rejects %s as not an object',
    (text) => {
      expect(decodeInbound(bytes(text))).toEqual({
        ok: false,
        error: 'not-an-object',
      });
    },
  );

  it("reports malformed JSON with the parser's message", () => {
    let parserMessage = '';
    try {
      JSON.parse('not json');
    } catch (error) {
      parserMessage = (error as Error).message;
    }
    expect(decodeInbound(bytes('not json'))).toEqual({
      ok: false,
      error: 'malformed-json',
      detail: parserMessage,
    });
  });

  it('reads bytes like Buffer#toString(): a byte order mark stays', () => {
    const withBom = Buffer.from(BYTE_ORDER_MARK + '{"a":1}');
    expect(decodeInbound(withBom)).toMatchObject({
      ok: false,
      error: 'malformed-json',
    });
  });

  it('agrees with JSON.parse(buffer.toString()) and never throws', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.uint8Array(),
          fc.jsonValue().map((value) => bytes(JSON.stringify(value))),
        ),
        (payload) => {
          const result = decodeInbound(payload);
          let expected: unknown;
          try {
            expected = JSON.parse(Buffer.from(payload).toString());
          } catch {
            expect(result).toMatchObject({
              ok: false,
              error: 'malformed-json',
            });
            return;
          }
          expect(result.ok).toBe(
            expected !== null && typeof expected === 'object',
          );
        },
      ),
    );
  });
});
