import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DASHBOARD_SYNC_ENTITY_IDS, PRIMARY_DASHBOARD_ENTITY_IDS } from '../data/dashboardConfig';
import { CanDoBleClient } from './client';
import { parseDoorLockState } from './feedback';
import { MockBleTransport } from './mockTransport';
import {
  GATT_CHAR_AUTH_UUID,
  GATT_CHAR_CATALOG_UUID,
  GATT_CHAR_INFO_UUID,
  GATT_CHAR_PROV_UUID,
  GATT_CHAR_STATE_UUID,
  type ScannedCanDoDevice,
} from './protocol';
import { MemoryAppStateStore, MemoryCredentialStore } from './storage';

test('Full unprovisioned pair -> secure credential save -> reconnect auto-auth flow', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', latencyMs: 1 });
  const credStore = new MemoryCredentialStore();
  const appStore = new MemoryAppStateStore();
  const client = new CanDoBleClient(transport, credStore, appStore);

  const scanned: ScannedCanDoDevice[] = [];
  await client.scan((d) => scanned.push(d));
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0].advFlags?.unprovisioned, true);
  assert.equal(scanned[0].advFlags?.pairingOpen, true);

  // First connect: unauthenticated, pairing open
  const firstConn = await client.connect(scanned[0].bleDeviceId);
  assert.equal(firstConn.authenticated, false);
  assert.equal(firstConn.pairingOpen, true);
  assert.equal(firstConn.deviceInfo.unprov, true);

  // Enroll phone
  const cred = await client.pair('Test Pixel');
  assert.equal(cred.phoneId.length, 12);
  assert.equal(cred.keyHex.length, 64);
  assert.equal(client.isAuthenticated, true);

  const persisted = await credStore.get(firstConn.deviceInfo.id);
  assert.ok(persisted);
  assert.equal(persisted.phoneId, cred.phoneId);
  assert.equal(persisted.keyHex, cred.keyHex);

  // Disconnect and reconnect -> should automatically authenticate via HMAC-SHA256
  await client.disconnect();
  assert.equal(client.isConnected, false);

  const secondConn = await client.connect(scanned[0].bleDeviceId);
  assert.equal(secondConn.authenticated, true);
  assert.equal(secondConn.needsPairing, false);
  assert.equal(secondConn.phoneId, cred.phoneId);
  assert.equal(secondConn.deviceInfo.pairing, false);
});

test('pair() transparently reconnects after ESP32 5-second unauthenticated auth timeout', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', latencyMs: 1 });
  const credStore = new MemoryCredentialStore();
  const appStore = new MemoryAppStateStore();
  const client = new CanDoBleClient(transport, credStore, appStore);

  const conn = await client.connect(transport.getBleDeviceId());
  assert.equal(conn.authenticated, false);
  assert.equal(conn.pairingOpen, true);

  // Simulate ESP32 AUTH_TIMEOUT_MS=5000 disconnecting the idle unauthenticated link
  transport.simulateDisconnect();
  assert.equal(client.isConnected, false);

  // Tapping "Pair & Save Secure Key" should silently reconnect and enroll
  const cred = await client.pair('Delayed Phone');
  assert.equal(client.isConnected, true);
  assert.equal(client.isAuthenticated, true);
  assert.equal(cred.phoneName, 'Delayed Phone');
  assert.ok(await credStore.get(conn.deviceInfo.id));

  await client.disconnect();
});

test('Wi-Fi scan pagination and connect state transitions work at MTU 23 and MTU 247', async () => {
  for (const mtu of [247, 23]) {
    const transport = new MockBleTransport({ scenario: 'unprovisioned', mtu, latencyMs: 1 });
    const client = new CanDoBleClient(transport, new MemoryCredentialStore(), new MemoryAppStateStore());
    await client.connect(transport.getBleDeviceId());
    await client.pair('WiFi Tester');

    const aps = await client.scanWifi();
    assert.ok(aps.length >= 10, `Expected paginated AP list >= 10 at MTU=${mtu}`);
    assert.ok(aps[0].rssi >= aps[aps.length - 1].rssi, 'APs should be sorted by descending RSSI');

    // Failed password transition
    const failProgress: string[] = [];
    const failRes = await client.connectWifi('GarageMesh_5G', 'wrongpass', 80, (st) => {
      failProgress.push(st.state);
    });
    assert.equal(failRes.state, 'failed');
    assert.ok(failProgress.includes('connecting'));

    // Successful connection transition
    const okProgress: string[] = [];
    const okRes = await client.connectWifi('GarageMesh_5G', 'supersecret123', 80, (st) => {
      okProgress.push(st.state);
    });
    assert.equal(okRes.state, 'connected');
    assert.equal(okRes.ip, '192.168.1.42');
    assert.ok(okProgress.includes('connecting'));

    await client.disconnect();
  }
});

test('CATALOG_SUMMARY paginates on cold cache and hits catalog_not_modified on warm cache', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', mtu: 23, latencyMs: 1 });
  const appStore = new MemoryAppStateStore();
  const client = new CanDoBleClient(transport, new MemoryCredentialStore(), appStore);

  await client.connect(transport.getBleDeviceId());
  await client.pair('Catalog Tester');

  const cold = await client.syncCatalogSummary('dashboard');
  assert.equal(cold.fromCache, false);
  assert.ok(cold.entities.length >= 15);
  assert.equal(cold.version, '2026.12.14-r004');

  const warm = await client.syncCatalogSummary('dashboard');
  assert.equal(warm.fromCache, true);
  assert.equal(warm.entities.length, cold.entities.length);
  assert.equal(warm.version, cold.version);

  await client.disconnect();
});

test('Commands, state_sync, ping, and live EVENT_STATE notifications work end-to-end', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', latencyMs: 1 });
  const client = new CanDoBleClient(transport, new MemoryCredentialStore(), new MemoryAppStateStore());
  await client.connect(transport.getBleDeviceId());
  await client.pair('Dashboard Tester');

  const pong = await client.ping();
  assert.equal(pong.paak, 'near');
  assert.equal(typeof pong.rssi, 'number');

  const states = await client.syncState();
  assert.equal(states.bms_display_soc, '78.5%');
  assert.equal(states.door_locks, 'Locked / Lock');

  const received: Array<{ entity: string; value: string }> = [];
  client.onStateUpdate((entity, value) => {
    received.push({ entity, value });
  });

  const ack = await client.sendCommand('door_locks', 'Unlocked / Unlock');
  assert.equal(ack, true);

  // Wait briefly for simulated state push
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(client.currentStates.door_locks, 'Unlocked / Unlock');
  assert.ok(received.some((r) => r.entity === 'door_locks' && r.value === 'Unlocked / Unlock'));

  // Unsolicited live SoC update
  transport.emitStateUpdate('bms_display_soc', '82.0%');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(client.currentStates.bms_display_soc, '82.0%');

  await client.disconnect();
});

test('All primary mobile dashboard entity IDs exist in catalog/can_do_catalog.json', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const catalogPath = path.resolve(here, '../../../catalog/can_do_catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8')) as {
    vehicles: Array<{ id: string }>;
    commands: Array<{ id: string }>;
  };

  assert.ok(catalog.vehicles.length >= 10);
  const commandIds = new Set(catalog.commands.map((c) => c.id));
  for (const [key, entityId] of Object.entries(PRIMARY_DASHBOARD_ENTITY_IDS)) {
    assert.ok(
      commandIds.has(entityId),
      `Dashboard entity ${key} -> "${entityId}" missing from catalog/can_do_catalog.json`
    );
  }
});

test('Silent background reconnect authenticates via HMAC-SHA256 without subscribing to EVENT_STATE', async () => {
  const preEnrolled = {
    phoneId: '112233445566',
    keyHex: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
    name: 'Background Phone',
  };
  const transport = new MockBleTransport({
    scenario: 'paired',
    preEnrolledPhone: preEnrolled,
    latencyMs: 1,
  });
  const credStore = new MemoryCredentialStore();
  await credStore.set({
    deviceId: transport.getDeviceId(),
    bleDeviceId: transport.getBleDeviceId(),
    phoneId: preEnrolled.phoneId,
    keyHex: preEnrolled.keyHex,
    phoneName: preEnrolled.name,
    pairedAt: new Date().toISOString(),
  });
  const client = new CanDoBleClient(transport, credStore, new MemoryAppStateStore());

  // 1. Silent background reconnect: AUTH only, no EVENT_STATE subscription (keeps ESP32 in STANDBY_FAR)
  const bgConn = await client.connect(transport.getBleDeviceId(), { silentBackground: true });
  assert.equal(bgConn.authenticated, true);
  assert.equal(bgConn.interactive, false);
  assert.equal(client.isInteractive, false);
  assert.equal(transport.isSubscribed(GATT_CHAR_AUTH_UUID), true);
  assert.equal(transport.isSubscribed(GATT_CHAR_STATE_UUID), false);
  assert.equal(transport.isSubscribed(GATT_CHAR_PROV_UUID), false);
  assert.equal(transport.isSubscribed(GATT_CHAR_CATALOG_UUID), false);

  // 2. Upgrade to interactive when user opens app to foreground
  await client.upgradeToInteractive();
  assert.equal(client.isInteractive, true);
  assert.equal(transport.isSubscribed(GATT_CHAR_STATE_UUID), true);
  const pong = await client.ping();
  assert.equal(pong.paak, 'near');

  // 3. Downgrade back to Standby-Far when app returns to background
  await client.downgradeToStandby();
  assert.equal(client.isAuthenticated, true);
  assert.equal(client.isInteractive, false);
  assert.equal(transport.isSubscribed(GATT_CHAR_STATE_UUID), false);
  assert.equal(transport.isSubscribed(GATT_CHAR_PROV_UUID), false);
  assert.equal(transport.isSubscribed(GATT_CHAR_CATALOG_UUID), false);
  assert.equal(transport.isSubscribed(GATT_CHAR_AUTH_UUID), true);

  await client.disconnect();
});

test('setPaakConfig writes calibrated RSSI thresholds via PROVISION (set_paak) and updates ping states', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', latencyMs: 1 });
  const client = new CanDoBleClient(transport, new MemoryCredentialStore(), new MemoryAppStateStore());
  await client.connect(transport.getBleDeviceId());
  await client.pair('Calibrator');

  const updated = await client.setPaakConfig({
    paakEnabled: true,
    enterRssi: -60,
    exitRssi: -78,
    exitTimeoutS: 12,
  });
  assert.equal(updated.paakEnabled, true);
  assert.equal(updated.autoLock, true);
  assert.equal(updated.autoUnlock, false);
  assert.equal(updated.enterRssi, -60);
  assert.equal(updated.exitRssi, -78);
  assert.equal(updated.exitTimeoutS, 12);

  // Toggle autoLock / autoUnlock and assign a driver profile independently
  const toggled = await client.setPaakConfig({
    autoLock: false,
    autoUnlock: true,
    driverProfile: 'driver_1',
  });
  assert.equal(toggled.autoLock, false);
  assert.equal(toggled.autoUnlock, true);
  assert.equal(toggled.driverProfile, 'driver_1');
  assert.equal(toggled.paakEnabled, true);

  // Verify getPaakConfig reads back the persisted driver profile
  const fetched = await client.getPaakConfig();
  assert.equal(fetched.driverProfile, 'driver_1');
  assert.equal(fetched.autoUnlock, true);

  // Switch driver profile to driver_2
  const switched = await client.setPaakConfig({ driverProfile: 'driver_2' });
  assert.equal(switched.driverProfile, 'driver_2');

  transport.setSimulatedRssi(-56);
  assert.equal((await client.ping()).paak, 'near');

  transport.setSimulatedRssi(-68);
  assert.equal((await client.ping()).paak, 'far');

  transport.setSimulatedRssi(-84);
  assert.equal((await client.ping()).paak, 'away');

  // Disable PaaK toggle
  const disabled = await client.setPaakConfig({ paakEnabled: false });
  assert.equal(disabled.paakEnabled, false);

  await client.disconnect();
});

test('parseDoorLockState distinguishes locked, unlocked, and unknown values', () => {
  assert.equal(parseDoorLockState('Locked / Lock'), 'locked');
  assert.equal(parseDoorLockState('Unlocked / Unlock'), 'unlocked');
  assert.equal(parseDoorLockState('Lock Doors'), 'locked');
  assert.equal(parseDoorLockState('Unlock Doors'), 'unlocked');
  assert.equal(parseDoorLockState(''), null);
  assert.equal(parseDoorLockState('Idle'), null);
});

test('syncState(DASHBOARD_SYNC_ENTITY_IDS) chunks writes under BLE ATT MTU and auto-subscribes if needed', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', latencyMs: 1 });
  const writtenSizes: number[] = [];
  const origWrite = transport.write.bind(transport);
  transport.write = async (id, uuid, data) => {
    writtenSizes.push(data.byteLength);
    return origWrite(id, uuid, data);
  };

  const client = new CanDoBleClient(transport, new MemoryCredentialStore(), new MemoryAppStateStore());
  await client.connect(transport.getBleDeviceId());
  await client.pair('Batch Tester');
  await client.downgradeToStandby();
  assert.equal(client.isInteractive, false);

  writtenSizes.length = 0;
  const states = await client.syncState(DASHBOARD_SYNC_ENTITY_IDS);
  assert.equal(client.isInteractive, true);
  assert.equal(states.bms_display_soc, '78.5%');
  assert.equal(states.door_locks, 'Locked / Lock');
  assert.ok(writtenSizes.length >= 2, 'Expected multiple compact state_sync batches');
  for (const sz of writtenSizes) {
    assert.ok(sz <= 215, `Expected each state_sync write <= 215 bytes, got ${sz}`);
  }

  await client.disconnect();
});

test('intentional disconnect() suppresses native onDisconnect callback while unexpected drops still fire it', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', latencyMs: 1 });
  // Simulate @capacitor-community/bluetooth-le firing onDisconnect even on intentional BleClient.disconnect()
  let capturedOnDisconnect: (() => void) | undefined;
  const origConnect = transport.connect.bind(transport);
  const origDisconnect = transport.disconnect.bind(transport);
  transport.connect = async (id, onDisconnect) => {
    capturedOnDisconnect = onDisconnect;
    return origConnect(id, onDisconnect);
  };
  transport.disconnect = async (id) => {
    await origDisconnect(id);
    capturedOnDisconnect?.();
  };

  const client = new CanDoBleClient(transport, new MemoryCredentialStore(), new MemoryAppStateStore());
  let disconnectCount = 0;
  client.onDisconnect(() => {
    disconnectCount += 1;
  });

  await client.connect(transport.getBleDeviceId());
  await client.pair('Handoff Phone');

  // Intentional disconnect (e.g., background PaaK handoff) must NOT trigger onDisconnect / autoFallback
  await client.disconnect();
  assert.equal(disconnectCount, 0);

  // Reconnect and simulate a genuine out-of-range drop -> MUST trigger onDisconnect
  await client.connect(transport.getBleDeviceId());
  transport.simulateDisconnect();
  assert.equal(disconnectCount, 1);
});

test('connect() recovers from empty 0-byte DEVICE_INFO on paired devices and reports clear error when unpaired', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', latencyMs: 1 });
  const creds = new MemoryCredentialStore();
  const appStore = new MemoryAppStateStore();
  const client = new CanDoBleClient(transport, creds, appStore);

  // Pair first with healthy DEVICE_INFO
  await client.connect(transport.getBleDeviceId());
  const paired = await client.pair('Recovery Phone');
  await client.disconnect();

  // Now simulate firmware whose DEVICE_INFO exceeded NimBLE 256-byte cap and returned 0 bytes
  const origRead = transport.read.bind(transport);
  transport.read = async (bleId, charUuid) => {
    if (charUuid === GATT_CHAR_INFO_UUID) {
      return new Uint8Array(0);
    }
    return origRead(bleId, charUuid);
  };

  // Paired phone must recover via stored bleDeviceId credential and authenticate cleanly
  const client2 = new CanDoBleClient(transport, creds, appStore);
  const res = await client2.connect(transport.getBleDeviceId());
  assert.equal(res.authenticated, true);
  assert.equal(res.deviceInfo.id, paired.deviceId);
  await client2.disconnect();

  // Unpaired phone must get a clear diagnostic message instead of "Unexpected end of JSON input"
  const unpairedClient = new CanDoBleClient(transport, new MemoryCredentialStore(), new MemoryAppStateStore());
  await assert.rejects(
    () => unpairedClient.connect(transport.getBleDeviceId()),
    /empty or truncated \(0 bytes\)/i
  );
});

test('connect() and readDeviceInfo() surface configured 12V gate and cut-off settings over BLE', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', latencyMs: 1 });
  transport.set12vGateConfig({
    enabled: true,
    minGateVoltage: 11.7,
    lowVbatCutoffVolts: 11.1,
    vbat: 11.9,
  });
  const client = new CanDoBleClient(transport, new MemoryCredentialStore(), new MemoryAppStateStore());
  const conn = await client.connect(transport.getBleDeviceId());
  assert.equal(conn.deviceInfo.min_12v_gate_enabled, true);
  assert.equal(conn.deviceInfo.min_12v_gate_voltage, 11.7);
  assert.equal(conn.deviceInfo.low_vbat_cutoff_volts, 11.1);
  assert.equal(conn.deviceInfo.vbat, 11.9);

  // Device updates preference to disable 12V gate -> next readDeviceInfo reflects it
  transport.set12vGateConfig({ enabled: false });
  const refreshed = await client.readDeviceInfo();
  assert.equal(refreshed.min_12v_gate_enabled, false);
  assert.equal(refreshed.low_vbat_cutoff_volts, 0);
  await client.disconnect();
});

test('syncState() avoids per-entity onStateUpdate bursts by default while supporting opt-in and live updates', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', latencyMs: 1 });
  const client = new CanDoBleClient(transport, new MemoryCredentialStore(), new MemoryAppStateStore());
  await client.connect(transport.getBleDeviceId());
  await client.pair('Burst Guard Tester');

  const events: Array<{ entity: string; value: string }> = [];
  client.onStateUpdate((entity, value) => {
    events.push({ entity, value });
  });

  // Default bulk sync should return merged states without firing per-key onStateUpdate bursts
  const synced = await client.syncState(DASHBOARD_SYNC_ENTITY_IDS);
  assert.equal(synced.bms_display_soc, '78.5%');
  assert.equal(events.length, 0);

  // Explicit opt-in still emits per-entity callbacks when requested
  await client.syncState(['bms_display_soc', 'door_locks'], { notifyListeners: true });
  assert.ok(events.length >= 2);
  assert.ok(events.some((e) => e.entity === 'bms_display_soc'));

  // Live unsolicited EVENT_STATE notifications continue firing immediately
  events.length = 0;
  transport.emitStateUpdate('bms_display_soc', '81.0%');
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(events, [{ entity: 'bms_display_soc', value: '81.0%' }]);

  await client.disconnect();
});

