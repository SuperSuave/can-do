export interface FirmwareUpdateInfo {
  currentVersion: string;
  currentCatalogVersion: string;
  latestVersion: string;
  releaseName?: string;
  notes?: string;
  publishedAt?: string;
  hasUpdate: boolean;
  source: 'device' | 'github' | 'unknown';
  error?: string;
  checkedAtMs: number;
  canInstallFromPhone: boolean;
  blockedReason?: string | null;
}

export interface FirmwareUpdateCheckParams {
  currentFirmware: string;
  currentCatalog?: string;
  deviceHost?: string | null;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  /** Delay between device status polls after asking the device to check (tests can shorten it). */
  pollIntervalMs?: number;
  /** Maximum status polls after asking the device to check. */
  maxCheckPolls?: number;
}

interface DeviceUpdateStatusLike {
  state?: string;
  stage?: string;
  progress?: number;
  message?: string;
  error?: string;
  busy?: boolean;
  auto_install_blocked_reason?: string;
  schedule?: { time?: string };
  installed?: { firmware?: string; catalog?: string; frontend?: string };
  available?: {
    has_update?: boolean;
    version?: string;
    firmware?: boolean;
    catalog?: boolean;
    frontend?: boolean;
  };
}

const GITHUB_LATEST_RELEASE_URL = 'https://api.github.com/repos/SuperSuave/can-do/releases/latest';

/**
 * Compares CalVer/SemVer-like version strings (e.g. 2026.12.22-r001).
 * Returns true only when `remote` is newer than `current`.
 */
export function isFirmwareVersionNewer(remote: string, current: string): boolean {
  const cleanRemote = (remote || '').replace(/^v/i, '').trim();
  const cleanCurrent = (current || '').replace(/^v/i, '').trim();
  if (!cleanRemote || !cleanCurrent || cleanRemote === cleanCurrent) return false;

  const rTokens = cleanRemote.split(/[-.+]/);
  const cTokens = cleanCurrent.split(/[-.+]/);
  const maxLen = Math.max(rTokens.length, cTokens.length);

  for (let i = 0; i < maxLen; i++) {
    const rTok = rTokens[i] || '';
    const cTok = cTokens[i] || '';
    if (rTok === cTok) continue;
    const rNum = Number.parseInt(rTok, 10);
    const cNum = Number.parseInt(cTok, 10);
    const rIsNum = !Number.isNaN(rNum) && String(rNum) === rTok;
    const cIsNum = !Number.isNaN(cNum) && String(cNum) === cTok;
    if (rIsNum && cIsNum) {
      if (rNum !== cNum) return rNum > cNum;
      continue;
    }
    const cmp = rTok.localeCompare(cTok, undefined, { numeric: true });
    if (cmp !== 0) return cmp > 0;
  }
  return false;
}

/** Mirrors frontend/src/services/updateService.ts formatAutoUpdateBlockReason. */
export function formatUpdateBlockReason(reason?: string, scheduleTime = '03:00'): string | null {
  switch (reason) {
    case 'wifi_disconnected':
      return 'The device is not connected to Wi-Fi with internet access';
    case 'vehicle_driving':
      return 'Paused while the car is moving or in gear';
    case 'ignition_on':
      return 'Waiting for the car to turn off before installing';
    case 'vehicle_awake':
      return 'Waiting for the car to go to sleep (parked)';
    case 'low_vbat':
      return 'Paused — 12V battery voltage is too low for a safe update';
    case 'time_unsynced':
      return 'Waiting for the clock to sync before checking the overnight window';
    case 'outside_schedule_window':
      return `Armed — waiting for 2-hour off-hours window starting at ${scheduleTime}`;
    case 'gvret_active':
      return 'Paused while SavvyCAN is connected';
    case 'low_heap':
      return 'Delayed — waiting for enough free memory';
    case 'backoff_active':
      return 'The last automatic install failed. Waiting before retry.';
    case 'max_retries_reached':
      return 'Automatic install paused after repeated failures for this version';
    case 'ota_busy':
      return 'An update or restart is already in progress';
    default:
      return null;
  }
}

function normalizeVersion(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().replace(/^v/i, '') : '';
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  return fallback;
}

function resolveBaseUrl(host: string): string {
  const clean = host.trim().replace(/\/+$/, '');
  if (!clean) return '';
  return /^https?:\/\//i.test(clean) ? clean : `http://${clean}`;
}

function getFetch(fetchImpl?: typeof fetch): typeof fetch | null {
  if (fetchImpl) return fetchImpl;
  return typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

async function readDeviceStatus(
  host: string,
  fetchImpl: typeof fetch
): Promise<DeviceUpdateStatusLike | null> {
  const base = resolveBaseUrl(host);
  if (!base) return null;
  try {
    const res = await fetchImpl(`${base}/api/updates/status`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as DeviceUpdateStatusLike | null;
    if (data && typeof data === 'object' && data.installed && data.available) {
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

async function requestDeviceUpdateCheck(
  host: string,
  fetchImpl: typeof fetch,
  pollIntervalMs: number,
  maxPolls: number
): Promise<DeviceUpdateStatusLike | null> {
  const base = resolveBaseUrl(host);
  if (!base) return null;
  try {
    const res = await fetchImpl(`${base}/api/updates/check`, { method: 'POST' });
    if (res.status === 404 || res.status === 503) return null;
    if (!res.ok && res.status !== 409) return null;
    for (let i = 0; i < maxPolls; i++) {
      await delay(pollIntervalMs);
      const st = await readDeviceStatus(host, fetchImpl);
      if (st && st.busy && st.state === 'idle') return null;
      if (st && !st.busy && st.state !== 'checking') return st;
    }
    return await readDeviceStatus(host, fetchImpl);
  } catch {
    return null;
  }
}

function buildUnknownInfo(
  params: FirmwareUpdateCheckParams,
  nowMs: number,
  error: string
): FirmwareUpdateInfo {
  return {
    currentVersion: params.currentFirmware || 'unknown',
    currentCatalogVersion: params.currentCatalog || '',
    latestVersion: '',
    hasUpdate: false,
    source: 'unknown',
    error,
    checkedAtMs: nowMs,
    canInstallFromPhone: false,
    blockedReason: null,
  };
}

async function checkDeviceUpdate(
  host: string,
  params: FirmwareUpdateCheckParams,
  nowMs: number,
  fetchImpl: typeof fetch
): Promise<FirmwareUpdateInfo | null> {
  let status = await readDeviceStatus(host, fetchImpl);
  if (!status) return null;

  const needsCheck = !status.available?.has_update && status.state === 'idle' && !status.busy;
  if (needsCheck) {
    const refreshed = await requestDeviceUpdateCheck(
      host,
      fetchImpl,
      params.pollIntervalMs ?? 700,
      params.maxCheckPolls ?? 20
    );
    if (refreshed) status = refreshed;
  }

  const currentVersion = status.installed?.firmware || params.currentFirmware || 'unknown';
  const latestVersion =
    normalizeVersion(status.available?.version) ||
    normalizeVersion(status.installed?.firmware) ||
    currentVersion;
  const hasUpdate =
    Boolean(status.available?.has_update) ||
    (latestVersion !== 'unknown' &&
      currentVersion !== 'unknown' &&
      isFirmwareVersionNewer(latestVersion, currentVersion));
  const blockedReason = formatUpdateBlockReason(
    status.auto_install_blocked_reason,
    status.schedule?.time || '03:00'
  );

  return {
    currentVersion,
    currentCatalogVersion: status.installed?.catalog || params.currentCatalog || '',
    latestVersion,
    releaseName: latestVersion && latestVersion !== 'unknown' ? `CAN Do ${latestVersion}` : undefined,
    hasUpdate,
    source: 'device',
    checkedAtMs: nowMs,
    canInstallFromPhone: true,
    blockedReason: blockedReason ?? null,
  };
}

async function checkGitHubUpdate(
  params: FirmwareUpdateCheckParams,
  nowMs: number,
  fetchImpl: typeof fetch | null
): Promise<FirmwareUpdateInfo> {
  if (!fetchImpl) {
    return buildUnknownInfo(params, nowMs, 'No network access on this device');
  }

  try {
    const res = await fetchImpl(GITHUB_LATEST_RELEASE_URL, {
      headers: { Accept: 'application/vnd.github.v3+json' },
    });
    if (!res.ok) {
      throw new Error(`GitHub returned HTTP ${res.status}`);
    }
    const release = (await res.json()) as Record<string, unknown>;
    const latestVersion = normalizeVersion(release.tag_name) || normalizeVersion(release.name);
    if (!latestVersion) {
      throw new Error('The latest release has no version tag');
    }
    const currentVersion = params.currentFirmware || 'unknown';
    const hasUpdate =
      currentVersion !== 'unknown' && currentVersion !== ''
        ? isFirmwareVersionNewer(latestVersion, currentVersion)
        : false;

    return {
      currentVersion,
      currentCatalogVersion: params.currentCatalog || '',
      latestVersion,
      releaseName:
        typeof release.name === 'string' && release.name.trim() ? release.name.trim() : undefined,
      notes: typeof release.body === 'string' && release.body.trim() ? release.body.trim() : undefined,
      publishedAt: typeof release.published_at === 'string' ? release.published_at : undefined,
      hasUpdate,
      source: 'github',
      checkedAtMs: nowMs,
      canInstallFromPhone: false,
      blockedReason: null,
    };
  } catch (err) {
    return buildUnknownInfo(params, nowMs, errorMessage(err, 'Could not check GitHub for updates'));
  }
}

export async function checkFirmwareUpdate(
  params: FirmwareUpdateCheckParams
): Promise<FirmwareUpdateInfo> {
  const nowMs = params.nowMs ?? Date.now();
  const host = (params.deviceHost || '').trim();
  const fetchImpl = getFetch(params.fetchImpl);
  if (host && fetchImpl) {
    try {
      const deviceInfo = await checkDeviceUpdate(host, params, nowMs, fetchImpl);
      if (deviceInfo) return deviceInfo;
    } catch {
      // Fall through to the GitHub release check.
    }
  }
  return checkGitHubUpdate(params, nowMs, fetchImpl);
}

export interface RunFirmwareUpdateParams {
  deviceHost: string;
  onProgress?: (percent: number, message: string) => void;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  maxPolls?: number;
}

export async function runFirmwareUpdateFromPhone(
  params: RunFirmwareUpdateParams
): Promise<{ ok: boolean; message: string }> {
  const host = (params.deviceHost || '').trim();
  const base = resolveBaseUrl(host);
  const fetchImpl = getFetch(params.fetchImpl);
  if (!base || !fetchImpl) {
    return {
      ok: false,
      message: 'Connect CAN Do to home Wi-Fi to install the update from the phone.',
    };
  }

  const pollIntervalMs = params.pollIntervalMs ?? 1000;
  const maxPolls = params.maxPolls ?? 240;

  try {
    let res: Response;
    try {
      res = await fetchImpl(`${base}/api/updates/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          components: { frontend: true, catalog: true, firmware: true },
          force: false,
        }),
      });
    } catch {
      return {
        ok: false,
        message:
          'This device cannot start the update on its own. Open the web update page to install it.',
      };
    }

    if (res.status === 404 || res.status === 503) {
      return {
        ok: false,
        message:
          'This device cannot start the update on its own. Open the web update page to install it.',
      };
    }
    if (!res.ok && res.status !== 409) {
      let msg = `Device update failed (HTTP ${res.status})`;
      try {
        const errJson = (await res.json()) as { message?: string };
        if (errJson?.message) msg = errJson.message;
      } catch {
        // Keep the HTTP status message.
      }
      return { ok: false, message: msg };
    }

    const startedWith409 = res.status === 409;
    params.onProgress?.(5, 'CAN Do started the update…');
    let lastPct = 5;
    let lastStage = 'checking';
    let idlePolls = 0;

    for (let i = 0; i < maxPolls; i++) {
      await delay(pollIntervalMs);
      const st = await readDeviceStatus(host, fetchImpl);
      if (!st) {
        if (lastStage === 'firmware' || lastStage === 'rebooting' || lastPct >= 80) {
          params.onProgress?.(100, 'Firmware installed. CAN Do is rebooting…');
          return { ok: true, message: 'Update installed. CAN Do is rebooting.' };
        }
        continue;
      }

      if (st.state === 'idle' && (st.busy || startedWith409)) {
        idlePolls++;
        if (st.busy || idlePolls >= 2) {
          return {
            ok: false,
            message:
              'This device cannot start the update on its own. Open the web update page to install it.',
          };
        }
        continue;
      }

      const stage = st.stage || 'checking';
      lastStage = stage;
      if (typeof st.progress === 'number' && (st.progress > 0 || st.state !== 'idle')) {
        lastPct = st.progress;
      }
      params.onProgress?.(
        Math.max(0, Math.min(100, Math.round(lastPct))),
        st.message || 'Updating on device…'
      );

      if (st.state === 'rebooting' || st.stage === 'rebooting') {
        return { ok: true, message: 'Update installed. CAN Do is rebooting.' };
      }
      if (st.state === 'complete' || st.stage === 'complete') {
        return { ok: true, message: 'Update complete.' };
      }
      if (st.state === 'error' || (st.error && st.error.length > 0 && !st.busy)) {
        return {
          ok: false,
          message: st.error || st.message || 'The device update failed. Open the web update page.',
        };
      }
    }

    return {
      ok: false,
      message: 'Timed out waiting for the update. Check the device, then try again.',
    };
  } catch (err) {
    return { ok: false, message: errorMessage(err, 'The update failed') };
  }
}
