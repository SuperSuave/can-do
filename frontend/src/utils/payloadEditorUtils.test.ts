import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePayloadToTokens,
  formatPayloadForRawText,
  normalizeByteTokenOnBlur,
  tokensToPayloadString,
  normalizeRawTextForEmit,
  getPayloadSemanticSignature,
  normalizeCanIdOnBlur,
  commitNumericDraft,
} from './payloadEditorUtils';

test('parsePayloadToTokens parses ByteMap, hex object, D1:0x string, JSON, continuous hex, and space-separated strings', () => {
  assert.deepStrictEqual(parsePayloadToTokens(undefined), ['*', '*', '*', '*', '*', '*', '*', '*']);
  assert.deepStrictEqual(parsePayloadToTokens({ D1: '0x02', D6: '0xF8' }), [
    '0x02', '*', '*', '*', '*', '0xF8', '*', '*',
  ]);
  assert.deepStrictEqual(parsePayloadToTokens({ hex: '0x01020304' }), [
    '0x01', '0x02', '0x03', '0x04', '*', '*', '*', '*',
  ]);
  assert.deepStrictEqual(parsePayloadToTokens('D1:0x10 D4:0xFF'), [
    '0x10', '*', '*', '0xFF', '*', '*', '*', '*',
  ]);
  assert.deepStrictEqual(parsePayloadToTokens('{"D2":"0x05","D8":"0xAA"}'), [
    '*', '0x05', '*', '*', '*', '*', '*', '0xAA',
  ]);
  assert.deepStrictEqual(parsePayloadToTokens('00112233'), [
    '0x00', '0x11', '0x22', '0x33', '*', '*', '*', '*',
  ]);
  assert.deepStrictEqual(parsePayloadToTokens('* * * * * 0* * *'), [
    '*', '*', '*', '*', '*', '0*', '*', '*',
  ]);
});

test('formatPayloadForRawText converts ByteMaps to space-separated bytes instead of D1:0x strings', () => {
  assert.strictEqual(formatPayloadForRawText({ D1: '0x02', D3: '0x10' }), '0x02 * 0x10 * * * * *');
  assert.strictEqual(formatPayloadForRawText({}), '');
  assert.strictEqual(formatPayloadForRawText('* * 0x10 * * * * *'), '* * 0x10 * * * * *');
  assert.strictEqual(formatPayloadForRawText('D1:0x02 D2:0x01'), '0x02 0x01 * * * * * *');
});

test('normalizeByteTokenOnBlur normalizes hex bytes, wildcards, negated bytes, and placeholders cleanly', () => {
  assert.strictEqual(normalizeByteTokenOnBlur(''), '*');
  assert.strictEqual(normalizeByteTokenOnBlur('*'), '*');
  assert.strictEqual(normalizeByteTokenOnBlur('0'), '0x00');
  assert.strictEqual(normalizeByteTokenOnBlur('5'), '0x05');
  assert.strictEqual(normalizeByteTokenOnBlur('1f'), '0x1F');
  assert.strictEqual(normalizeByteTokenOnBlur('0x5'), '0x05');
  assert.strictEqual(normalizeByteTokenOnBlur('0x1f'), '0x1F');
  assert.strictEqual(normalizeByteTokenOnBlur('0*'), '0*');
  assert.strictEqual(normalizeByteTokenOnBlur('*a'), '*A');
  assert.strictEqual(normalizeByteTokenOnBlur('!00'), '!0x00');
  assert.strictEqual(normalizeByteTokenOnBlur('!0x5'), '!0x05');
  assert.strictEqual(normalizeByteTokenOnBlur('{VALUE}'), '{value}');
});

test('tokensToPayloadString and normalizeRawTextForEmit preserve partial typing without forcing 0x00', () => {
  assert.strictEqual(tokensToPayloadString(['0', '', '', '', '', '', '', '']), '0 * * * * * * *');
  assert.strictEqual(tokensToPayloadString(['0x', '', '', '', '', '', '', '']), '0x * * * * * * *');
  assert.strictEqual(tokensToPayloadString(['', '', '', '', '', '', '', '']), '* * * * * * * *');
  assert.strictEqual(normalizeRawTextForEmit('D1:0x02 D3:0x10'), '0x02 * 0x10 * * * * *');
  assert.strictEqual(normalizeRawTextForEmit('* * 0x10'), '* * 0x10');
});

test('getPayloadSemanticSignature matches raw string and its compiled ByteMap round-trip', () => {
  assert.strictEqual(
    getPayloadSemanticSignature('0 * * * * * * *'),
    getPayloadSemanticSignature({ D1: '0x00' })
  );
  assert.strictEqual(
    getPayloadSemanticSignature('0x1f * 05 * * * * *'),
    getPayloadSemanticSignature({ D1: '0x1F', D3: '0x05' })
  );
  assert.notStrictEqual(
    getPayloadSemanticSignature('* * * * * * * 0*'),
    getPayloadSemanticSignature('* * * * * * * 1*')
  );
});

test('normalizeCanIdOnBlur formats CAN IDs only on commit and allows clearing to undefined', () => {
  assert.strictEqual(normalizeCanIdOnBlur(''), undefined);
  assert.strictEqual(normalizeCanIdOnBlur('   '), undefined);
  assert.strictEqual(normalizeCanIdOnBlur('0x'), undefined);
  assert.strictEqual(normalizeCanIdOnBlur('4a2'), '0x4A2');
  assert.strictEqual(normalizeCanIdOnBlur('0x4a2'), '0x4A2');
});

test('commitNumericDraft handles decimals, negative numbers, empty fallback, and min/max clamping', () => {
  assert.strictEqual(commitNumericDraft('', { fallback: 20, min: 0, integer: true }), 20);
  assert.strictEqual(commitNumericDraft('-', { fallback: -65, integer: true }), -65);
  assert.strictEqual(commitNumericDraft('-75', { fallback: -65, integer: true }), -75);
  assert.strictEqual(commitNumericDraft('0.5', { fallback: 1, min: 0.01 }), 0.5);
  assert.strictEqual(commitNumericDraft('5', { fallback: 1000, min: 20, integer: true }), 20);
  assert.strictEqual(commitNumericDraft('500', { fallback: 1000, min: 20, integer: true }), 500);
  assert.strictEqual(commitNumericDraft('0', { fallback: 15, min: 0, integer: true }), 0);
});
