import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REMOTE_ACCESS_SETTINGS,
  MemoryAppStateStore,
  sanitizeAutomationWorkspace,
  type RemoteAccessSettings,
} from '../ble/storage';
import {
  SOFTAP_BASE_URL,
  resolveMobileAutomationSync,
} from './automationTransport';

const baseRemote: RemoteAccessSettings = {
  ...DEFAULT_REMOTE_ACCESS_SETTINGS,
};

const configuredMqttRemote: RemoteAccessSettings = {
  ...DEFAULT_REMOTE_ACCESS_SETTINGS,
  enabled: true,
  mode: 'mqtt',
  deviceId: 'ev6_unit_1',
  mqttBrokerUrl: 'wss://broker.example.com:8884/mqtt',
  mqttUsername: 'cando_user',
  mqttTopicPrefix: 'my_prefix',
};

const configuredLanRemote: RemoteAccessSettings = {
  ...DEFAULT_REMOTE_ACCESS_SETTINGS,
  enabled: true,
  mode: 'lan',
  deviceId: 'ev6_unit_1',
  lanBaseUrl: 'http://192.168.1.42/',
};

test('resolveMobileAutomationSync selects LAN in LAN transport mode', () => {
  const res = resolveMobileAutomationSync({
    transportMode: 'lan',
    deviceInfo: { id: 'ev6_unit_1', wifi: true, ip: '192.168.1.42', mdns: '' },
    remoteSettings: configuredLanRemote,
  });
  assert.strictEqual(res.mode, 'lan');
  assert.strictEqual(res.activeChoice, 'lan');
  assert.strictEqual(res.lanBaseUrl, 'http://192.168.1.42');
  assert.strictEqual(res.mqttConfig, undefined);
});

test('resolveMobileAutomationSync selects MQTT with custom topicPrefix and password in MQTT mode', () => {
  const res = resolveMobileAutomationSync({
    transportMode: 'mqtt',
    deviceInfo: { id: 'ev6_unit_1', wifi: true, ip: '', mdns: '' },
    remoteSettings: configuredMqttRemote,
    mqttPassword: 'secret-password',
  });
  assert.strictEqual(res.mode, 'mqtt');
  assert.strictEqual(res.activeChoice, 'mqtt');
  assert.deepStrictEqual(res.mqttConfig, {
    wsUrl: 'wss://broker.example.com:8884/mqtt',
    deviceId: 'ev6_unit_1',
    username: 'cando_user',
    password: 'secret-password',
    topicPrefix: 'my_prefix',
  });
  assert.strictEqual(res.lanBaseUrl, undefined);
});

test('resolveMobileAutomationSync prefers LAN Wi-Fi when on BLE and device reports Wi-Fi IP', () => {
  const res = resolveMobileAutomationSync({
    transportMode: 'ble',
    deviceInfo: { id: 'ev6_unit_1', wifi: true, ip: '192.168.1.55', mdns: 'can-do' },
    remoteSettings: configuredMqttRemote,
    mqttPassword: 'pw',
  });
  assert.strictEqual(res.mode, 'lan');
  assert.strictEqual(res.activeChoice, 'lan');
  assert.strictEqual(res.lanBaseUrl, 'http://192.168.1.55');
  assert.deepStrictEqual(
    res.choices.map((c) => c.id),
    ['lan', 'mqtt', 'hotspot']
  );
});

test('resolveMobileAutomationSync falls back to MQTT when on BLE without Wi-Fi IP', () => {
  const res = resolveMobileAutomationSync({
    transportMode: 'ble',
    deviceInfo: { id: 'ev6_unit_1', wifi: false, ip: '', mdns: '' },
    remoteSettings: configuredMqttRemote,
    mqttPassword: 'pw',
  });
  assert.strictEqual(res.mode, 'mqtt');
  assert.strictEqual(res.activeChoice, 'mqtt');
  assert.strictEqual(res.mqttConfig?.deviceId, 'ev6_unit_1');
});

test('resolveMobileAutomationSync enters offline drafts when BLE-only with no Wi-Fi and no MQTT', () => {
  const res = resolveMobileAutomationSync({
    transportMode: 'ble',
    deviceInfo: { id: 'ev6_unit_1', wifi: false, ip: '', mdns: '' },
    remoteSettings: baseRemote,
  });
  assert.strictEqual(res.mode, 'offline');
  assert.strictEqual(res.activeChoice, 'offline');
  assert.strictEqual(res.lanBaseUrl, undefined);
  assert.strictEqual(res.mqttConfig, undefined);
  assert.deepStrictEqual(
    res.choices.map((c) => c.id),
    ['hotspot']
  );
});

test('resolveMobileAutomationSync honors explicit hotspot and manual mqtt/lan switches', () => {
  const hotspot = resolveMobileAutomationSync({
    transportMode: 'ble',
    deviceInfo: { id: 'ev6_unit_1', wifi: false, ip: '', mdns: '' },
    remoteSettings: baseRemote,
    preferredChoice: 'hotspot',
  });
  assert.strictEqual(hotspot.mode, 'lan');
  assert.strictEqual(hotspot.activeChoice, 'hotspot');
  assert.strictEqual(hotspot.lanBaseUrl, SOFTAP_BASE_URL);

  const manualMqtt = resolveMobileAutomationSync({
    transportMode: 'ble',
    deviceInfo: { id: 'ev6_unit_1', wifi: true, ip: '192.168.1.55', mdns: '' },
    remoteSettings: configuredMqttRemote,
    mqttPassword: 'pw',
    preferredChoice: 'mqtt',
  });
  assert.strictEqual(manualMqtt.mode, 'mqtt');
  assert.strictEqual(manualMqtt.activeChoice, 'mqtt');
});

test('MemoryAppStateStore persists and sanitizes per-device automation workspaces', async () => {
  const store = new MemoryAppStateStore();
  assert.strictEqual(await store.getAutomationWorkspace('dev_a'), null);

  await store.setAutomationWorkspace('dev_a', {
    rules: [
      {
        id: 'rule_1',
        name: 'Auto Lock',
        enabled: true,
        ha_expose: true,
        ha_icon: 'mdi:car-cog',
        exec_mode: 'one_shot',
        cooldown_ms: 0,
        triggers: [],
        conditions: [],
        actions: [],
      },
    ],
    settings: { timezone: 'America/Los_Angeles' },
    lastSyncedJson: '[]',
    updatedAtMs: 123456,
  });

  const loadedA = await store.getAutomationWorkspace('dev_a');
  assert.ok(loadedA);
  assert.strictEqual(loadedA.rules.length, 1);
  assert.strictEqual(loadedA.rules[0].name, 'Auto Lock');
  assert.strictEqual(loadedA.settings.timezone, 'America/Los_Angeles');
  assert.strictEqual(loadedA.lastSyncedJson, '[]');
  assert.strictEqual(await store.getAutomationWorkspace('dev_b'), null);

  assert.strictEqual(sanitizeAutomationWorkspace(null), null);
  assert.strictEqual(sanitizeAutomationWorkspace({ rules: 'bad' }), null);
});
