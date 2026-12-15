import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  ADV_FLAG_AWAKE,
  ADV_FLAG_PAIRING,
  ADV_FLAG_UNPROV,
  ADV_FLAG_WIFI,
  CHUNK_FLAG_END,
  CHUNK_FLAG_START,
  FramedNotificationReassembler,
  computeAuthMac,
  decodeFramedJson,
  encodeFramedChunks,
  parseAdvFlags,
  utf8Encode,
} from './protocol';

test('computeAuthMac matches Python firmware HMAC-SHA256 test vector', async () => {
  const keyHex = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
  const nonceHex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

  const mac = await computeAuthMac(keyHex, nonceHex);
  const expected = crypto
    .createHmac('sha256', Buffer.from(keyHex, 'hex'))
    .update(Buffer.from(nonceHex, 'hex'))
    .digest('hex');

  assert.equal(mac.length, 64);
  assert.equal(mac, expected);
});

test('computeAuthMac rejects invalid key or nonce lengths', async () => {
  await assert.rejects(() => computeAuthMac('abcd', '00'.repeat(16)));
  await assert.rejects(() => computeAuthMac('00'.repeat(32), 'abcd'));
});

test('FramedNotificationReassembler single-packet roundtrip at MTU 247', () => {
  const msg = { t: 'ack', id: 7, ok: true };
  const raw = utf8Encode(JSON.stringify(msg));
  const chunks = encodeFramedChunks(raw, 1, 247);

  assert.equal(chunks.length, 1);
  assert.equal(chunks[0][0], 1);
  assert.equal(chunks[0][1], CHUNK_FLAG_START | CHUNK_FLAG_END);

  const reasm = new FramedNotificationReassembler();
  const out = reasm.feed(chunks[0]);
  assert.ok(out);
  assert.deepEqual(decodeFramedJson(out), msg);
});

test('FramedNotificationReassembler multi-packet roundtrip at default MTU 23', () => {
  const states: Record<string, string> = {};
  for (let i = 0; i < 12; i++) {
    states[`entity_${i}`] = `value_${i}`;
  }
  const msg = { t: 'sync', id: 2, states };
  const raw = utf8Encode(JSON.stringify(msg));
  const chunks = encodeFramedChunks(raw, 42, 23);

  assert.ok(chunks.length > 3);
  assert.equal(chunks[0][1], CHUNK_FLAG_START);
  assert.equal(chunks[1][1], 0x00);
  assert.equal(chunks[chunks.length - 1][1], CHUNK_FLAG_END);

  const reasm = new FramedNotificationReassembler();
  let result: Uint8Array | null = null;
  for (const ch of chunks) {
    result = reasm.feed(ch);
  }
  assert.ok(result);
  assert.deepEqual(decodeFramedJson(result), msg);
});

test('FramedNotificationReassembler rejects out-of-order continuation and recovers on next START', () => {
  const reasm = new FramedNotificationReassembler();
  const start = new Uint8Array([5, CHUNK_FLAG_START, ...utf8Encode('{"t":"sync"')]);
  assert.equal(reasm.feed(start), null);

  const wrongSeq = new Uint8Array([6, CHUNK_FLAG_END, ...utf8Encode('}')]);
  assert.throws(() => reasm.feed(wrongSeq), /Unexpected continuation chunk/);

  // Should recover cleanly on next valid START|END packet
  const valid = encodeFramedChunks(utf8Encode('{"t":"ack","id":9,"ok":true}'), 7, 247)[0];
  const recovered = reasm.feed(valid);
  assert.ok(recovered);
  assert.deepEqual(decodeFramedJson(recovered), { t: 'ack', id: 9, ok: true });
});

test('parseAdvFlags handles both 4-byte prefixed and 2-byte stripped manufacturer payloads', () => {
  const flagsByte = ADV_FLAG_UNPROV | ADV_FLAG_PAIRING | ADV_FLAG_AWAKE;
  const full = parseAdvFlags(new Uint8Array([0xff, 0xff, 1, flagsByte]));
  const stripped = parseAdvFlags(new Uint8Array([1, flagsByte]));

  for (const parsed of [full, stripped]) {
    assert.ok(parsed);
    assert.equal(parsed.protoVer, 1);
    assert.equal(parsed.unprovisioned, true);
    assert.equal(parsed.pairingOpen, true);
    assert.equal(parsed.wifiConnected, false);
    assert.equal(parsed.vehicleAwake, true);
  }

  const wifiOnly = parseAdvFlags(new Uint8Array([1, ADV_FLAG_WIFI]));
  assert.ok(wifiOnly);
  assert.equal(wifiOnly.wifiConnected, true);
  assert.equal(wifiOnly.unprovisioned, false);
});
