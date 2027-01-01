import assert from 'node:assert/strict';
import test from 'node:test';
import { describeBackgroundServiceStatus } from './backgroundStatus';
import {
  buildHealthReport,
  formatHealthReportText,
  type HealthReportInput,
} from './healthReport';

const BASE_NOW = 1_700_000_000_000;

function baseInput(overrides: Partial<HealthReportInput> = {}): HealthReportInput {
  return {
    transportMode: 'ble',
    transportConnected: true,
    blePing: { rssi: -62, paak: 'near' },
    disconnected: false,
    bgStatus: {
      supported: true,
      running: true,
      connected: true,
      authenticated: true,
      ignoringBatteryOptimizations: true,
      platform: 'android',
    },
    paakEnabled: true,
    paakDriverProfile: 'driver_1',
    quickAccessPlatform: 'android',
    notificationAccessGranted: true,
    remoteReady: true,
    remoteMode: 'lan',
    remoteStatus: { connected: false, deviceOnline: false, error: null },
    firmware: '2026.12.22-r001',
    catalogVersion: '2026.12.22',
    wifi: true,
    ip: '192.168.1.42',
    can0: 'm_can',
    can1: 'i_can',
    lastUpdatedAtMs: BASE_NOW - 30_000,
    nowMs: BASE_NOW,
    ...overrides,
  };
}

test('buildHealthReport passes when everything is healthy', () => {
  const report = buildHealthReport(baseInput());
  assert.equal(report.overall, 'ok');
  assert.equal(report.summaryLine, 'All checks passed');
  assert.equal(report.generatedAtMs, BASE_NOW);
  const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
  assert.equal(byId.bluetooth.tone, 'ok');
  assert.match(byId.bluetooth.value, /-62 dBm/);
  assert.equal(byId['phone-key'].tone, 'ok');
  assert.equal(byId['notification-access'].tone, 'ok');
  assert.equal(byId['remote-link'].tone, 'info');
  assert.equal(byId['can-wiring'].tone, 'ok');
  assert.match(byId['can-wiring'].value, /M-CAN/);
  assert.match(byId['can-wiring'].value, /I-CAN/);
  assert.equal(byId['last-update'].tone, 'ok');
  assert.equal(byId.firmware.value, '2026.12.22-r001 · Catalog 2026.12.22');
});

test('buildHealthReport flags Bluetooth offline and missing phone-key support', () => {
  const report = buildHealthReport(
    baseInput({
      transportConnected: false,
      disconnected: true,
      blePing: null,
      bgStatus: {
        supported: false,
        running: false,
        connected: false,
        authenticated: false,
        ignoringBatteryOptimizations: false,
        platform: 'android',
      },
    })
  );
  assert.equal(report.overall, 'fail');
  assert.match(report.summaryLine, /need attention/);
  const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
  assert.equal(byId.bluetooth.tone, 'fail');
  assert.equal(byId['phone-key'].tone, 'fail');
});

test('buildHealthReport warns for battery saver, notification access, stale data, and MQTT device offline', () => {
  const report = buildHealthReport(
    baseInput({
      transportMode: 'mqtt',
      transportConnected: false,
      bgStatus: {
        supported: true,
        running: false,
        connected: false,
        authenticated: false,
        ignoringBatteryOptimizations: false,
        platform: 'android',
      },
      notificationAccessGranted: false,
      remoteReady: true,
      remoteMode: 'mqtt',
      remoteStatus: { connected: true, deviceOnline: false, error: null },
      lastUpdatedAtMs: BASE_NOW - 14 * 60_000,
    })
  );
  assert.equal(report.overall, 'warn');
  assert.equal(report.summaryLine, '4 items need attention');
  const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
  assert.equal(byId.bluetooth.tone, 'info');
  assert.equal(byId['phone-key'].tone, 'warn');
  assert.equal(byId['notification-access'].tone, 'warn');
  assert.equal(byId['remote-link'].tone, 'warn');
  assert.equal(byId['last-update'].tone, 'warn');
  assert.match(byId['last-update'].value, /14 min ago/);
});

test('buildHealthReport reports missing wiring and remote errors', () => {
  const report = buildHealthReport(
    baseInput({
      can0: undefined,
      can1: undefined,
      remoteStatus: { connected: true, deviceOnline: true, error: 'Certificate rejected' },
      lastUpdatedAtMs: null,
    })
  );
  const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
  assert.equal(byId['can-wiring'].tone, 'info');
  assert.equal(byId['can-wiring'].value, 'Wiring not reported');
  assert.equal(byId['remote-link'].tone, 'fail');
  assert.match(byId['remote-link'].detail ?? '', /Certificate rejected/);
  assert.equal(byId['last-update'].tone, 'warn');
  assert.equal(byId['last-update'].value, 'No live values yet');
});

test('running Remote background monitor is not reported as Bluetooth PaaK listening', () => {
  const report = buildHealthReport(
    baseInput({
      transportMode: 'lan',
      transportConnected: false,
      bgStatus: {
        supported: true,
        running: true,
        connected: false,
        authenticated: false,
        ignoringBatteryOptimizations: true,
        transportMode: 'lan',
        platform: 'android',
      },
      remoteStatus: { connected: true, deviceOnline: true, error: null },
    })
  );
  const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
  assert.equal(byId['phone-key'].tone, 'ok');
  assert.match(byId['phone-key'].detail ?? '', /Remote background monitor is running over Local Wi-Fi \(LAN\)/);
  assert.doesNotMatch(byId['phone-key'].detail ?? '', /listening|connected and waiting/);
  assert.equal(
    describeBackgroundServiceStatus({ running: true, authenticated: false, transportMode: 'lan' }),
    'Remote (LAN)'
  );
  assert.equal(
    describeBackgroundServiceStatus({ running: true, authenticated: false, transportMode: 'mqtt' }),
    'Remote (MQTT)'
  );
  assert.equal(
    describeBackgroundServiceStatus({ running: true, authenticated: false, transportMode: 'ble' }),
    'Listening'
  );
  assert.equal(
    describeBackgroundServiceStatus({ running: true, authenticated: true, transportMode: 'ble' }),
    'Waiting far'
  );
  assert.equal(
    describeBackgroundServiceStatus({ running: true, authenticated: false, bleActive: true, transportMode: 'mqtt' }),
    'PaaK + MQTT'
  );
  assert.equal(
    describeBackgroundServiceStatus({ running: true, authenticated: true, bleActive: true, transportMode: 'mqtt' }),
    'Waiting far'
  );
  assert.equal(
    describeBackgroundServiceStatus({ running: false, authenticated: false, transportMode: 'mqtt' }),
    'App open'
  );
});

test('concurrent BLE PaaK + Remote background monitor reports both active', () => {
  const report = buildHealthReport(
    baseInput({
      transportMode: 'mqtt',
      transportConnected: true,
      bgStatus: {
        supported: true,
        running: true,
        connected: false,
        authenticated: false,
        bleActive: true,
        remoteActive: true,
        ignoringBatteryOptimizations: true,
        transportMode: 'mqtt',
        platform: 'android',
      },
      remoteMode: 'mqtt',
      remoteStatus: { connected: true, deviceOnline: true, error: null },
    })
  );
  const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
  assert.equal(byId['phone-key'].tone, 'ok');
  assert.match(
    byId['phone-key'].detail ?? '',
    /Bluetooth phone key is listening alongside Remote \(MQTT\) background monitoring/
  );
});

test('formatHealthReportText includes all sections and tags', () => {
  const report = buildHealthReport(baseInput());
  const text = formatHealthReportText(report);
  assert.match(text, /^CAN Do connection health/);
  assert.match(text, /Overall: All checks passed/);
  assert.match(text, /\[OK\] Bluetooth link: Connected · -62 dBm/);
  assert.match(text, /\[INFO\] Remote link: Local Wi-Fi \(LAN\) · Ready/);
  assert.match(text, /\[OK\] Firmware: 2026\.12\.22-r001/);
});

test('pre-armed background standby reports standby status label and detail', () => {
  assert.equal(
    describeBackgroundServiceStatus({
      running: true,
      standby: true,
      authenticated: false,
      transportMode: 'ble',
    }),
    'Standby (ready)'
  );
  const report = buildHealthReport(
    baseInput({
      bgStatus: {
        supported: true,
        running: true,
        standby: true,
        connected: false,
        authenticated: false,
        ignoringBatteryOptimizations: true,
        transportMode: 'ble',
        platform: 'android',
      },
    })
  );
  const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
  assert.equal(byId['phone-key'].tone, 'ok');
  assert.match(byId['phone-key'].detail ?? '', /pre-armed in standby/);
});
