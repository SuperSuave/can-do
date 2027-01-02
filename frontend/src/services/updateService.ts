/**
 * Update Engine & Staging Pipeline
 * Strictly executes updates in sequence:
 * 1. Web Front-End (no reboot, cleans stale assets)
 * 2. Message Catalog (data definitions)
 * 3. Firmware Binary (final OTA write + device reboot)
 */

import { UpdateComponentSelection } from '../types/settings';
import { resolveDeviceBaseUrl } from '../utils/hostUtils';

export interface UpdateCheckResult {
  has_update: boolean;
  is_rebuild?: boolean;
  version: string;
  release_name?: string;
  published_at?: string;
  notes?: string;
  components: {
    frontend: boolean;
    catalog: boolean;
    firmware: boolean;
  };
  assets: {
    firmware_url?: string;
    catalog_url?: string;
    frontend_manifest_url?: string;
    s3_firmware_url?: string;
    s3_devkit_firmware_url?: string;
  };
}

export interface DeviceUpdateStatus {
  state: 'idle' | 'checking' | 'updating' | 'rebooting' | 'complete' | 'error' | string;
  stage: UpdateStage | string;
  progress: number;
  message: string;
  error: string;
  busy: boolean;
  target: 'esp32s3' | 'esp32s3-devkit' | string;
  policy: 'auto' | 'prompt' | 'manual' | string;
  auto_install_blocked_reason: string;
  components: {
    frontend: boolean;
    catalog: boolean;
    firmware: boolean;
    relays?: boolean;
  };
  schedule: {
    enabled: boolean;
    time: string;
    window_minutes?: number;
  };
  installed: {
    firmware: string;
    catalog: string;
    frontend: string;
  };
  available: {
    has_update: boolean;
    version: string;
    frontend: boolean;
    catalog: boolean;
    firmware: boolean;
    relays?: boolean;
    firmware_url?: string;
    catalog_url?: string;
    frontend_manifest_url?: string;
  };
  last_check_epoch: number;
  last_check_ok: boolean;
  last_check_error: string;
}

export function formatAutoUpdateBlockReason(reason?: string, scheduleTime = '03:00'): string | null {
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
    case 'relay_offline':
      return 'Waiting for the paired relay to come online over Bluetooth';
    case 'relay_low_vbat':
      return 'Paused — paired relay 12V battery voltage is too low for a safe update';
    default:
      return null;
  }
}

export function deviceStatusToUpdateCheckResult(
  devStatus: DeviceUpdateStatus,
  existingNotes?: { release_name?: string; notes?: string; published_at?: string }
): UpdateCheckResult {
  const version = devStatus.available?.version || devStatus.installed?.firmware || '';
  const isDevkit = (devStatus.target || '').toLowerCase().includes('devkit');
  const s3Url = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/can-do-esp32s3.bin`;
  const s3DevkitUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/can-do-esp32s3-devkit.bin`;
  return {
    has_update: Boolean(devStatus.available?.has_update),
    version,
    release_name: existingNotes?.release_name || (version ? `CAN Do ${version}` : undefined),
    published_at: existingNotes?.published_at,
    notes: existingNotes?.notes,
    components: {
      frontend: Boolean(devStatus.available?.frontend),
      catalog: Boolean(devStatus.available?.catalog),
      firmware: Boolean(devStatus.available?.firmware),
    },
    assets: {
      firmware_url: devStatus.available?.firmware_url || (isDevkit ? s3DevkitUrl : s3Url),
      s3_firmware_url: s3Url,
      s3_devkit_firmware_url: s3DevkitUrl,
      catalog_url: devStatus.available?.catalog_url || `https://raw.githubusercontent.com/${GITHUB_REPO}/main/catalog/can_do_catalog.json`,
      frontend_manifest_url:
        devStatus.available?.frontend_manifest_url ||
        `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/data/www/frontend_manifest.json`,
    },
  };
}

/**
 * Query live autonomous updater state from the ESP32 (`GET /api/updates/status`).
 * Returns null if unreachable or running older firmware that predates `/api/updates/status`.
 */
export async function fetchDeviceUpdateStatus(targetDeviceHost: string): Promise<DeviceUpdateStatus | null> {
  const deviceBaseUrl = resolveDeviceBaseUrl(targetDeviceHost);
  try {
    const res = await fetch(`${deviceBaseUrl}/api/updates/status`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && typeof data === 'object' && 'installed' in data && 'available' in data) {
      return data as DeviceUpdateStatus;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Detect device-side outbound internet/TLS connect failures (e.g. isolated IoT VLAN)
 * where falling back to browser-pushed OTA can still update the dongle.
 */
export function isDeviceCloudUnreachableError(err?: string | null): boolean {
  if (!err) return false;
  const lower = err.toLowerCase();
  return (
    lower.includes('esp_err_http_connect') ||
    lower.includes('connect failed') ||
    lower.includes('redirect connect failed') ||
    lower.includes('not connected to a wi-fi network') ||
    lower.includes('tls/http read error')
  );
}

/**
 * Ask the ESP32 to perform an on-device check against GitHub (`POST /api/updates/check`)
 * and wait for completion. Returns null if the endpoint is unsupported (404) or offline (503).
 */
export async function triggerDeviceUpdateCheck(targetDeviceHost: string): Promise<DeviceUpdateStatus | null> {
  const deviceBaseUrl = resolveDeviceBaseUrl(targetDeviceHost);
  try {
    const res = await fetch(`${deviceBaseUrl}/api/updates/check`, { method: 'POST' });
    if (res.status === 404 || res.status === 503) {
      return null;
    }
    if (!res.ok && res.status !== 409) {
      return null;
    }
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 700));
      const st = await fetchDeviceUpdateStatus(targetDeviceHost);
      // Detect stuck busy flag on older firmware (state === 'idle' while busy === true)
      if (st && st.busy && st.state === 'idle') {
        return null;
      }
      if (st && !st.busy && st.state !== 'checking') {
        return st;
      }
    }
    return await fetchDeviceUpdateStatus(targetDeviceHost);
  } catch {
    return null;
  }
}

/**
 * Execute the full 3-stage update directly on the ESP32 (`POST /api/updates/install`)
 * and stream progress updates back to the UI.
 * Returns `'unsupported'` when the caller should fall back to browser-pushed OTA
 * (e.g. older firmware without `/api/updates/install`, stuck worker, or device on SoftAP/isolated VLAN without internet).
 */
export async function executeDeviceAutonomousUpdate(
  targetDeviceHost: string,
  componentsToUpdate: UpdateComponentSelection,
  force: boolean,
  onProgress: UpdateProgressCallback
): Promise<'completed' | 'rebooting' | 'unsupported'> {
  const deviceBaseUrl = resolveDeviceBaseUrl(targetDeviceHost);
  let res: Response;
  try {
    res = await fetch(`${deviceBaseUrl}/api/updates/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        components: componentsToUpdate,
        force,
      }),
    });
  } catch {
    return 'unsupported';
  }

  if (res.status === 404 || res.status === 503) {
    return 'unsupported';
  }
  if (!res.ok && res.status !== 409) {
    let msg = `Device update failed (HTTP ${res.status})`;
    try {
      const errJson = await res.json();
      if (errJson?.message) msg = errJson.message;
    } catch {}
    throw new Error(msg);
  }

  const startedWith409 = res.status === 409;
  onProgress('checking', 5, 'ESP32 started autonomous update...');
  let lastPct = 5;
  let lastStage: UpdateStage = 'checking';
  let idlePolls = 0;

  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const st = await fetchDeviceUpdateStatus(targetDeviceHost);
    if (!st) {
      // Loss of connection after firmware flashing started signals device reboot
      if (lastStage === 'firmware' || lastStage === 'rebooting' || lastPct >= 80) {
        onProgress('rebooting', 100, 'Firmware flashed! Device is rebooting...');
        return 'rebooting';
      }
      continue;
    }

    // Older firmware bug: s_worker_running stuck true while state is idle -> fall back to browser-pushed OTA
    if (st.state === 'idle' && (st.busy || startedWith409)) {
      idlePolls++;
      if (st.busy || idlePolls >= 2) {
        console.warn('[UpdateService] Device updater stuck idle/busy; falling back to browser-pushed OTA');
        return 'unsupported';
      }
      continue;
    }

    const stage = (st.stage as UpdateStage) || 'checking';
    lastStage = stage;
    if (typeof st.progress === 'number' && (st.progress > 0 || st.state !== 'idle')) {
      lastPct = st.progress;
    }
    onProgress(stage, lastPct, st.message || 'Updating on device...');

    if (st.state === 'rebooting' || st.stage === 'rebooting') {
      recordUpdateInstalledTime();
      return 'rebooting';
    }
    if (st.state === 'complete' || st.stage === 'complete') {
      recordUpdateInstalledTime();
      return 'completed';
    }
    if (st.state === 'error' || (st.error && st.error.length > 0 && !st.busy)) {
      const errText = st.error || st.message || 'Autonomous device update failed';
      if (isDeviceCloudUnreachableError(errText)) {
        console.warn(`[UpdateService] Device cannot reach GitHub directly (${errText}); falling back to browser-pushed OTA`);
        return 'unsupported';
      }
      throw new Error(errText);
    }
  }

  throw new Error('Timed out waiting for device update to complete');
}

export type UpdateStage = 'idle' | 'checking' | 'cleaning' | 'frontend' | 'catalog' | 'firmware' | 'rebooting' | 'complete' | 'error';

export interface UpdateProgressCallback {
  (stage: UpdateStage, percent: number, message: string): void;
}

const GITHUB_REPO = 'SuperSuave/can-do';

/**
 * Verify whether an ESP32 firmware binary (.bin) contains the expected version string in ASCII.
 * Prevents flashing a stale cached binary from a secondary CDN when a release is newly published.
 */
function binaryContainsVersion(buf: ArrayBuffer, expectedVersion: string): boolean {
  const cleanVer = (expectedVersion || '').replace(/^v/, '').replace(/^catalog-v/, '').trim();
  if (!cleanVer) return true;
  const needle = new TextEncoder().encode(cleanVer);
  if (needle.length === 0) return true;
  const hay = new Uint8Array(buf);
  const limit = hay.length - needle.length;
  outer: for (let i = 0; i <= limit; i++) {
    if (hay[i] !== needle[0]) continue;
    for (let j = 1; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * Compare two version strings (CalVer e.g. 2026.9.1 or SemVer 1.0.0 or CalVer with build tags e.g. 2026.10.1-b001)
 */
export function isVersionNewer(remote: string, current: string): boolean {
  const cleanRemote = remote.replace(/^v/, '').replace(/^catalog-v/, '').trim();
  const cleanCurrent = current.replace(/^v/, '').replace(/^catalog-v/, '').trim();
  if (!cleanRemote || !cleanCurrent || cleanRemote === cleanCurrent) return false;

  const rTokens = cleanRemote.split(/[-.+]/);
  const cTokens = cleanCurrent.split(/[-.+]/);
  const maxLen = Math.max(rTokens.length, cTokens.length);

  for (let i = 0; i < maxLen; i++) {
    const rTok = rTokens[i] || '';
    const cTok = cTokens[i] || '';
    const rNum = parseInt(rTok, 10);
    const cNum = parseInt(cTok, 10);

    const rIsNum = !isNaN(rNum) && String(rNum) === rTok;
    const cIsNum = !isNaN(cNum) && String(cNum) === cTok;

    if (rIsNum && cIsNum) {
      if (rNum > cNum) return true;
      if (rNum < cNum) return false;
    } else {
      const cmp = rTok.localeCompare(cTok, undefined, { numeric: true });
      if (cmp > 0) return true;
      if (cmp < 0) return false;
    }
  }
  return false;
}

const STORAGE_KEY_LAST_UPDATE_TIME = 'cando_last_update_installed_at';

export function recordUpdateInstalledTime(timestamp?: string): void {
  try {
    const ts = timestamp || new Date().toISOString();
    localStorage.setItem(STORAGE_KEY_LAST_UPDATE_TIME, ts);
  } catch {}
}

export function getLastUpdateInstalledTime(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY_LAST_UPDATE_TIME);
  } catch {
    return null;
  }
}

export async function checkForUpdates(
  currentCatalogVersion = '',
  currentFirmwareVersion = '',
  currentFrontendVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '',
  targetDevice = 'esp32s3'
): Promise<UpdateCheckResult> {
  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github.v3+json',
      },
    });

    if (!res.ok) {
      // If no formal GitHub release exists yet or rate-limited, query catalog version directly
      return await checkFallbackCatalogUpdate(currentCatalogVersion, currentFirmwareVersion, currentFrontendVersion, targetDevice);
    }

    const release = await res.json();
    const tag = release.tag_name || '';
    const isFwNewer = Boolean(tag && (!currentFirmwareVersion || currentFirmwareVersion === 'unknown' || isVersionNewer(tag, currentFirmwareVersion)));
    const isCatNewer = Boolean(tag && (!currentCatalogVersion || currentCatalogVersion === 'unknown' || isVersionNewer(tag, currentCatalogVersion)));
    const isFrontNewer = Boolean(tag && (!currentFrontendVersion || currentFrontendVersion === 'unknown' || isVersionNewer(tag, currentFrontendVersion)));

    // Locate assets if attached to GitHub release (ESP32-S3 WiCAN-EB-S3 and ESP32-S3 DevKit)
    let s3FirmwareUrl: string | undefined;
    let s3DevkitFirmwareUrl: string | undefined;
    let catalogUrl: string | undefined;
    let manifestUrl: string | undefined;

    if (Array.isArray(release.assets)) {
      let bestS3Score = -1;
      let bestS3DevkitScore = -1;

      for (const asset of release.assets) {
        const name = (asset.name || '').toLowerCase();
        const downloadUrl = asset.browser_download_url;

        // Skip non-binary, relay, or auxiliary flash partitions (merged, storage, bootloader, partition table, littlefs)
        const isBin = name.endsWith('.bin');
        const isAuxiliary =
          name.includes('relay') ||
          name.includes('merged') ||
          name.includes('storage') ||
          name.includes('bootloader') ||
          name.includes('partition') ||
          name.includes('littlefs');

        if (isBin && !isAuxiliary) {
          const tagLower = tag.toLowerCase();
          if (name.includes('devkit')) {
            let score = 10;
            if (name.includes('s3-devkit')) score += 30;
            if (tag && name.includes(tagLower)) score += 30;
            if (
              tag &&
              (name === `can-do-s3-devkit-${tagLower}.bin` ||
                name === `can-do-esp32s3-devkit-${tagLower}.bin`)
            ) {
              score += 50;
            }
            if (name === 'can-do-s3-devkit.bin' || name === 'can-do-esp32s3-devkit.bin') score += 20;
            if (score > bestS3DevkitScore) {
              bestS3DevkitScore = score;
              s3DevkitFirmwareUrl = downloadUrl;
            }
          } else if (name.includes('esp32s3') || name.includes('s3')) {
            let score = 10;
            if (name.includes('can-do-s3') || name.includes('esp32s3')) score += 30;
            if (tag && name.includes(tagLower)) score += 30;
            if (
              tag &&
              (name === `can-do-s3-${tagLower}.bin` ||
                name === `can-do-esp32s3-${tagLower}.bin`)
            ) {
              score += 50;
            }
            if (name === 'can-do-s3.bin' || name === 'can-do-esp32s3.bin') score += 20;
            if (score > bestS3Score) {
              bestS3Score = score;
              s3FirmwareUrl = downloadUrl;
            }
          }
        } else if (name.includes('catalog') && name.endsWith('.json')) {
          if (!catalogUrl || (tag && name.includes(tag.toLowerCase()))) {
            catalogUrl = downloadUrl;
          }
        } else if (name.includes('frontend_manifest') && name.endsWith('.json')) {
          manifestUrl = downloadUrl;
        }
      }
    }

    // Fallback to raw main repository binaries if release assets are still uploading or missing
    if (!s3FirmwareUrl) {
      s3FirmwareUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/can-do-esp32s3.bin`;
    }
    if (!s3DevkitFirmwareUrl) {
      s3DevkitFirmwareUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/can-do-esp32s3-devkit.bin`;
    }
    if (!manifestUrl) {
      manifestUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/data/www/frontend_manifest.json`;
    }

    // Select the firmware URL for the active ESP32-S3 target (WiCAN-EB-S3 vs S3-DevKit)
    const tgtLower = (targetDevice || '').toLowerCase();
    const isS3Devkit = tgtLower.includes('devkit');
    const firmwareUrl = isS3Devkit ? s3DevkitFirmwareUrl : s3FirmwareUrl;

    // Check if the release was rebuilt/re-published after last install even if same version tag
    const lastInstalledTs = getLastUpdateInstalledTime();
    let isRebuild = false;
    if (!isFwNewer && !isCatNewer && !isFrontNewer && release.published_at && lastInstalledTs) {
      const releaseTime = new Date(release.published_at).getTime();
      const installedTime = new Date(lastInstalledTs).getTime();
      if (releaseTime > installedTime + 60000) { // 1 min buffer
        isRebuild = true;
      }
    }

    const hasAnyUpdate = isFwNewer || isCatNewer || isFrontNewer || isRebuild;

    // Use raw main by default for the catalog as it reliably has the latest release sync
    catalogUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/catalog/can_do_catalog.json`;

    return {
      has_update: hasAnyUpdate,
      is_rebuild: isRebuild,
      version: tag,
      release_name: release.name || tag,
      published_at: release.published_at,
      notes: release.body || 'New vehicle definitions and performance updates.',
      components: {
        frontend: isFrontNewer || isRebuild,
        catalog: isCatNewer || isRebuild,
        firmware: !!firmwareUrl && (isFwNewer || isRebuild),
      },
      assets: {
        firmware_url: firmwareUrl,
        s3_firmware_url: s3FirmwareUrl,
        s3_devkit_firmware_url: s3DevkitFirmwareUrl,
        catalog_url: catalogUrl,
        frontend_manifest_url: manifestUrl,
      },
    };
  } catch {
    return await checkFallbackCatalogUpdate(currentCatalogVersion, currentFirmwareVersion, currentFrontendVersion, targetDevice);
  }
}

async function checkFallbackCatalogUpdate(
  currentCatalogVersion: string,
  currentFirmwareVersion = '',
  currentFrontendVersion = '',
  targetDevice = 'esp32s3'
): Promise<UpdateCheckResult> {
  try {
    const res = await fetch(`https://raw.githubusercontent.com/${GITHUB_REPO}/main/catalog/can_do_catalog.json`, {
      cache: 'no-cache',
    });
    if (res.ok) {
      const data = await res.json();
      const remoteVersion = data.can_do_version || '';
      const hasCatalogUpdate = Boolean(remoteVersion && (!currentCatalogVersion || currentCatalogVersion === 'unknown' || isVersionNewer(remoteVersion, currentCatalogVersion)));
      const hasFirmwareUpdate = Boolean(remoteVersion && (!currentFirmwareVersion || currentFirmwareVersion === 'unknown' || isVersionNewer(remoteVersion, currentFirmwareVersion)));
      const hasFrontendUpdate = Boolean(remoteVersion && (!currentFrontendVersion || currentFrontendVersion === 'unknown' || isVersionNewer(remoteVersion, currentFrontendVersion)));
      const s3FirmwareUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/can-do-esp32s3.bin`;
      const s3DevkitFirmwareUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/can-do-esp32s3-devkit.bin`;
      const tgtLower = (targetDevice || '').toLowerCase();
      const isS3Devkit = tgtLower.includes('devkit');

      return {
        has_update: hasCatalogUpdate || hasFirmwareUpdate || hasFrontendUpdate,
        version: remoteVersion,
        release_name: `CAN Do Update v${remoteVersion}`,
        notes: 'Latest community CAN bus message decoders, firmware, and vehicle definitions.',
        components: {
          frontend: hasFrontendUpdate,
          catalog: hasCatalogUpdate,
          firmware: hasFirmwareUpdate,
        },
        assets: {
          firmware_url: isS3Devkit ? s3DevkitFirmwareUrl : s3FirmwareUrl,
          s3_firmware_url: s3FirmwareUrl,
          s3_devkit_firmware_url: s3DevkitFirmwareUrl,
          catalog_url: `https://raw.githubusercontent.com/${GITHUB_REPO}/main/catalog/can_do_catalog.json`,
          frontend_manifest_url: `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/data/www/frontend_manifest.json`,
        },
      };
    }
  } catch (e) {
    console.warn('Unable to query remote updates', e);
  }

  return {
    has_update: false,
    version: currentCatalogVersion,
    components: {
      frontend: false,
      catalog: false,
      firmware: false,
    },
    assets: {},
  };
}

/**
 * Truncate known stale files on device LittleFS to prevent storage exhaustion
 */
async function truncateDeviceFile(deviceBaseUrl: string, remotePath: string): Promise<boolean> {
  try {
    const res = await fetch(`${deviceBaseUrl}/api/upload`, {
      method: 'POST',
      headers: {
        'X-File-Path': remotePath,
      },
      body: new Uint8Array(0),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Upload a single file payload directly to LittleFS on the ESP32
 */
async function uploadToDevice(
  deviceBaseUrl: string,
  remotePath: string,
  data: Blob | ArrayBuffer | string,
  noReboot = false
): Promise<boolean> {
  const headers: Record<string, string> = {
    'X-File-Path': remotePath,
  };
  if (noReboot) {
    headers['X-No-Reboot'] = '1';
  }
  try {
    const res = await fetch(`${deviceBaseUrl}/api/upload`, {
      method: 'POST',
      headers,
      body: data,
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Upload firmware image to /api/ota with progress tracking
 */
export function uploadFirmwareOta(
  deviceBaseUrl: string,
  binaryData: Blob | ArrayBuffer,
  onProgress?: (percent: number) => void
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${deviceBaseUrl}/api/ota`);
    let uploadCompleted = false;

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        if (pct >= 100) uploadCompleted = true;
        if (onProgress) onProgress(pct);
      }
    };
    xhr.upload.onload = () => {
      uploadCompleted = true;
    };

    xhr.onload = () => {
      if (xhr.status === 200) {
        const respText = (xhr.responseText || '').trim();
        if (respText.startsWith('<') || respText.toLowerCase().includes('<!doctype') || respText.toLowerCase().includes('<html')) {
          reject(new Error('OTA failed: Device served web page instead of OTA endpoint. Flash firmware via USB.'));
          return;
        }
        resolve(true);
      } else {
        reject(new Error(`OTA Flash failed: HTTP ${xhr.status} ${xhr.responseText}`));
      }
    };

    xhr.onerror = () => {
      // If 100% of bytes were transmitted and the ESP32 reset its TCP stack during immediate reboot,
      // treat as success rather than an upload failure.
      if (uploadCompleted) {
        resolve(true);
        return;
      }
      reject(new Error('Network error during firmware OTA upload'));
    };
    xhr.send(binaryData);
  });
}

/**
 * Execute update sequence:
 * 1. Web Front-End (validation & staging)
 * 2. Message Catalog (updated with X-No-Reboot if firmware follows)
 * 3. Firmware Binary (OTA flash + device reboot)
 */
export async function executeUpdateSequence(
  targetDeviceHost: string,
  componentsToUpdate: UpdateComponentSelection,
  updateData: UpdateCheckResult,
  onProgress: UpdateProgressCallback,
  targetDevice = 'esp32s3'
): Promise<void> {
  const deviceBaseUrl = resolveDeviceBaseUrl(targetDeviceHost);
  const pagesHost = `${GITHUB_REPO.split('/')[0].toLowerCase()}.github.io/${GITHUB_REPO.split('/')[1]}`;

  let effectiveTarget = targetDevice;
  try {
    const stRes = await fetch(`${deviceBaseUrl}/api/system/status`, { cache: 'no-cache' });
    if (stRes.ok) {
      const st = await stRes.json();
      const dev = (st.device || '').toLowerCase();
      const target = (st.target || '').toLowerCase();
      if (target === 'esp32s3-devkit' || dev.includes('devkit')) {
        effectiveTarget = 'esp32s3-devkit';
      } else {
        effectiveTarget = 'esp32s3';
      }
    }
  } catch {}

  try {
    // -------------------------------------------------------------
    // STAGE 1: FRONT-END ASSETS (Real LittleFS OTA)
    // -------------------------------------------------------------
    if (componentsToUpdate.frontend) {
      onProgress('frontend', 10, 'Fetching frontend release manifest...');

      // Manifest sources in priority order:
      // 1. Main branch raw repository (updated by CI build commit)
      // 2. GitHub Pages build (CORS-enabled static CDN)
      // 3. Specific release tag raw repository
      const manifestCandidates = [
        `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/data/www/frontend_manifest.json`,
        `https://${pagesHost}/frontend_manifest.json`,
        `https://raw.githubusercontent.com/${GITHUB_REPO}/${updateData.version}/firmware/data/www/frontend_manifest.json`,
      ];

      let manifest: { version?: string; files: { name: string; path: string; size: number }[] } | null = null;
      let manifestBaseUrl = '';

      for (const mUrl of manifestCandidates) {
        try {
          const mRes = await fetch(mUrl, { cache: 'no-cache' });
          if (mRes.ok) {
            const candidateManifest = await mRes.json();
            if (candidateManifest && Array.isArray(candidateManifest.files) && candidateManifest.files.length > 0) {
              const cleanVer = (candidateManifest.version || '').replace(/^v/, '');
              const cleanTarget = (updateData.version || '').replace(/^v/, '');
              // If candidate matches target version, select immediately!
              if (cleanVer === cleanTarget) {
                manifest = candidateManifest;
                manifestBaseUrl = mUrl.substring(0, mUrl.lastIndexOf('/'));
                break;
              }
              // Otherwise keep the newest candidate manifest found
              if (!manifest || isVersionNewer(candidateManifest.version || '', manifest.version || '')) {
                manifest = candidateManifest;
                manifestBaseUrl = mUrl.substring(0, mUrl.lastIndexOf('/'));
              }
            }
          }
        } catch {}
      }

      if (manifest && Array.isArray(manifest.files) && manifest.files.length > 0) {
        onProgress('frontend', 15, 'Scanning device and purging stale web assets...');

        const newFileNames = new Set(manifest.files.map((f) => f.name));
        newFileNames.add('frontend_manifest.json');
        const staleFilesToDelete = new Set<string>();

        // 1a. Attempt hardware-side purge via /api/system/control clean_stale_web
        try {
          const cleanRes = await fetch(`${deviceBaseUrl}/api/system/control`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'clean_stale_web',
              keep: Array.from(newFileNames),
            }),
          });
          if (cleanRes.ok) {
            const cleanJson = await cleanRes.json();
            if (cleanJson.deleted_count > 0) {
              console.log(`[UpdateService] Device purged ${cleanJson.deleted_count} stale files (${cleanJson.bytes_freed} bytes freed) via clean_stale_web`);
            }
          }
        } catch {}

        // 1b. Query device file list via /api/system/control list_files
        try {
          const listRes = await fetch(`${deviceBaseUrl}/api/system/control`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'list_files' }),
          });
          if (listRes.ok) {
            const listJson = await listRes.json();
            if (Array.isArray(listJson.files)) {
              for (const f of listJson.files) {
                const fname = f.name || '';
                const fpath = f.path || `/spiffs/www/${fname}`;
                const isWebAsset = fpath.includes('/www/') || fname.endsWith('.gz') || fname.endsWith('.js') || fname.endsWith('.css');
                if (
                  isWebAsset &&
                  !newFileNames.has(fname) &&
                  fname !== 'catalog.json' &&
                  fname !== 'automations.json' &&
                  fname !== 'preferences.json'
                ) {
                  staleFilesToDelete.add(fpath);
                }
              }
            }
          }
        } catch {}

        // 1c. Inspect device's currently installed frontend_manifest.json
        try {
          const devManifestRes = await fetch(`${deviceBaseUrl}/frontend_manifest.json`, { cache: 'no-cache' });
          if (devManifestRes.ok) {
            const devManifest = await devManifestRes.json();
            if (Array.isArray(devManifest.files)) {
              for (const f of devManifest.files) {
                if (f.name && !newFileNames.has(f.name)) {
                  staleFilesToDelete.add(f.path || `/spiffs/www/${f.name}`);
                }
              }
            }
          }
        } catch {}

        // 1d. Inspect device's current index.html and its entry bundle to discover loaded chunks
        try {
          const currentHtmlRes = await fetch(`${deviceBaseUrl}/index.html`, { cache: 'no-cache' });
          if (currentHtmlRes.ok) {
            const htmlText = await currentHtmlRes.text();
            const matches = htmlText.match(/[A-Za-z0-9_\-]+-[a-zA-Z0-9_\-]+\.(?:js|css)/g) || [];
            for (const staleBase of matches) {
              if (!newFileNames.has(staleBase) && !newFileNames.has(`${staleBase}.gz`)) {
                staleFilesToDelete.add(`/spiffs/www/${staleBase}`);
                staleFilesToDelete.add(`/spiffs/www/${staleBase}.gz`);
              }
            }

            // Also inspect entry js bundle for code-split chunks (e.g. CDr4PWH3.js, 0UrhFJN7.js)
            const scriptMatch = htmlText.match(/src=["']\.\/([a-zA-Z0-9_\-]+\.js)["']/);
            if (scriptMatch && scriptMatch[1]) {
              try {
                const scriptRes = await fetch(`${deviceBaseUrl}/${scriptMatch[1]}`, { cache: 'no-cache' });
                if (scriptRes.ok) {
                  const scriptText = await scriptRes.text();
                  const chunkMatches = scriptText.match(/[a-zA-Z0-9_\-]{8}\.js/g) || [];
                  for (const chunk of chunkMatches) {
                    if (!newFileNames.has(chunk) && !newFileNames.has(`${chunk}.gz`)) {
                      staleFilesToDelete.add(`/spiffs/www/${chunk}`);
                      staleFilesToDelete.add(`/spiffs/www/${chunk}.gz`);
                    }
                  }
                }
              } catch {}
            }
          }
        } catch (e) {
          console.warn('Could not inspect current device HTML for stale cleanup:', e);
        }

        // 1e. Delete all detected stale files sequentially
        if (staleFilesToDelete.size > 0) {
          console.log(`[UpdateService] Purging ${staleFilesToDelete.size} detected stale files from LittleFS...`);
          for (const stalePath of staleFilesToDelete) {
            await truncateDeviceFile(deviceBaseUrl, stalePath);
          }
        }

        // 1f. If catalog is also being updated, free the existing catalog.json blocks up-front
        // so an older unminified 369KB catalog never collides with the new web assets on the 960KB partition
        if (componentsToUpdate.catalog) {
          await truncateDeviceFile(deviceBaseUrl, '/spiffs/catalog.json');
        }

        // 2. Upload new web assets sequentially with fallback download URLs
        const totalFiles = manifest.files.length;
        for (let i = 0; i < totalFiles; i++) {
          const fileInfo = manifest.files[i];
          const pct = 15 + Math.round(((i + 1) / totalFiles) * 20);
          onProgress('frontend', pct, `Updating ${fileInfo.name} (${i + 1}/${totalFiles})...`);

          const downloadCandidates = [
            `${manifestBaseUrl}/${fileInfo.name}`,
            `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/data/www/${fileInfo.name}`,
            `https://${pagesHost}/${fileInfo.name}`,
            `https://raw.githubusercontent.com/${GITHUB_REPO}/${updateData.version}/firmware/data/www/${fileInfo.name}`,
          ];

          let fileBuffer: ArrayBuffer | null = null;
          for (const dUrl of downloadCandidates) {
            try {
              const fileRes = await fetch(dUrl, { cache: 'no-cache' });
              if (fileRes.ok) {
                const buf = await fileRes.arrayBuffer();
                if (buf.byteLength > 0) {
                  fileBuffer = buf;
                  break;
                }
              }
            } catch {}
          }

          if (!fileBuffer || fileBuffer.byteLength === 0) {
            throw new Error(`Failed to download ${fileInfo.name} from any release repository`);
          }

          // Always skip reboot for web assets!
          let uploaded = await uploadToDevice(deviceBaseUrl, fileInfo.path, fileBuffer, true);
          if (!uploaded) {
            // Self-healing retry: disk space may be exhausted by lingering fragments.
            // Run emergency purge of any file not matching newFileNames, truncate this file, and retry once.
            console.warn(`[UpdateService] Failed to store ${fileInfo.name}. Performing emergency LittleFS purge and retrying...`);
            try {
              await fetch(`${deviceBaseUrl}/api/system/control`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'clean_stale_web', keep: Array.from(newFileNames) }),
              });
            } catch {}
            await truncateDeviceFile(deviceBaseUrl, fileInfo.path);
            uploaded = await uploadToDevice(deviceBaseUrl, fileInfo.path, fileBuffer, true);
          }

          if (!uploaded) {
            throw new Error(`Device failed to store ${fileInfo.name} to LittleFS (LittleFS partition may be out of space). Please reboot the device and retry.`);
          }

          // Pacing breather to allow LittleFS flash sector erases/writes and Wi-Fi TCP ACKs breathing room
          await new Promise((r) => setTimeout(r, 60));
        }

        // Persist updated frontend_manifest.json on device so subsequent cleanups and status checks reflect the installed web version
        try {
          await uploadToDevice(deviceBaseUrl, '/spiffs/www/frontend_manifest.json', JSON.stringify(manifest), true);
        } catch {}

        onProgress('frontend', 35, 'Web Front-End successfully updated on LittleFS');
      } else {
        onProgress('frontend', 35, 'Frontend manifest not found, skipping LittleFS web sync');
      }
    }

    // -------------------------------------------------------------
    // STAGE 2: MESSAGE CATALOG (Vehicle definitions & CAN DBC)
    // -------------------------------------------------------------
    if (componentsToUpdate.catalog) {
      onProgress('catalog', 40, 'Fetching latest message catalog from GitHub...');
      let catalogText: string | null = null;

      // Candidate catalog sources prioritized by freshness and CORS compatibility
      const candidateUrls = [
        `https://raw.githubusercontent.com/${GITHUB_REPO}/main/catalog/can_do_catalog.json`,
        `https://${pagesHost}/catalog/can_do_catalog.json`,
        `https://${pagesHost}/can_do_catalog.json`,
        `https://raw.githubusercontent.com/${GITHUB_REPO}/${updateData.version}/catalog/can_do_catalog.json`,
      ];
      if (updateData.assets.catalog_url && !candidateUrls.includes(updateData.assets.catalog_url)) {
        candidateUrls.push(updateData.assets.catalog_url);
      }

      for (const url of candidateUrls) {
        try {
          const catRes = await fetch(url, { cache: 'no-cache' });
          if (catRes.ok) {
            const text = await catRes.text();
            try {
              const parsed = JSON.parse(text);
              const ver = (parsed.can_do_version || parsed.catalog_version || '').replace(/^v/, '');
              const targetVer = (updateData.version || '').replace(/^v/, '');
              // If catalog matches target version, select it immediately!
              if (ver === targetVer) {
                catalogText = text;
                break;
              }
              if (!catalogText) {
                catalogText = text;
              }
            } catch {
              if (!catalogText) catalogText = text;
            }
          }
        } catch (e) {
          console.warn(`Failed to fetch catalog from ${url}:`, e);
        }
      }

      if (!catalogText) {
        throw new Error('Unable to download message catalog from GitHub. Check internet connection or CORS restrictions.');
      }

      onProgress('catalog', 60, 'Minifying and writing catalog.json to LittleFS storage...');
      let minifiedCatalog = catalogText;
      try {
        minifiedCatalog = JSON.stringify(JSON.parse(catalogText));
      } catch {}

      // Truncate existing catalog first to prevent LittleFS Copy-On-Write block exhaustion
      await truncateDeviceFile(deviceBaseUrl, '/spiffs/catalog.json');

      // If firmware is also being updated, do not reboot yet!
      const deferReboot = Boolean(componentsToUpdate.firmware);
      const ok = await uploadToDevice(deviceBaseUrl, '/spiffs/catalog.json', minifiedCatalog, deferReboot);
      if (!ok) {
        throw new Error('Failed to save catalog.json to device LittleFS storage.');
      }
      onProgress('catalog', 75, 'Message Catalog updated successfully');
    }

    // -------------------------------------------------------------
    // STAGE 3: FIRMWARE BINARY (Final step, triggers reboot)
    // -------------------------------------------------------------
    const tgtLower = (effectiveTarget || '').toLowerCase();
    const isS3Devkit = tgtLower.includes('devkit');
    const binFilename = isS3Devkit ? 'can-do-esp32s3-devkit.bin' : 'can-do-esp32s3.bin';
    const defaultRawFwUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/${binFilename}`;
    const selectedFwUrl = isS3Devkit
      ? (updateData.assets.s3_devkit_firmware_url || updateData.assets.firmware_url || defaultRawFwUrl)
      : (updateData.assets.s3_firmware_url || updateData.assets.firmware_url || defaultRawFwUrl);

    if (componentsToUpdate.firmware) {
      let browserStreamSuccess = false;
      onProgress('firmware', 80, 'Downloading firmware binary...');

      // Priority list of binary sources for the active ESP32-S3 variant:
      // 1. Raw main branch (CORS-enabled AND updated by CI release commit with compiled binary)
      // 2. GitHub Pages CDN (CORS-enabled)
      // 3. GitHub Release asset URL
      // 4. Release tag raw repository
      const fwCandidates = Array.from(
        new Set(
          [
            `https://raw.githubusercontent.com/${GITHUB_REPO}/main/firmware/${binFilename}`,
            `https://${pagesHost}/${binFilename}`,
            selectedFwUrl,
            `https://raw.githubusercontent.com/${GITHUB_REPO}/${updateData.version}/firmware/${binFilename}`,
          ].filter(Boolean) as string[]
        )
      );

      let verifiedFwBuf: ArrayBuffer | null = null;
      let fallbackFwBuf: ArrayBuffer | null = null;

      for (const fwUrl of fwCandidates) {
        try {
          const fwRes = await fetch(fwUrl, { cache: 'no-cache' });
          if (fwRes.ok) {
            const fwBuf = await fwRes.arrayBuffer();
            // Validate: ESP32 application binary magic byte is 0xE9, size > 100KB
            if (fwBuf.byteLength > 100000) {
              const u8 = new Uint8Array(fwBuf);
              if (u8[0] === 0xE9) {
                if (binaryContainsVersion(fwBuf, updateData.version)) {
                  verifiedFwBuf = fwBuf;
                  break;
                }
                if (!fallbackFwBuf) {
                  console.warn(`[UpdateService] Candidate ${fwUrl} did not contain expected version ${updateData.version}; continuing search...`);
                  fallbackFwBuf = fwBuf;
                }
              }
            }
          }
        } catch {
          // Expected for URLs with CORS restrictions or not yet deployed
        }
      }

      const targetFwBuf = verifiedFwBuf || fallbackFwBuf;
      if (targetFwBuf) {
        onProgress('firmware', 85, 'Flashing firmware to device OTA partition...');
        await uploadFirmwareOta(deviceBaseUrl, targetFwBuf, (pct) => {
          onProgress('firmware', 85 + Math.round(pct * 0.12), `Flashing firmware: ${pct}%`);
        });
        browserStreamSuccess = true;
        recordUpdateInstalledTime(updateData.published_at || new Date().toISOString());
        onProgress('rebooting', 100, 'Firmware flash complete! Device is rebooting...');
      }

      // If browser direct download was blocked by CORS or network, fall back to device-side Cloud OTA pull
      if (!browserStreamSuccess) {
        onProgress('firmware', 82, 'Requesting device-side Cloud OTA pull...');
        // Prefer direct raw.githubusercontent.com URL over GitHub Releases URL to avoid 302 redirect header overflow on ESP32
        const cloudPullUrl = defaultRawFwUrl || selectedFwUrl;
        const cloudPullRes = await fetch(`${deviceBaseUrl}/api/ota/cloud_pull`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: cloudPullUrl }),
        });

        if (!cloudPullRes.ok) {
          throw new Error(`Device cloud pull returned HTTP ${cloudPullRes.status}`);
        }

        // Actively poll /api/ota/status on the device to verify progress and real completion
        onProgress('firmware', 84, 'Device connecting to GitHub Cloud Release...');
        let pollCount = 0;
        let lastReportedPct = 0;
        let completed = false;

        while (pollCount < 60) {
          await new Promise((r) => setTimeout(r, 1000));
          pollCount++;

          try {
            const stRes = await fetch(`${deviceBaseUrl}/api/ota/status`, { cache: 'no-cache' });
            if (stRes.ok) {
              const st = await stRes.json();
              if (st.error && st.error.length > 0) {
                throw new Error(`Device Cloud OTA failed: ${st.error}`);
              }
              if (st.progress !== undefined && st.progress > lastReportedPct) {
                lastReportedPct = st.progress;
                onProgress('firmware', 84 + Math.round(lastReportedPct * 0.14), `Device flashing: ${lastReportedPct}%`);
              }
              if (st.success) {
                completed = true;
                break;
              }
            }
          } catch (pollErr: any) {
            // If the device reboots at the end of flash, network requests will fail — this signals success!
            if (lastReportedPct >= 80) {
              completed = true;
              break;
            }
            if (pollErr.message && pollErr.message.includes('Device Cloud OTA failed')) {
              throw pollErr;
            }
          }
        }

        if (!completed && lastReportedPct < 80) {
          throw new Error(
            'Device could not download firmware binary from GitHub (ESP32 is offline or GitHub redirected without CORS). Please use the "Download .bin" link and manually flash via the file selector below.'
          );
        }

        recordUpdateInstalledTime(updateData.published_at || new Date().toISOString());
        onProgress('rebooting', 100, 'Cloud flash complete! Device is rebooting...');
      }
    } else {
      // If we updated web assets or catalog without flashing firmware, reboot the device once at the end
      if (componentsToUpdate.frontend || componentsToUpdate.catalog) {
        onProgress('rebooting', 95, 'Restarting device to apply new assets...');
        try {
          await fetch(`${deviceBaseUrl}/api/system/control`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reboot: true }),
          });
        } catch {}
      }
      recordUpdateInstalledTime(updateData.published_at || new Date().toISOString());
      onProgress('complete', 100, 'Updates applied successfully!');
    }
  } catch (err: any) {
    onProgress('error', 0, `Update failed: ${err.message || err}`);
    throw err;
  }
}
