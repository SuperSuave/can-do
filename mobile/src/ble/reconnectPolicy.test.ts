import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCachedDeviceInfo,
  connectBleWithRetry,
  shouldAutoResumeDashboard,
} from './reconnectPolicy';
import type { ConnectResult } from './client';
import type { DeviceInfo } from './protocol';

function makeConnectResult(overrides: Partial<ConnectResult> = {}): ConnectResult {
  const deviceInfo: DeviceInfo = {
    v: 1,
    fw: '2027.1.1-r003',
    cat_ver: '2027.1.1',
    id: 'can_do_a1b2',
    paired: true,
    pairing: false,
    unprov: false,
    wifi: true,
    ip: '192.168.1.50',
    mdns: 'cando.local',
    vbat: 13.4,
  };
  return {
    deviceInfo,
    authenticated: true,
    pairingOpen: false,
    needsPairing: false,
    interactive: true,
    ...overrides,
  };
}

test('shouldAutoResumeDashboard only auto-resumes native onboarded devices', () => {
  const target = { deviceId: 'can_do_a1b2', bleDeviceId: 'AA:BB:CC:DD:EE:FF' };
  assert.equal(
    shouldAutoResumeDashboard({
      isNative: true,
      bleTarget: target,
      onboardingCompletedDevices: ['can_do_a1b2'],
    }),
    true
  );
  assert.equal(
    shouldAutoResumeDashboard({
      isNative: false,
      bleTarget: target,
      onboardingCompletedDevices: ['can_do_a1b2'],
    }),
    false
  );
  assert.equal(
    shouldAutoResumeDashboard({
      isNative: true,
      bleTarget: target,
      onboardingCompletedDevices: [],
    }),
    false
  );
  assert.equal(
    shouldAutoResumeDashboard({
      isNative: true,
      bleTarget: null,
      onboardingCompletedDevices: ['can_do_a1b2'],
    }),
    false
  );
});

test('buildCachedDeviceInfo hydrates firmware and catalog version from snapshot and cache', () => {
  const info = buildCachedDeviceInfo({
    deviceId: 'can_do_a1b2',
    snapshot: {
      deviceId: 'can_do_a1b2',
      updatedAtMs: 1700000000000,
      states: { bms_display_soc: '78%' },
      firmware: '2027.1.1-r003',
      catalogVersion: '2027.1.0',
    },
    cachedCatalogVersion: '2027.1.1',
  });
  assert.equal(info.id, 'can_do_a1b2');
  assert.equal(info.fw, '2027.1.1-r003');
  assert.equal(info.cat_ver, '2027.1.1');
  assert.equal(info.paired, true);
  assert.equal(info.unprov, false);
});

test('connectBleWithRetry retries transient handoff failures and succeeds without scanning', async () => {
  const sleeps: number[] = [];
  let attempts = 0;
  let scanCalled = false;

  const outcome = await connectBleWithRetry({
    target: { deviceId: 'can_do_a1b2', bleDeviceId: 'AA:BB:CC:DD:EE:FF' },
    initialDelayMs: 250,
    retryDelaysMs: [500, 900],
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    initialize: async () => {},
    connect: async () => {
      attempts++;
      if (attempts < 3) throw new Error('GATT busy');
      return makeConnectResult();
    },
    findByScan: async () => {
      scanCalled = true;
      return 'AA:BB:CC:DD:EE:FF';
    },
  });

  assert.equal(outcome.status, 'connected');
  assert.equal(outcome.bleDeviceId, 'AA:BB:CC:DD:EE:FF');
  assert.equal(attempts, 3);
  assert.equal(scanCalled, false);
  assert.deepEqual(sleeps, [250, 500, 900]);
});

test('connectBleWithRetry falls back to targeted scan and connects to discovered BLE id', async () => {
  const connectedIds: string[] = [];
  const outcome = await connectBleWithRetry({
    target: { deviceId: 'can_do_a1b2', bleDeviceId: 'OLD-UUID' },
    retryDelaysMs: [100],
    scanFallbackTimeoutMs: 2_000,
    sleep: async () => {},
    initialize: async () => {},
    connect: async (bleId) => {
      connectedIds.push(bleId);
      if (bleId === 'OLD-UUID') throw new Error('Peripheral not cached');
      return makeConnectResult();
    },
    findByScan: async () => 'NEW-UUID',
  });

  assert.equal(outcome.status, 'connected');
  assert.equal(outcome.bleDeviceId, 'NEW-UUID');
  assert.deepEqual(connectedIds, ['OLD-UUID', 'OLD-UUID', 'NEW-UUID']);
});

test('connectBleWithRetry aborts promptly when cancelled mid-backoff', async () => {
  let cancelled = false;
  let attempts = 0;

  const outcome = await connectBleWithRetry({
    target: { deviceId: 'can_do_a1b2', bleDeviceId: 'AA:BB:CC:DD:EE:FF' },
    retryDelaysMs: [500, 900],
    isCancelled: () => cancelled,
    sleep: async () => {
      cancelled = true;
    },
    initialize: async () => {},
    connect: async () => {
      attempts++;
      throw new Error('GATT busy');
    },
  });

  assert.equal(outcome.status, 'cancelled');
  assert.equal(attempts, 1);
});

test('connectBleWithRetry returns failed when all direct and scan attempts fail', async () => {
  const outcome = await connectBleWithRetry({
    target: { deviceId: 'can_do_a1b2', bleDeviceId: 'AA:BB:CC:DD:EE:FF' },
    retryDelaysMs: [100],
    sleep: async () => {},
    initialize: async () => {},
    connect: async () => {
      throw new Error('Out of range');
    },
    findByScan: async () => null,
  });

  assert.equal(outcome.status, 'failed');
  assert.match(String(outcome.error), /Out of range/);
});
