import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CanDoBleClient } from '../ble/client';
import { MockBleTransport } from '../ble/mockTransport';
import { HudManeuverIcon } from '../ble/protocol';
import {
  CapacitorAppStateStore,
  DEFAULT_DRIVING_EXTRAS_SETTINGS,
  DEFAULT_PAAK_SETTINGS,
  MemoryAppStateStore,
  MemoryCredentialStore,
} from '../ble/storage';
import {
  ABRP_TELEMETRY_ENTITIES,
  AbrpTelemetryRelay,
  buildAbrpTelemetryPayload,
  isVehicleActiveForAbrp,
  parseNumericValue,
  resolveEffectiveAbrpApiKey,
} from './abrpRelay';

test('CanDoBleClient.sendNav and sendNotify roundtrip cleanly over BLE GATT CMD characteristic', async () => {
  const transport = new MockBleTransport({ scenario: 'unprovisioned', latencyMs: 1 });
  const client = new CanDoBleClient(transport, new MemoryCredentialStore(), new MemoryAppStateStore());
  await client.connect(transport.getBleDeviceId());
  await client.pair('Driving Tester');

  const navOk = await client.sendNav({
    icon: HudManeuverIcon.TURN_RIGHT,
    direction: 90,
    distance: 250,
    bars: 6,
    street: 'Main St',
    camera_alert: false,
  });
  assert.equal(navOk, true);
  assert.equal(transport.lastNavPayload?.op, 'nav');
  assert.equal(transport.lastNavPayload?.icon, HudManeuverIcon.TURN_RIGHT);
  assert.equal(transport.lastNavPayload?.street, 'Main St');

  const clearOk = await client.sendNav({ action: 'clear' });
  assert.equal(clearOk, true);
  assert.equal(transport.lastNavPayload?.action, 'clear');

  const notifyOk = await client.sendNotify('♪ Midnight City — M83', 'info', 4000);
  assert.equal(notifyOk, true);
  assert.equal(transport.lastNotifyPayload?.op, 'notify');
  assert.equal(transport.lastNotifyPayload?.message, '♪ Midnight City — M83');
  assert.equal(transport.lastNotifyPayload?.hold_ms, 4000);

  await client.disconnect();
});

test('buildAbrpTelemetryPayload maps driving and DC fast charging states accurately', () => {
  assert.equal(parseNumericValue('-148.50 kW'), -148.5);
  assert.equal(buildAbrpTelemetryPayload({ bms_hv_power_kw: '12.5 kW' }), null);

  // Driving telemetry (positive kW discharge, speed, GPS)
  const driving = buildAbrpTelemetryPayload(
    {
      bms_display_soc: '72.4 %',
      bms_hv_power_kw: '24.65 kW',
      bms_hv_voltage: '742.1 V',
      bms_hv_current: '33.2 A',
      bms_temp_min_c: '22',
      bms_temp_max_c: '26',
      cluster_vehicle_speed: '104 km/h',
      vehicle_gear_state: 'D',
      cond_charging: 'Not Charging / Disconnected',
      outdoor_temperature: '18.5 °C',
      vehicle_odometer: '24150 km',
    },
    { lat: 33.749, lon: -117.023, elevation: 482.4, heading: 91.2 },
    1700000100
  );
  assert.ok(driving);
  assert.equal(driving.utc, 1700000100);
  assert.equal(driving.soc, 72.4);
  assert.equal(driving.power, 24.65);
  assert.equal(driving.voltage, 742.1);
  assert.equal(driving.current, 33.2);
  assert.equal(driving.batt_temp, 24);
  assert.equal(driving.speed, 104);
  assert.equal(driving.is_parked, 0);
  assert.equal(driving.is_charging, 0);
  assert.equal(driving.is_dcfc, 0);
  assert.equal(driving.ext_temp, 18.5);
  assert.equal(driving.odometer, 24150);
  assert.equal(driving.lat, 33.749);
  assert.equal(driving.lon, -117.023);
  assert.equal(driving.elevation, 482);
  assert.equal(driving.heading, 91);

  // DC Fast Charging telemetry (negative kW charge)
  const dcfc = buildAbrpTelemetryPayload(
    {
      cond_hv_battery_soc: '41%',
      bms_hv_power_kw: '-182.40 kW',
      bms_temp_max_c: '34',
      vehicle_gear_state: 'P',
      cond_charging: 'Charging In Progress',
      ev_charge_type_active: 'DC Fast Charging (CCS / 800V)',
    },
    null,
    1700000200
  );
  assert.ok(dcfc);
  assert.equal(dcfc.soc, 41);
  assert.equal(dcfc.power, -182.4);
  assert.equal(dcfc.batt_temp, 34);
  assert.equal(dcfc.is_parked, 1);
  assert.equal(dcfc.is_charging, 1);
  assert.equal(dcfc.is_dcfc, 1);
});

test('AbrpTelemetryRelay throttles pushes, encodes token/api_key/tlm, and handles HTTP errors', async () => {
  let now = 1_700_000_000_000;
  const calls: string[] = [];
  let nextStatus = 200;

  const relay = new AbrpTelemetryRelay({
    nowMsFn: () => now,
    fetchImpl: (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response('{"status":"ok"}', { status: nextStatus });
    }) as typeof fetch,
  });

  relay.configure({
    enabled: true,
    userToken: 'test-abrp-token-123',
    apiKey: 'opt-key',
    intervalSec: 5,
    includeGps: true,
  });

  // First push succeeds
  const ok1 = await relay.updateTelemetry({ bms_display_soc: '80%', bms_hv_power_kw: '15.0 kW' });
  assert.equal(ok1, true);
  assert.equal(calls.length, 1);
  const url1 = new URL(calls[0]);
  assert.equal(url1.searchParams.get('token'), 'test-abrp-token-123');
  assert.equal(url1.searchParams.get('api_key'), 'opt-key');
  const tlm1 = JSON.parse(url1.searchParams.get('tlm')!);
  assert.equal(tlm1.soc, 80);
  assert.equal(tlm1.power, 15);
  assert.equal(relay.getStats().sentCount, 1);

  // Within 5s throttle window -> skipped
  now += 3_000;
  const skipped = await relay.updateTelemetry({ bms_display_soc: '79%' });
  assert.equal(skipped, false);
  assert.equal(calls.length, 1);

  // After 5s -> pushed again
  now += 2_500;
  const ok2 = await relay.updateTelemetry({ bms_display_soc: '79%' });
  assert.equal(ok2, true);
  assert.equal(calls.length, 2);

  // HTTP 429 error records lastError and backs off
  now += 6_000;
  nextStatus = 429;
  const fail = await relay.updateTelemetry({ bms_display_soc: '78%' });
  assert.equal(fail, false);
  assert.equal(relay.getStats().lastError, 'ABRP HTTP 429');
});

test('AbrpTelemetryRelay falls back to bundled default API key, blocks missing key, parses errortext, and supports sendNow overrides', async () => {
  const calls: string[] = [];
  let nextStatus = 200;
  let nextBody = '{"status":"ok"}';

  const relayWithBundledKey = new AbrpTelemetryRelay({
    defaultApiKey: 'bundled-cando-key',
    fetchImpl: (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(nextBody, { status: nextStatus });
    }) as typeof fetch,
  });

  assert.equal(resolveEffectiveAbrpApiKey('', 'bundled-cando-key'), 'bundled-cando-key');
  assert.equal(resolveEffectiveAbrpApiKey('custom-override', 'bundled-cando-key'), 'custom-override');

  // Draft sendNow before saving works with bundled key fallback
  const draftRes = await relayWithBundledKey.sendNow(
    { bms_display_soc: '65%' },
    { lat: 33.1, lon: -117.2 },
    { userToken: 'draft-user-token', includeGps: true }
  );
  assert.equal(draftRes.ok, true);
  assert.equal(calls.length, 1);
  const url = new URL(calls[0]);
  assert.equal(url.searchParams.get('token'), 'draft-user-token');
  assert.equal(url.searchParams.get('api_key'), 'bundled-cando-key');
  const tlm = JSON.parse(url.searchParams.get('tlm')!);
  assert.equal(tlm.lat, 33.1);

  // Error JSON errortext surfaces cleanly
  nextStatus = 401;
  nextBody = '{"status":"error","errortext":"Unauthorized Key"}';
  const errRes = await relayWithBundledKey.sendNow(
    { bms_display_soc: '65%' },
    null,
    { userToken: 'draft-user-token' }
  );
  assert.equal(errRes.ok, false);
  assert.equal(errRes.error, 'ABRP HTTP 401: Unauthorized Key');

  // Relay without bundled key or custom key fails cleanly before hitting network
  let noKeyFetchCalled = false;
  const relayNoKey = new AbrpTelemetryRelay({
    defaultApiKey: '',
    fetchImpl: (async () => {
      noKeyFetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch,
  });
  relayNoKey.configure({
    enabled: true,
    userToken: 'tok-only',
    apiKey: '',
    intervalSec: 5,
    includeGps: false,
  });
  assert.equal(relayNoKey.getStats().active, false);
  const noKeyUpdate = await relayNoKey.updateTelemetry({ bms_display_soc: '60%' });
  assert.equal(noKeyUpdate, false);
  assert.equal(noKeyFetchCalled, false);
  const noKeyNow = await relayNoKey.sendNow({ bms_display_soc: '60%' });
  assert.equal(noKeyNow.ok, false);
  assert.match(noKeyNow.error ?? '', /API key/i);

  // Activity detection helper
  assert.equal(isVehicleActiveForAbrp({ vehicle_gear_state: 'D' }), true);
  assert.equal(isVehicleActiveForAbrp({ vehicle_gear_state: 'P', cond_charging: 'Charging In Progress' }), true);
  assert.equal(
    isVehicleActiveForAbrp({
      vehicle_gear_state: 'P',
      cluster_vehicle_speed: '0 km/h',
      cond_charging: 'Not Charging / Disconnected',
      bms_hv_power_kw: '0.1 kW',
    }),
    false
  );
});

test('All ABRP and Android Auto entity IDs exist in canonical catalog/can_do_catalog.json', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const catalogPath = path.resolve(here, '../../../catalog/can_do_catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8')) as {
    commands?: Array<{ id?: string }>;
  };
  const catalogIds = new Set((catalog.commands ?? []).map((c) => c.id).filter(Boolean));

  const required = [
    ...ABRP_TELEMETRY_ENTITIES,
    'drivers_seat_comfort',
    'heated_steering_wheel_toggle',
    'battery_preconditioning',
    'remote_climate_tmu',
  ];
  for (const id of required) {
    assert.ok(catalogIds.has(id), `Expected canonical catalog to contain '${id}'`);
  }
});

test('CapacitorAppStateStore.saveSettings serializes concurrent writes so Driving Extras toggles are not clobbered', async () => {
  class DelayedPrefStore extends CapacitorAppStateStore {
    private readonly backing = new Map<string, string>();
    constructor() {
      super(false);
    }
    protected override async readPref(key: string): Promise<string | null> {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return this.backing.get(key) ?? null;
    }
    protected override async writePref(key: string, value: string): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 10));
      this.backing.set(key, value);
    }
  }

  const store = new DelayedPrefStore();
  await Promise.all([
    store.saveSettings({
      driving: {
        ...DEFAULT_DRIVING_EXTRAS_SETTINGS,
        navForwardingEnabled: true,
        mediaPopupEnabled: true,
      },
    }),
    store.saveSettings({
      lastDeviceId: 'cando-ev6-01',
      paak: {
        ...DEFAULT_PAAK_SETTINGS,
        enterRssi: -68,
      },
    }),
  ]);

  const saved = await store.getSettings();
  assert.equal(saved.driving.navForwardingEnabled, true);
  assert.equal(saved.driving.mediaPopupEnabled, true);
  assert.equal(saved.lastDeviceId, 'cando-ev6-01');
  assert.equal(saved.paak.enterRssi, -68);
});

test('DrivingExtrasBridge.reportForwardResult safely no-ops on non-native platforms', async () => {
  const { DrivingExtrasBridge } = await import('../ble/drivingExtras');
  await assert.doesNotReject(() => DrivingExtrasBridge.reportForwardResult(5001, false, 'fg_write_err:busy'));
});
