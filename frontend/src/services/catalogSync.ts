/**
 * Catalog Device Sync Service
 *
 * Persists user catalog edits and imports directly to the CAN Do ESP32 LittleFS
 * (`/spiffs/catalog.json`) and hot-reloads the firmware CAN engine without rebooting.
 */

import { Catalog } from '../types/catalog';
import { resolveDeviceBaseUrl } from '../utils/hostUtils';

export const STORAGE_KEY_CATALOG_DIRTY = 'can_do_catalog_dirty';

export type CatalogSyncStatus = 'idle' | 'syncing' | 'synced' | 'error';

export interface CatalogSyncResult {
  ok: boolean;
  skipped?: boolean;
  hotReloaded?: boolean;
  entities?: number;
  error?: string;
}

export interface UploadCatalogOptions {
  targetHost?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Determines whether startup catalog fetch from the device/static host should be skipped
 * to avoid clobbering unsynced local edits.
 */
export function shouldSkipStartupCatalogFetch(params: {
  dirtyFlag: string | null;
  hasLegacyDrafts: boolean;
}): boolean {
  if (params.dirtyFlag === 'true') return true;
  if (params.dirtyFlag === 'false') return false;
  return params.hasLegacyDrafts;
}

/**
 * Uploads the catalog JSON (minified) to `/spiffs/catalog.json` on the CAN Do dongle
 * with `X-No-Reboot: 1` and ensures the firmware hot-reloads the catalog in RAM.
 */
export async function uploadCatalogToDevice(
  catalog: Catalog,
  options: UploadCatalogOptions = {}
): Promise<CatalogSyncResult> {
  const fetchFn = options.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!fetchFn) {
    return { ok: false, skipped: true, error: 'Fetch API unavailable' };
  }

  const targetHost =
    options.targetHost !== undefined
      ? options.targetHost
      : typeof localStorage !== 'undefined'
      ? localStorage.getItem('cando_device_host')
      : null;

  const baseUrl = resolveDeviceBaseUrl(targetHost);

  if (
    typeof window !== 'undefined' &&
    window.location?.protocol === 'https:' &&
    baseUrl.startsWith('http://')
  ) {
    return {
      ok: false,
      skipped: true,
      error: 'Direct HTTP device sync is blocked from HTTPS pages.',
    };
  }

  const minified = JSON.stringify(catalog);
  const timeoutMs = options.timeoutMs ?? 25000;

  try {
    const uploadRes = await fetchFn(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: {
        'X-File-Path': '/spiffs/catalog.json',
        'X-No-Reboot': '1',
        'Content-Type': 'application/json',
      },
      body: minified,
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(timeoutMs)
        : undefined,
    });

    if (!uploadRes.ok) {
      const text = (await uploadRes.text().catch(() => '')).trim();
      if (uploadRes.status === 413) {
        return {
          ok: false,
          error: text || 'Catalog exceeds available LittleFS free space on device (HTTP 413).',
        };
      }
      if (uploadRes.status === 400) {
        return {
          ok: false,
          error: text || 'Device rejected catalog JSON payload (HTTP 400).',
        };
      }
      if (uploadRes.status === 408) {
        return {
          ok: false,
          error: text || 'Device timed out receiving catalog upload (HTTP 408).',
        };
      }
      return {
        ok: false,
        error: `HTTP ${uploadRes.status}: ${text || uploadRes.statusText || 'Upload failed'}`,
      };
    }

    let uploadData: any = null;
    try {
      uploadData = await uploadRes.json();
    } catch {
      uploadData = null;
    }

    // Newer firmware hot-reloads inline when X-No-Reboot: 1 is set on /spiffs/catalog.json
    if (uploadData && uploadData.hot_reloaded === true) {
      return {
        ok: true,
        hotReloaded: true,
        entities: typeof uploadData.entities === 'number' ? uploadData.entities : undefined,
      };
    }

    // Older firmware (or if inline reload reported false): explicitly trigger hot-reload
    const reloadRes = await fetchFn(`${baseUrl}/api/system/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reload_catalog' }),
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(15000)
        : undefined,
    });

    if (!reloadRes.ok) {
      const text = (await reloadRes.text().catch(() => '')).trim();
      return {
        ok: false,
        error: `Catalog written to flash, but hot-reload failed (HTTP ${reloadRes.status}${text ? `: ${text}` : ''}).`,
      };
    }

    let reloadData: any = null;
    try {
      reloadData = await reloadRes.json();
    } catch {
      reloadData = null;
    }

    if (reloadData && reloadData.status === 'fail') {
      return {
        ok: false,
        error: 'Catalog written to flash, but device failed to parse/reload it.',
      };
    }

    return {
      ok: true,
      hotReloaded: true,
      entities: typeof reloadData?.entities === 'number' ? reloadData.entities : undefined,
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      ok: false,
      error: isTimeout
        ? 'Timed out writing catalog to CAN Do device.'
        : err?.message || 'Could not reach CAN Do device.',
    };
  }
}

export interface CatalogSyncQueue {
  enqueue: (catalog: Catalog) => Promise<CatalogSyncResult>;
}

/**
 * Serializes catalog uploads so rapid edits never race on ESP32 LittleFS.
 * If multiple edits happen while an upload is in flight, only the latest catalog is sent next.
 */
export function createCatalogSyncQueue(
  syncFn: (catalog: Catalog) => Promise<CatalogSyncResult> = uploadCatalogToDevice
): CatalogSyncQueue {
  let inFlight = false;
  let pendingCatalog: Catalog | null = null;
  let pendingResolvers: Array<(result: CatalogSyncResult) => void> = [];

  const drain = async () => {
    inFlight = true;
    try {
      while (pendingCatalog !== null) {
        const nextCatalog = pendingCatalog;
        const resolvers = pendingResolvers;
        pendingCatalog = null;
        pendingResolvers = [];

        const result = await syncFn(nextCatalog);
        for (const resolve of resolvers) {
          resolve(result);
        }
      }
    } finally {
      inFlight = false;
    }
  };

  return {
    enqueue(catalog: Catalog): Promise<CatalogSyncResult> {
      return new Promise<CatalogSyncResult>((resolve) => {
        pendingCatalog = catalog;
        pendingResolvers.push(resolve);
        if (!inFlight) {
          void drain();
        }
      });
    },
  };
}
