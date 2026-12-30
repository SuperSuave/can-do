import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MemoryCredentialStore } from '../ble/storage';
import { LanWsRemoteClient, type WebSocketLike } from './lanWsRemoteClient';
import { MqttRemoteClient, type MqttLikeClient } from './mqttRemoteClient';
import {
  buildFallbackRemoteCatalog,
  normalizeLanBaseUrl,
  normalizeMqttWsUrl,
} from './types';

class FakeMqttClient extends EventEmitter implements MqttLikeClient {
  connected = false;
  subscribedTopics: string[] = [];
  published: Array<{ topic: string; message: string }> = [];
  ended = false;

  subscribe(
    topic: string | string[],
    _opts?: { qos?: 0 | 1 | 2 },
    cb?: (err?: Error | null) => void
  ): void {
    const list = Array.isArray(topic) ? topic : [topic];
    this.subscribedTopics.push(...list);
    cb?.(null);
  }

  publish(
    topic: string,
    message: string,
    _opts?: { qos?: 0 | 1 | 2; retain?: boolean },
    cb?: (err?: Error | null) => void
  ): void {
    this.published.push({ topic, message });
    cb?.(null);
  }

  end(): void {
    this.ended = true;
    this.connected = false;
  }
}

test('normalizeMqttWsUrl accepts ws/wss and provides actionable hints for mqtt/mqtts', () => {
  assert.equal(
    normalizeMqttWsUrl('wss://abc.s1.eu.hivemq.cloud:8884/mqtt').url,
    'wss://abc.s1.eu.hivemq.cloud:8884/mqtt'
  );
  assert.equal(normalizeMqttWsUrl('ws://192.168.1.50:9001').url, 'ws://192.168.1.50:9001');

  const mqtts = normalizeMqttWsUrl('mqtts://abc.s1.eu.hivemq.cloud:8883');
  assert.equal(mqtts.url, null);
  assert.ok(mqtts.hint?.includes('wss://abc.s1.eu.hivemq.cloud:8884/mqtt'));

  const mqttPlain = normalizeMqttWsUrl('mqtt://192.168.1.50:1883');
  assert.equal(mqttPlain.url, null);
  assert.ok(mqttPlain.hint?.includes('ws://192.168.1.50:9001'));

  assert.equal(normalizeMqttWsUrl('https://example.com').url, null);
});

test('normalizeLanBaseUrl normalizes bare IPs, .local hosts, and https -> wss', () => {
  assert.deepEqual(normalizeLanBaseUrl('192.168.1.42'), {
    httpUrl: 'http://192.168.1.42',
    wsUrl: 'ws://192.168.1.42/ws',
  });
  assert.deepEqual(normalizeLanBaseUrl('http://cando.local/'), {
    httpUrl: 'http://cando.local',
    wsUrl: 'ws://cando.local/ws',
  });
  assert.deepEqual(normalizeLanBaseUrl('https://ev6.home.arpa/'), {
    httpUrl: 'https://ev6.home.arpa',
    wsUrl: 'wss://ev6.home.arpa/ws',
  });
  assert.equal(normalizeLanBaseUrl('').httpUrl, null);
});

test('MqttRemoteClient subscribes to state/status topics, tracks LWT, and publishes commands', async () => {
  const fake = new FakeMqttClient();
  let capturedOpts: Record<string, unknown> = {};

  const client = new MqttRemoteClient({
    brokerUrl: 'wss://broker.example:8884/mqtt',
    deviceId: 'cando_ev6',
    username: 'driver',
    password: 'secret-password',
    connectFn: (_url, opts) => {
      capturedOpts = opts as unknown as Record<string, unknown>;
      queueMicrotask(() => {
        fake.connected = true;
        fake.emit('connect');
      });
      return fake;
    },
  });

  const updates: Array<[string, string]> = [];
  client.onStateUpdate((e, v) => updates.push([e, v]));
  const metaUpdates: Array<Record<string, unknown>> = [];
  client.onDeviceMetaChange((meta) => metaUpdates.push(meta as unknown as Record<string, unknown>));

  await client.connect();
  assert.equal(client.connected, true);
  assert.equal(capturedOpts.username, 'driver');
  assert.equal(capturedOpts.password, 'secret-password');
  assert.deepEqual(fake.subscribedTopics, [
    'cando/cando_ev6/state/+',
    'cando/cando_ev6/status',
    'cando/cando_ev6/status/info',
  ]);

  // LWT availability
  fake.emit('message', 'cando/cando_ev6/status', Buffer.from('online'));
  assert.equal(client.deviceOnline, true);

  // Retained status/info JSON carries firmware, catalog version, vbat, and CAN wiring
  fake.emit(
    'message',
    'cando/cando_ev6/status/info',
    Buffer.from(
      JSON.stringify({
        fw: '2026.12.22-r001',
        cat_ver: 'cat-2026.12.22',
        vbat: 12.7,
        min_12v_gate_enabled: true,
        min_12v_gate_voltage: 11.9,
        low_vbat_cutoff_volts: 11.2,
        can0: 'm_can',
        can1: 'm_can',
        mitm_bridge_enabled: true,
        remote_buses: { i_can: { relay_id: 'AABBCCDDEEFF', port: 0 } },
      })
    )
  );
  const metaAfterInfo = client.getDeviceMeta();
  assert.equal(metaAfterInfo?.fw, '2026.12.22-r001');
  assert.equal(metaAfterInfo?.catVer, 'cat-2026.12.22');
  assert.equal(metaAfterInfo?.vbat, 12.7);
  assert.equal(metaAfterInfo?.min_12v_gate_enabled, true);
  assert.equal(metaAfterInfo?.min_12v_gate_voltage, 11.9);
  assert.equal(metaAfterInfo?.low_vbat_cutoff_volts, 11.2);
  assert.equal(metaAfterInfo?.can0, 'm_can');
  assert.equal(metaAfterInfo?.can1, 'm_can');
  assert.equal(metaAfterInfo?.mitm_bridge_enabled, true);
  assert.deepEqual(metaAfterInfo?.remote_buses, { i_can: { relay_id: 'aabbccddeeff', port: 0 } });
  assert.equal(metaAfterInfo?.deviceId, 'cando_ev6');
  assert.ok(metaUpdates.length >= 1);
  assert.equal(metaUpdates[metaUpdates.length - 1].can1, 'm_can');

  // Empty remote_buses explicitly clears previously bound relays and updates 12V gate state
  fake.emit(
    'message',
    'cando/cando_ev6/status/info',
    Buffer.from(
      JSON.stringify({
        min_12v_gate_enabled: false,
        min_12v_gate_voltage: 12.2,
        low_vbat_cutoff_volts: 0,
        can0: 'm_can',
        can1: 'i_can',
        mitm_bridge_enabled: false,
        remote_buses: {},
      })
    )
  );
  assert.equal(client.getDeviceMeta()?.min_12v_gate_enabled, false);
  assert.equal(client.getDeviceMeta()?.low_vbat_cutoff_volts, 0);
  assert.equal(client.getDeviceMeta()?.mitm_bridge_enabled, false);
  assert.deepEqual(client.getDeviceMeta()?.remote_buses, {});
  assert.equal(client.getDeviceMeta()?.can1, 'i_can');

  // JSON on the status topic is accepted too (online flag + wiring)
  fake.emit(
    'message',
    'cando/cando_ev6/status',
    Buffer.from(JSON.stringify({ online: false, can0: 'm_can', can1: 'none' }))
  );
  assert.equal(client.deviceOnline, false);
  assert.equal(client.getDeviceMeta()?.can1, 'none');
  fake.emit('message', 'cando/cando_ev6/status', Buffer.from('online'));
  assert.equal(client.deviceOnline, true);

  // Retained / live entity states
  fake.emit('message', 'cando/cando_ev6/state/door_locks', Buffer.from('Locked / Lock'));
  fake.emit('message', 'cando/cando_ev6/state/bms_display_soc', Buffer.from('81%'));
  assert.deepEqual(updates, [
    ['door_locks', 'Locked / Lock'],
    ['bms_display_soc', '81%'],
  ]);
  assert.equal(client.getStates().door_locks, 'Locked / Lock');

  // Outbound entity command
  const sent = await client.sendCommand('door_locks', 'unlock');
  assert.equal(sent, true);
  assert.deepEqual(fake.published, [{ topic: 'cando/cando_ev6/set/door_locks', message: 'unlock' }]);

  fake.emit('message', 'cando/cando_ev6/status', Buffer.from('offline'));
  assert.equal(client.deviceOnline, false);

  await client.disconnect();
  assert.equal(fake.ended, true);
  assert.equal(client.connected, false);
  assert.equal(client.getDeviceMeta()?.can0, undefined);
});

test('LanWsRemoteClient hydrates /api/states + /api/system/status, receives /ws frames, and posts /api/command', async () => {
  const requests: Array<{ url: string; method: string; body?: string }> = [];
  let wsInstance: FakeWs | null = null;

  class FakeWs implements WebSocketLike {
    readyState = 1;
    onopen: ((ev?: unknown) => void) | null = null;
    onclose: ((ev?: unknown) => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    closed = false;

    constructor(public readonly url: string) {
      wsInstance = this;
      queueMicrotask(() => this.onopen?.());
    }

    close(): void {
      this.closed = true;
    }
  }

  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    requests.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });
    if (url.endsWith('/api/system/status')) {
      return new Response(
        JSON.stringify({
          device_id: 'cando_ev6_lan',
          can_do_version: '2026.12.15-r001',
          vbat_volts: 12.8,
          min_12v_gate_enabled: true,
          min_12v_gate_voltage: 11.7,
          low_vbat_cutoff_volts: 11.1,
          mitm_bridge_enabled: true,
          can0: { assigned_bus: 'm_can', online: true },
          can1: { assigned_bus: 'm_can', online: true },
          relays: {
            paired_count: 1,
            ready_count: 1,
            remote_buses: {
              i_can: { relay_id: 'AABBCCDDEEFF', port: 0, ready: true },
            },
          },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/api/states')) {
      return new Response(
        JSON.stringify([
          { entity: 'door_locks', state: 'Locked / Lock' },
          { entity: 'bms_display_soc', state: '74%' },
        ]),
        { status: 200 }
      );
    }
    if (url.endsWith('/api/command')) {
      return new Response(JSON.stringify({ status: 'queued' }), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const client = new LanWsRemoteClient({
    baseUrl: '192.168.1.42',
    fetchImpl: fakeFetch,
    WebSocketCtor: FakeWs,
  });

  const liveUpdates: Array<[string, string]> = [];
  client.onStateUpdate((e, v) => liveUpdates.push([e, v]));

  await client.connect();
  assert.equal(client.connected, true);
  assert.equal(client.getDeviceMeta()?.deviceId, 'cando_ev6_lan');
  assert.equal(client.getDeviceMeta()?.vbat, 12.8);
  assert.equal(client.getDeviceMeta()?.min_12v_gate_enabled, true);
  assert.equal(client.getDeviceMeta()?.min_12v_gate_voltage, 11.7);
  assert.equal(client.getDeviceMeta()?.low_vbat_cutoff_volts, 11.1);
  assert.equal(client.getDeviceMeta()?.can0, 'm_can');
  assert.equal(client.getDeviceMeta()?.can1, 'm_can');
  assert.equal(client.getDeviceMeta()?.mitm_bridge_enabled, true);
  assert.deepEqual(client.getDeviceMeta()?.remote_buses, {
    i_can: { relay_id: 'aabbccddeeff', port: 0 },
  });
  assert.equal(client.getStates().bms_display_soc, '74%');
  assert.ok(wsInstance);
  assert.equal((wsInstance as FakeWs).url, 'ws://192.168.1.42/ws');

  // Incoming WebSocket live state update
  (wsInstance as FakeWs).onmessage?.({
    data: JSON.stringify({ type: 'state', entity: 'remote_climate_state', state: 'Remote Climate Active' }),
  });
  assert.deepEqual(liveUpdates, [['remote_climate_state', 'Remote Climate Active']]);

  // Outbound command via POST /api/command
  const ok = await client.sendCommand('remote_climate_tmu', '{"action":"stop"}');
  assert.equal(ok, true);
  const cmdReq = requests.find((r) => r.url.endsWith('/api/command'));
  assert.ok(cmdReq);
  assert.equal(cmdReq.method, 'POST');
  assert.deepEqual(JSON.parse(cmdReq.body!), {
    entity: 'remote_climate_tmu',
    command: '{"action":"stop"}',
  });

  await client.disconnect();
  assert.equal((wsInstance as FakeWs).closed, true);
});

test('LanWsRemoteClient falls back to /api/preferences for 12V gate settings on older firmware', async () => {
  class FakeWs implements WebSocketLike {
    readyState = 1;
    onopen: ((ev?: unknown) => void) | null = null;
    onclose: ((ev?: unknown) => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    constructor(public readonly url: string) {
      queueMicrotask(() => this.onopen?.());
    }
    close(): void {}
  }

  const requestedUrls: string[] = [];
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.endsWith('/api/system/status')) {
      return new Response(
        JSON.stringify({
          device_id: 'cando_old_fw',
          vbat_volts: 11.9,
          low_vbat_cutoff_volts: 0,
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/api/preferences')) {
      return new Response(
        JSON.stringify({
          min_12v_gate_enabled: false,
          min_12v_gate_voltage: 11.6,
          low_vbat_cutoff_volts: 11.0,
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/api/states')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const client = new LanWsRemoteClient({
    baseUrl: '192.168.1.43',
    fetchImpl: fakeFetch,
    WebSocketCtor: FakeWs,
  });

  await client.connect();
  assert.ok(requestedUrls.some((u) => u.endsWith('/api/preferences')));
  assert.equal(client.getDeviceMeta()?.min_12v_gate_enabled, false);
  assert.equal(client.getDeviceMeta()?.min_12v_gate_voltage, 11.6);
  assert.equal(client.getDeviceMeta()?.low_vbat_cutoff_volts, 0);
  await client.disconnect();
});

test('MemoryCredentialStore isolates remote secrets from BLE device credentials', async () => {
  const store = new MemoryCredentialStore();
  await store.setSecret('remote_mqtt_password', 's3cr3t!');
  assert.equal(await store.getSecret('remote_mqtt_password'), 's3cr3t!');
  assert.deepEqual(await store.listDeviceIds(), []);
  await store.removeSecret('remote_mqtt_password');
  assert.equal(await store.getSecret('remote_mqtt_password'), null);
});

test('buildFallbackRemoteCatalog entities all exist in canonical catalog/can_do_catalog.json', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const catalogPath = path.resolve(here, '../../../catalog/can_do_catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8')) as {
    commands?: Array<{ id?: string }>;
  };
  const catalogIds = new Set((catalog.commands ?? []).map((c) => c.id).filter(Boolean));
  const fallbackIds = new Set(buildFallbackRemoteCatalog().map((ent) => ent.id));
  for (const ent of buildFallbackRemoteCatalog()) {
    assert.ok(catalogIds.has(ent.id), `Fallback entity '${ent.id}' missing from canonical catalog`);
  }
  assert.ok(fallbackIds.has('remote_charging_tmu'));
  assert.ok(fallbackIds.has('ev_charge_cable_connected'));
});
