import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  uploadCatalogToDevice,
  createCatalogSyncQueue,
  shouldSkipStartupCatalogFetch,
} from './catalogSync.js';
import type { Catalog } from '../types/catalog.js';

const SAMPLE_CATALOG: Catalog = {
  can_do_version: '2026.12.20-r002',
  vehicles: [
    {
      id: 'ev6_gtline',
      name: 'Kia EV6 GT-Line',
      family: 'ev6',
      make: 'Kia',
      model: 'EV6',
      trim: 'GT-Line',
      region: 'US',
      features: [],
    },
  ],
  commands: [
    {
      id: 'test_cmd',
      name: 'Test Command',
      category: 'body',
      subcategory: 'doors',
      can_id: '0x123',
      bus: 0,
      roles: ['trigger'],
    },
  ],
};

test('uploadCatalogToDevice uploads minified JSON with X-No-Reboot and skips extra reload when inline hot_reloaded=true', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(
      JSON.stringify({ status: 'success', hot_reloaded: true, entities: 1 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const result = await uploadCatalogToDevice(SAMPLE_CATALOG, {
    targetHost: 'http://192.168.4.1',
    fetchImpl: fakeFetch,
  });

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.hotReloaded, true);
  assert.strictEqual(result.entities, 1);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, 'http://192.168.4.1/api/upload');
  assert.strictEqual(calls[0].init?.method, 'POST');
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.strictEqual(headers['X-File-Path'], '/spiffs/catalog.json');
  assert.strictEqual(headers['X-No-Reboot'], '1');
  assert.strictEqual(calls[0].init?.body, JSON.stringify(SAMPLE_CATALOG));
});

test('uploadCatalogToDevice falls back to /api/system/control reload_catalog on legacy firmware without hot_reloaded', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/api/upload')) {
      return new Response(
        JSON.stringify({ status: 'success', message: 'File saved successfully.' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({ status: 'ok', entities: 42 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const result = await uploadCatalogToDevice(SAMPLE_CATALOG, {
    targetHost: 'http://192.168.4.1',
    fetchImpl: fakeFetch,
  });

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.hotReloaded, true);
  assert.strictEqual(result.entities, 42);
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[1].url, 'http://192.168.4.1/api/system/control');
  assert.deepStrictEqual(JSON.parse(String(calls[1].init?.body)), { action: 'reload_catalog' });
});

test('uploadCatalogToDevice surfaces HTTP 413 and reload failures cleanly', async () => {
  const fullFetch = (async () =>
    new Response('File exceeds available LittleFS free space', { status: 413 })) as typeof fetch;
  const fullResult = await uploadCatalogToDevice(SAMPLE_CATALOG, {
    targetHost: 'http://192.168.4.1',
    fetchImpl: fullFetch,
  });
  assert.strictEqual(fullResult.ok, false);
  assert.match(fullResult.error || '', /LittleFS free space/i);

  const badReloadFetch = (async (url: string | URL | Request) => {
    if (String(url).endsWith('/api/upload')) {
      return new Response(JSON.stringify({ status: 'success' }), { status: 200 });
    }
    return new Response(JSON.stringify({ status: 'fail', entities: 0 }), { status: 200 });
  }) as typeof fetch;
  const badReloadResult = await uploadCatalogToDevice(SAMPLE_CATALOG, {
    targetHost: 'http://192.168.4.1',
    fetchImpl: badReloadFetch,
  });
  assert.strictEqual(badReloadResult.ok, false);
  assert.match(badReloadResult.error || '', /parse\/reload/i);
});

test('createCatalogSyncQueue serializes and coalesces rapid concurrent catalog edits', async () => {
  const seenVersions: string[] = [];
  let releaseFirst!: () => void;
  const firstDone = new Promise<void>(resolve => {
    releaseFirst = resolve;
  });

  const queue = createCatalogSyncQueue(async (cat) => {
    seenVersions.push(cat.can_do_version);
    if (seenVersions.length === 1) {
      await firstDone;
    }
    return { ok: true, hotReloaded: true };
  });

  const p1 = queue.enqueue({ ...SAMPLE_CATALOG, can_do_version: 'v1' });
  const p2 = queue.enqueue({ ...SAMPLE_CATALOG, can_do_version: 'v2' });
  const p3 = queue.enqueue({ ...SAMPLE_CATALOG, can_do_version: 'v3' });

  releaseFirst();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r3.ok, true);
  // v2 was superseded by v3 while v1 was in-flight, so only v1 then v3 were uploaded
  assert.deepStrictEqual(seenVersions, ['v1', 'v3']);
});

test('shouldSkipStartupCatalogFetch preserves unsynced local edits and refreshes once synced', () => {
  assert.strictEqual(
    shouldSkipStartupCatalogFetch({ dirtyFlag: 'true', hasLegacyDrafts: false }),
    true
  );
  assert.strictEqual(
    shouldSkipStartupCatalogFetch({ dirtyFlag: 'false', hasLegacyDrafts: true }),
    false
  );
  assert.strictEqual(
    shouldSkipStartupCatalogFetch({ dirtyFlag: null, hasLegacyDrafts: true }),
    true
  );
  assert.strictEqual(
    shouldSkipStartupCatalogFetch({ dirtyFlag: null, hasLegacyDrafts: false }),
    false
  );
});
