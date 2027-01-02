import type { ConnectResult } from './client';
import type { DeviceInfo } from './protocol';
import type { LastKnownSnapshot } from './snapshots';

export interface BleReconnectTarget {
  deviceId: string;
  bleDeviceId: string;
}

export interface AutoResumeCheckInput {
  isNative: boolean;
  bleTarget: BleReconnectTarget | null;
  onboardingCompletedDevices: readonly string[];
}

export function shouldAutoResumeDashboard(input: AutoResumeCheckInput): boolean {
  if (!input.isNative || !input.bleTarget) return false;
  if (!input.bleTarget.deviceId.trim() || !input.bleTarget.bleDeviceId.trim()) return false;
  return input.onboardingCompletedDevices.includes(input.bleTarget.deviceId);
}

export function buildCachedDeviceInfo(input: {
  deviceId: string;
  snapshot?: LastKnownSnapshot | null;
  cachedCatalogVersion?: string;
}): DeviceInfo {
  return {
    v: 1,
    fw: input.snapshot?.firmware || '',
    cat_ver: input.cachedCatalogVersion || input.snapshot?.catalogVersion || '',
    id: input.deviceId,
    paired: true,
    pairing: false,
    unprov: false,
    wifi: false,
    ip: '',
    mdns: '',
    vbat: 0,
  };
}

export type BleReconnectOutcome =
  | { status: 'connected'; bleDeviceId: string; result: ConnectResult }
  | { status: 'cancelled' }
  | { status: 'failed'; error: unknown };

export interface ConnectBleWithRetryOptions {
  target: BleReconnectTarget;
  initialDelayMs?: number;
  retryDelaysMs?: readonly number[];
  scanFallbackTimeoutMs?: number;
  isCancelled?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  initialize: () => Promise<void>;
  connect: (bleDeviceId: string) => Promise<ConnectResult>;
  findByScan?: (timeoutMs: number) => Promise<string | null>;
}

const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [500, 900];
const DEFAULT_SCAN_FALLBACK_TIMEOUT_MS = 3_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Reconnects to a previously paired BLE device with bounded retries and an optional
 * targeted scan fallback (to refresh Android's GATT cache or recover rotated iOS UUIDs).
 * Aborts immediately between steps whenever `isCancelled()` becomes true.
 */
export async function connectBleWithRetry(
  options: ConnectBleWithRetryOptions
): Promise<BleReconnectOutcome> {
  const {
    target,
    initialDelayMs = 0,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    scanFallbackTimeoutMs = DEFAULT_SCAN_FALLBACK_TIMEOUT_MS,
    isCancelled = () => false,
    sleep = defaultSleep,
    initialize,
    connect,
    findByScan,
  } = options;

  if (isCancelled()) return { status: 'cancelled' };

  if (initialDelayMs > 0) {
    await sleep(initialDelayMs);
    if (isCancelled()) return { status: 'cancelled' };
  }

  let lastError: unknown = new Error('Bluetooth connection failed');
  try {
    await initialize();
  } catch (err) {
    if (isCancelled()) return { status: 'cancelled' };
    return { status: 'failed', error: err };
  }
  if (isCancelled()) return { status: 'cancelled' };

  const attemptDelays: number[] = [0, ...retryDelaysMs];
  for (const delayMs of attemptDelays) {
    if (isCancelled()) return { status: 'cancelled' };
    if (delayMs > 0) {
      await sleep(delayMs);
      if (isCancelled()) return { status: 'cancelled' };
    }
    try {
      const result = await connect(target.bleDeviceId);
      if (isCancelled()) return { status: 'cancelled' };
      return { status: 'connected', bleDeviceId: target.bleDeviceId, result };
    } catch (err) {
      lastError = err;
    }
  }

  if (findByScan && scanFallbackTimeoutMs > 0 && !isCancelled()) {
    try {
      const discoveredBleId = await findByScan(scanFallbackTimeoutMs);
      if (isCancelled()) return { status: 'cancelled' };
      if (discoveredBleId) {
        const result = await connect(discoveredBleId);
        if (isCancelled()) return { status: 'cancelled' };
        return { status: 'connected', bleDeviceId: discoveredBleId, result };
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (isCancelled()) return { status: 'cancelled' };
  return { status: 'failed', error: lastError };
}
