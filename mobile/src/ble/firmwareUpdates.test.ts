import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkFirmwareUpdate,
  isFirmwareVersionNewer,
  runFirmwareUpdateFromPhone,
} from './firmwareUpdates';

const NOW = 1_700_000_000_000;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('isFirmwareVersionNewer compares CalVer tags with build suffixes', () => {
  assert.equal(isFirmwareVersionNewer('2026.12.22-r001', '2026.12.21-r003'), true);
  assert.equal(isFirmwareVersionNewer('2026.12.22-r002', '2026.12.22-r001'), true);
  assert.equal(isFirmwareVersionNewer('2026.12.22-r001', '2026.12.22-r001'), false);
  assert.equal(isFirmwareVersionNewer('2026.12.21-r003', '2026.12.22-r001'), false);
  assert.equal(isFirmwareVersionNewer('v2026.12.22-r001', '2026.12.21-r003'), true);
  assert.equal(isFirmwareVersionNewer('2026.9.1', '2026.10.1'), false);
  assert.equal(isFirmwareVersionNewer('', '2026.12.22-r001'), false);
});

test('checkFirmwareUpdate reads the latest GitHub release and detects an update', async () => {
  const requests: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return jsonResponse({
      tag_name: '2026.12.22-r001',
      name: '2026.12.22-r001',
      published_at: '2026-12-22T21:21:18Z',
      body: '**Full Changelog**: compare 2026.12.21-r003...2026.12.22-r001',
    });
  }) as typeof fetch;

  const info = await checkFirmwareUpdate({
    currentFirmware: '2026.12.21-r003',
    currentCatalog: '2026.12.21',
    fetchImpl,
    nowMs: NOW,
  });

  assert.deepEqual(requests, ['https://api.github.com/repos/SuperSuave/can-do/releases/latest']);
  assert.equal(info.source, 'github');
  assert.equal(info.currentVersion, '2026.12.21-r003');
  assert.equal(info.latestVersion, '2026.12.22-r001');
  assert.equal(info.hasUpdate, true);
  assert.equal(info.canInstallFromPhone, false);
  assert.equal(info.releaseName, '2026.12.22-r001');
  assert.match(info.notes ?? '', /Full Changelog/);
  assert.equal(info.publishedAt, '2026-12-22T21:21:18Z');
  assert.equal(info.checkedAtMs, NOW);
  assert.equal(info.error, undefined);
});

test('checkFirmwareUpdate reports no update when the device is current', async () => {
  const fetchImpl = (async () =>
    jsonResponse({
      tag_name: '2026.12.22-r001',
      name: 'CAN Do 2026.12.22-r001',
      body: '',
    })) as typeof fetch;

  const info = await checkFirmwareUpdate({
    currentFirmware: '2026.12.22-r001',
    fetchImpl,
    nowMs: NOW,
  });

  assert.equal(info.source, 'github');
  assert.equal(info.hasUpdate, false);
  assert.equal(info.latestVersion, '2026.12.22-r001');
  assert.equal(info.notes, undefined);
});

test('checkFirmwareUpdate falls back cleanly on HTTP errors and network failures', async () => {
  const rateLimited = (async () =>
    new Response('rate limit', { status: 403 })) as typeof fetch;
  const info1 = await checkFirmwareUpdate({
    currentFirmware: '2026.12.21-r003',
    fetchImpl: rateLimited,
    nowMs: NOW,
  });
  assert.equal(info1.source, 'unknown');
  assert.equal(info1.hasUpdate, false);
  assert.equal(info1.canInstallFromPhone, false);
  assert.match(info1.error ?? '', /HTTP 403/);
  assert.equal(info1.checkedAtMs, NOW);

  const offline = (async () => {
    throw new Error('Network request failed');
  }) as typeof fetch;
  const info2 = await checkFirmwareUpdate({
    currentFirmware: '2026.12.21-r003',
    fetchImpl: offline,
    nowMs: NOW,
  });
  assert.equal(info2.source, 'unknown');
  assert.equal(info2.hasUpdate, false);
  assert.match(info2.error ?? '', /Network request failed/);
});

test('checkFirmwareUpdate rejects a release without a version tag', async () => {
  const fetchImpl = (async () => jsonResponse({ name: '', body: '' })) as typeof fetch;
  const info = await checkFirmwareUpdate({
    currentFirmware: '2026.12.21-r003',
    fetchImpl,
    nowMs: NOW,
  });
  assert.equal(info.source, 'unknown');
  assert.match(info.error ?? '', /no version tag/);
  assert.equal(info.hasUpdate, false);
});

test('checkFirmwareUpdate uses the device updater status when LAN is reachable', async () => {
  const requested: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    if (url === 'http://192.168.1.42/api/updates/status') {
      return jsonResponse({
        state: 'idle',
        stage: 'idle',
        busy: false,
        installed: { firmware: '2026.12.21-r003', catalog: '2026.12.21', frontend: '2026.12.21' },
        available: { has_update: true, version: '2026.12.22-r001', firmware: true, catalog: true, frontend: true },
        auto_install_blocked_reason: 'vehicle_driving',
        schedule: { enabled: true, time: '03:00' },
      });
    }
    throw new Error(`Unexpected URL ${url}`);
  }) as typeof fetch;

  const info = await checkFirmwareUpdate({
    currentFirmware: '2026.12.21-r003',
    currentCatalog: '2026.12.21',
    deviceHost: '192.168.1.42',
    fetchImpl,
    nowMs: NOW,
  });

  assert.deepEqual(requested, ['http://192.168.1.42/api/updates/status']);
  assert.equal(info.source, 'device');
  assert.equal(info.currentVersion, '2026.12.21-r003');
  assert.equal(info.latestVersion, '2026.12.22-r001');
  assert.equal(info.hasUpdate, true);
  assert.equal(info.canInstallFromPhone, true);
  assert.equal(info.blockedReason, 'Paused while the car is moving or in gear');
  assert.equal(info.checkedAtMs, NOW);
});

test('checkFirmwareUpdate asks the device to re-check when idle without update info', async () => {
  let statusCalls = 0;
  let checkPosts = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/updates/check') && init?.method === 'POST') {
      checkPosts++;
      return jsonResponse({ ok: true });
    }
    if (url.endsWith('/api/updates/status')) {
      statusCalls++;
      return jsonResponse({
        state: statusCalls === 1 ? 'idle' : 'idle',
        busy: statusCalls === 1 ? false : false,
        installed: { firmware: '2026.12.21-r003' },
        available: statusCalls === 1
          ? { has_update: false, version: '' }
          : { has_update: true, version: '2026.12.22-r001', firmware: true },
      });
    }
    throw new Error(`Unexpected URL ${url}`);
  }) as typeof fetch;

  const info = await checkFirmwareUpdate({
    currentFirmware: '2026.12.21-r003',
    deviceHost: 'http://192.168.1.42/',
    fetchImpl,
    nowMs: NOW,
    pollIntervalMs: 0,
  });

  assert.equal(checkPosts, 1);
  assert.equal(statusCalls, 2);
  assert.equal(info.source, 'device');
  assert.equal(info.hasUpdate, true);
});

test('checkFirmwareUpdate falls back to GitHub when the device has no updater endpoint', async () => {
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/updates/status')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('api.github.com')) {
      return jsonResponse({ tag_name: '2026.12.22-r001', name: '2026.12.22-r001', body: 'Notes' });
    }
    throw new Error(`Unexpected URL ${url}`);
  }) as typeof fetch;

  const info = await checkFirmwareUpdate({
    currentFirmware: '2026.12.21-r003',
    deviceHost: '192.168.1.42',
    fetchImpl,
    nowMs: NOW,
  });

  assert.equal(info.source, 'github');
  assert.equal(info.latestVersion, '2026.12.22-r001');
  assert.equal(info.hasUpdate, true);
});

test('runFirmwareUpdateFromPhone reports progress and reboot completion', async () => {
  let statusCalls = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/updates/install') && init?.method === 'POST') {
      return jsonResponse({ ok: true });
    }
    if (url.endsWith('/api/updates/status')) {
      statusCalls++;
      if (statusCalls === 1) {
        return jsonResponse({
          state: 'updating',
          stage: 'firmware',
          progress: 60,
          busy: true,
          message: 'Flashing firmware',
          installed: { firmware: '2026.12.21-r003' },
          available: { has_update: true, version: '2026.12.22-r001' },
        });
      }
      return jsonResponse({
        state: 'rebooting',
        stage: 'rebooting',
        progress: 100,
        busy: true,
        message: 'Rebooting',
        installed: { firmware: '2026.12.22-r001' },
        available: { has_update: false, version: '2026.12.22-r001' },
      });
    }
    throw new Error(`Unexpected URL ${url}`);
  }) as typeof fetch;

  const progress: Array<[number, string]> = [];
  const res = await runFirmwareUpdateFromPhone({
    deviceHost: '192.168.1.42',
    fetchImpl,
    pollIntervalMs: 0,
    onProgress: (percent, message) => progress.push([percent, message]),
  });

  assert.equal(res.ok, true);
  assert.match(res.message, /rebooting/i);
  assert.ok(progress.some(([pct, msg]) => pct === 60 && msg === 'Flashing firmware'));
});

test('runFirmwareUpdateFromPhone sends a clear fallback message when unsupported', async () => {
  const fetchImpl = (async () => new Response('Not Found', { status: 404 })) as typeof fetch;
  const res = await runFirmwareUpdateFromPhone({
    deviceHost: '192.168.1.42',
    fetchImpl,
    pollIntervalMs: 0,
  });
  assert.equal(res.ok, false);
  assert.match(res.message, /web update page/i);

  const noHost = await runFirmwareUpdateFromPhone({ deviceHost: '' });
  assert.equal(noHost.ok, false);
  assert.match(noHost.message, /Wi-Fi/i);
});
