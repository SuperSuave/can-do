import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRemoteCommandTopic,
  loadRemoteMqttConfig,
  normalizeRemoteDeviceId,
  normalizeRemoteMqttWsUrl,
  parseRemoteMqttStatusInfo,
  parseRemoteMqttTopic,
  REMOTE_MQTT_STORAGE_KEY,
  saveRemoteMqttConfig,
} from './remoteMqtt.js';

afterEach(() => {
  delete (globalThis as any).localStorage;
});

test('normalizeRemoteMqttWsUrl accepts wss:// and rejects ws:// on https:', () => {
  const ok = normalizeRemoteMqttWsUrl('wss://cluster.hivemq.cloud:8884/mqtt', 'https:');
  assert.deepStrictEqual(ok, { ok: true, url: 'wss://cluster.hivemq.cloud:8884/mqtt' });

  const blocked = normalizeRemoteMqttWsUrl('ws://192.168.1.10:9001', 'https:');
  assert.strictEqual(blocked.ok, false);

  const localWs = normalizeRemoteMqttWsUrl('ws://192.168.1.10:9001', 'http:');
  assert.strictEqual(localWs.ok, true);

  const badProto = normalizeRemoteMqttWsUrl('mqtts://cluster.hivemq.cloud:8883', 'https:');
  assert.strictEqual(badProto.ok, false);
});

test('parseRemoteMqttTopic parses status and entity states while skipping raw hex CAN IDs', () => {
  assert.deepStrictEqual(
    parseRemoteMqttTopic('cando/can-do-9560/status', 'can-do-9560'),
    { kind: 'status' }
  );
  assert.deepStrictEqual(
    parseRemoteMqttTopic('cando/can-do-9560/status/info', 'can-do-9560'),
    { kind: 'status_info' }
  );
  assert.deepStrictEqual(
    parseRemoteMqttTopic('cando/can-do-9560/state/door_locks', 'can-do-9560'),
    { kind: 'state', entity: 'door_locks' }
  );
  assert.strictEqual(
    parseRemoteMqttTopic('cando/can-do-9560/state/0x1BB', 'can-do-9560'),
    null
  );
  assert.strictEqual(
    parseRemoteMqttTopic('cando/other-device/state/door_locks', 'can-do-9560'),
    null
  );
});

test('buildRemoteCommandTopic builds exact firmware /set topic', () => {
  assert.strictEqual(normalizeRemoteDeviceId(' /can-do-9560/ '), 'can-do-9560');
  assert.strictEqual(
    buildRemoteCommandTopic('can-do-9560', 'door_locks'),
    'cando/can-do-9560/set/door_locks'
  );
  assert.strictEqual(
    buildRemoteCommandTopic('can-do-9560', 'remote_climate_start'),
    'cando/can-do-9560/set/remote_climate_start'
  );
});

test('saveRemoteMqttConfig and loadRemoteMqttConfig round-trip via localStorage', () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  };

  saveRemoteMqttConfig({
    wsUrl: 'wss://example.hivemq.cloud:8884/mqtt',
    deviceId: 'can-do-9560',
    user: 'car',
    pass: 'secret',
    autoConnect: true,
  });

  assert.ok(store.has(REMOTE_MQTT_STORAGE_KEY));
  assert.deepStrictEqual(loadRemoteMqttConfig(), {
    wsUrl: 'wss://example.hivemq.cloud:8884/mqtt',
    deviceId: 'can-do-9560',
    user: 'car',
    pass: 'secret',
    autoConnect: true,
  });
});

test('parseRemoteMqttStatusInfo parses MITM M-CAN + Relay I-CAN status/info payloads', () => {
  const parsed = parseRemoteMqttStatusInfo(
    JSON.stringify({
      fw: '2026.12.27-r003',
      cat_ver: '2026.12.27-r003',
      can0: 'm_can',
      can1: 'm_can',
      mitm_bridge_enabled: true,
      remote_buses: { i_can: { relay_id: 'AABBCCDDEEFF', port: 0 } },
    })
  );
  assert.ok(parsed);
  assert.equal(parsed.can0, 'm_can');
  assert.equal(parsed.can1, 'm_can');
  assert.equal(parsed.mitm_bridge_enabled, true);
  assert.deepEqual(parsed.remote_buses, { i_can: { relay_id: 'aabbccddeeff', port: 0 } });

  const cleared = parseRemoteMqttStatusInfo(
    JSON.stringify({ can0: 'm_can', can1: 'none', mitm_bridge_enabled: false, remote_buses: {} })
  );
  assert.ok(cleared);
  assert.equal(cleared.mitm_bridge_enabled, false);
  assert.deepEqual(cleared.remote_buses, {});

  assert.equal(parseRemoteMqttStatusInfo('not json'), null);
});
