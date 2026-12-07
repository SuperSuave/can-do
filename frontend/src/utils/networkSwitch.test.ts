import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateWifiCredentials,
  normalizeOnboardingWifi,
  detectSoftApConnection,
  buildSwitchTargetUrls,
  createNetworkSwitchSession,
  reconcileWifiStatusIntoSession,
  reconcileWsWifiSwitchEvent,
  formatSwitchGuidance,
} from './networkSwitch';

describe('Wi-Fi credential validation & onboarding normalization', () => {
  it('allows skipping Wi-Fi during onboarding when both fields are blank', () => {
    assert.strictEqual(validateWifiCredentials('', ''), null);
    assert.strictEqual(validateWifiCredentials('   ', ''), null);
    assert.strictEqual(normalizeOnboardingWifi('', ''), null);
  });

  it('rejects password entered without an SSID', () => {
    const err = validateWifiCredentials('', 'secret1234');
    assert.ok(err && err.includes('Network Name'));
    assert.strictEqual(normalizeOnboardingWifi('', 'secret1234'), null);
  });

  it('validates WPA2 password minimum length while allowing open networks', () => {
    assert.strictEqual(validateWifiCredentials('Cafe_Guest', ''), null);
    assert.deepStrictEqual(normalizeOnboardingWifi('  Cafe_Guest  ', ''), {
      ssid: 'Cafe_Guest',
      password: '',
      priority: 100,
    });

    const shortErr = validateWifiCredentials('Home_24G', 'short');
    assert.ok(shortErr && shortErr.includes('8 characters'));
    assert.strictEqual(normalizeOnboardingWifi('Home_24G', 'short'), null);

    assert.strictEqual(validateWifiCredentials('Home_24G', 'validpass123'), null);
    assert.deepStrictEqual(normalizeOnboardingWifi('Home_24G', 'validpass123'), {
      ssid: 'Home_24G',
      password: 'validpass123',
      priority: 100,
    });
  });

  it('rejects SSIDs exceeding 32 UTF-8 bytes or passwords exceeding 64 bytes', () => {
    const longSsid = 'A'.repeat(33);
    assert.ok(validateWifiCredentials(longSsid, 'validpass123'));
    assert.ok(validateWifiCredentials('Garage', 'P'.repeat(65)));
  });
});

describe('SoftAP detection & target URL resolution', () => {
  it('detects SoftAP when origin is 192.168.4.1 or AP is active without STA', () => {
    assert.strictEqual(detectSoftApConnection('http://192.168.4.1'), true);
    assert.strictEqual(detectSoftApConnection('192.168.4.1:80'), true);
    assert.strictEqual(
      detectSoftApConnection('http://localhost:3000', { ap_active: true, sta_connected: false }),
      true
    );
    assert.strictEqual(
      detectSoftApConnection('http://can-do-a1b2.local', { ap_active: false, sta_connected: true }),
      false
    );
  });

  it('builds deduplicated IP and mDNS URLs in priority order', () => {
    assert.deepStrictEqual(
      buildSwitchTargetUrls({ newIp: '192.168.1.42', mdnsHost: 'can-do-a1b2.local' }),
      ['http://192.168.1.42', 'http://can-do-a1b2.local']
    );
    assert.deepStrictEqual(
      buildSwitchTargetUrls({ newIp: '0.0.0.0', mdnsHost: 'can-do-a1b2.local' }),
      ['http://can-do-a1b2.local']
    );
  });
});

describe('Network switch session reconciliation', () => {
  it('transitions switching -> connected when polled status reports STA IP on target SSID', () => {
    const session = createNetworkSwitchSession({
      source: 'onboarding',
      targetSsid: 'Home_Garage_2.4G',
      wasOnSoftAp: true,
      apMode: 'auto',
      deviceId: 'can-do-a1b2',
      now: 1000,
    });

    const stillSwitching = reconcileWifiStatusIntoSession(session, {
      sta_connected: false,
      ap_active: true,
      switching: true,
      target_ssid: 'Home_Garage_2.4G',
      switch_state: 'switching',
    });
    assert.strictEqual(stillSwitching.phase, 'switching');

    const connected = reconcileWifiStatusIntoSession(stillSwitching, {
      sta_connected: true,
      sta_ssid: 'Home_Garage_2.4G',
      sta_ip: '192.168.1.42',
      ap_active: true,
      ap_stopping: true,
      ap_mode: 'auto',
      mdns_host: 'can-do-a1b2.local',
      switching: false,
      switch_state: 'connected',
    });
    assert.strictEqual(connected.phase, 'connected');
    assert.strictEqual(connected.newIp, '192.168.1.42');
    assert.strictEqual(connected.mdnsHost, 'can-do-a1b2.local');
    assert.strictEqual(connected.apStopping, true);
  });

  it('transitions switching -> failed with firmware reason when connection fails', () => {
    const session = createNetworkSwitchSession({
      source: 'settings',
      targetSsid: 'Home_Garage_2.4G',
      wasOnSoftAp: true,
      now: 1000,
    });

    const failed = reconcileWifiStatusIntoSession(session, {
      sta_connected: false,
      ap_active: true,
      switching: false,
      target_ssid: 'Home_Garage_2.4G',
      switch_state: 'failed',
      switch_error: 'Authentication failed — check your Wi-Fi password',
    });

    assert.strictEqual(failed.phase, 'failed');
    assert.strictEqual(failed.errorMessage, 'Authentication failed — check your Wi-Fi password');
  });

  it('opens a popup session on unsolicited WebSocket wifi_switch switching events and updates on connected/failed', () => {
    const opened = reconcileWsWifiSwitchEvent(
      null,
      {
        type: 'wifi_switch',
        event: 'switching',
        ssid: 'Garage_5G_24',
        mdns_host: 'can-do-f00d.local',
        ap_active: false,
        ap_stopping: false,
      },
      {
        originHost: '192.168.1.20',
        currentSsid: 'Phone_Hotspot',
        apMode: 'auto',
        now: 2000,
      }
    );

    assert.ok(opened);
    assert.strictEqual(opened.source, 'device_roam');
    assert.strictEqual(opened.targetSsid, 'Garage_5G_24');
    assert.strictEqual(opened.previousSsid, 'Phone_Hotspot');
    assert.strictEqual(opened.phase, 'switching');

    const completed = reconcileWsWifiSwitchEvent(
      opened,
      {
        type: 'wifi_switch',
        event: 'connected',
        ssid: 'Garage_5G_24',
        ip: '192.168.1.88',
        mdns_host: 'can-do-f00d.local',
        ap_active: false,
        ap_stopping: false,
      },
      { originHost: '192.168.1.20' }
    );

    assert.ok(completed);
    assert.strictEqual(completed.phase, 'connected');
    assert.strictEqual(completed.newIp, '192.168.1.88');
  });

  it('formats clear SoftAP handoff guidance so network drops are never a surprise', () => {
    const session = createNetworkSwitchSession({
      source: 'onboarding',
      targetSsid: 'Home_Garage_2.4G',
      wasOnSoftAp: true,
      apMode: 'auto',
      mdnsHost: 'can-do-a1b2.local',
      now: 1000,
    });

    const switchingGuidance = formatSwitchGuidance(session);
    assert.ok(switchingGuidance.headline.includes('Home_Garage_2.4G'));
    assert.ok(switchingGuidance.summary.includes('192.168.4.1'));

    const lostGuidance = formatSwitchGuidance({ ...session, lostPreviousLink: true });
    assert.ok(lostGuidance.summary.includes('expected'));
    assert.ok(lostGuidance.nextSteps.some((s) => s.includes('can-do-a1b2.local')));

    const connectedGuidance = formatSwitchGuidance({
      ...session,
      phase: 'connected',
      newIp: '192.168.1.42',
      apStopping: true,
    });
    assert.ok(connectedGuidance.nextSteps.some((s) => s.includes('192.168.1.42')));
  });
});
