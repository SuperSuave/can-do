import { formatUpdatedAgo } from '@frontend/utils/freshness';
import { getBusLabel } from '@frontend/utils/busTopology';
import { isRemoteBackgroundMode, type BackgroundTransportMode } from './backgroundStatus';

export type HealthTone = 'ok' | 'warn' | 'fail' | 'info';

export interface HealthCheckItem {
  id: string;
  label: string;
  value: string;
  tone: HealthTone;
  detail?: string;
}

export interface HealthReportInput {
  transportMode: 'ble' | 'mqtt' | 'lan';
  transportConnected: boolean;
  blePing: { rssi: number; paak: string } | null;
  disconnected: boolean;
  bgStatus: {
    supported: boolean;
    running: boolean;
    standby?: boolean;
    connected: boolean;
    authenticated: boolean;
    bleActive?: boolean;
    remoteActive?: boolean;
    ignoringBatteryOptimizations: boolean;
    transportMode?: BackgroundTransportMode;
    platform: string;
  };
  paakEnabled: boolean;
  paakDriverProfile: string;
  quickAccessPlatform: 'android' | 'ios' | 'web';
  notificationAccessGranted: boolean;
  remoteReady: boolean;
  remoteMode: 'mqtt' | 'lan';
  remoteStatus: {
    connected: boolean;
    deviceOnline: boolean;
    error: string | null;
  } | null;
  firmware: string;
  catalogVersion: string;
  wifi: boolean;
  ip: string;
  can0?: string;
  can1?: string;
  mitmBridgeEnabled?: boolean;
  remoteBuses?: Record<string, { relay_id: string; port: 0 | 1 } | undefined>;
  lastUpdatedAtMs: number | null;
  nowMs?: number;
}

export interface HealthReport {
  generatedAtMs: number;
  overall: 'ok' | 'warn' | 'fail';
  items: HealthCheckItem[];
  summaryLine: string;
}

const STALE_AFTER_MS = 5 * 60_000;

function formatPaakLabel(paak: string): string {
  const lower = (paak || '').toLowerCase();
  if (lower === 'near') return 'near';
  if (lower === 'far') return 'far';
  if (lower === 'away') return 'away';
  return paak || 'unknown';
}

function buildBluetoothItem(input: HealthReportInput): HealthCheckItem {
  const bleConnected = input.transportConnected && !input.disconnected;
  if (input.transportMode !== 'ble') {
    return {
      id: 'bluetooth',
      label: 'Bluetooth link',
      value: `Not in use (${input.transportMode.toUpperCase()} link active)`,
      tone: 'info',
      detail: 'Switch to Bluetooth for local control and phone key.',
    };
  }
  if (!bleConnected) {
    return {
      id: 'bluetooth',
      label: 'Bluetooth link',
      value: 'Offline',
      tone: 'fail',
      detail: 'Reconnect to use Bluetooth controls.',
    };
  }
  if (input.blePing) {
    return {
      id: 'bluetooth',
      label: 'Bluetooth link',
      value: `Connected · ${input.blePing.rssi} dBm`,
      tone: 'ok',
      detail: `Phone key range: ${formatPaakLabel(input.blePing.paak)}.`,
    };
  }
  return {
    id: 'bluetooth',
    label: 'Bluetooth link',
    value: 'Connected',
    tone: 'ok',
    detail: 'Run a test to measure the signal and phone key range.',
  };
}

function buildPhoneKeyItem(input: HealthReportInput): HealthCheckItem {
  const active = input.paakEnabled || (input.paakDriverProfile || 'none') !== 'none';
  if (!active) {
    return {
      id: 'phone-key',
      label: 'Phone key & background',
      value: 'Off',
      tone: 'info',
      detail: 'Phone auto lock and unlock is turned off.',
    };
  }
  const platform = input.bgStatus.platform || input.quickAccessPlatform;
  if (platform === 'android' || input.quickAccessPlatform === 'android') {
    if (!input.bgStatus.supported) {
      return {
        id: 'phone-key',
        label: 'Phone key & background',
        value: 'Not supported on this build',
        tone: 'fail',
        detail: 'Install the Android companion build with background Bluetooth support.',
      };
    }
    if (!input.bgStatus.ignoringBatteryOptimizations) {
      return {
        id: 'phone-key',
        label: 'Phone key & background',
        value: 'On · Battery saver may pause it',
        tone: 'warn',
        detail: 'Allow CAN Do to run without battery limits in Companion settings.',
      };
    }
    const remoteBackgroundRunning =
      input.bgStatus.running && isRemoteBackgroundMode(input.bgStatus.transportMode);
    const serviceNote = input.bgStatus.running
      ? input.bgStatus.standby
        ? 'Background service is pre-armed in standby and takes over automatically when the screen locks.'
        : input.bgStatus.authenticated
          ? 'Background service is connected over Bluetooth and waiting.'
          : remoteBackgroundRunning
            ? input.bgStatus.bleActive
              ? `Bluetooth phone key is listening alongside Remote (${
                  input.bgStatus.transportMode === 'lan' ? 'Local Wi-Fi (LAN)' : 'MQTT'
                }) background monitoring.`
              : `Remote background monitor is running over ${
                  input.bgStatus.transportMode === 'lan' ? 'Local Wi-Fi (LAN)' : 'MQTT'
                }. Bluetooth phone key is not active in the background.`
            : 'Background service is listening.'
      : 'Background service starts when the app goes to the background.';
    return {
      id: 'phone-key',
      label: 'Phone key & background',
      value: 'On · Battery limits off',
      tone: 'ok',
      detail: serviceNote,
    };
  }
  if (platform === 'ios' || input.quickAccessPlatform === 'ios') {
    if (!input.bgStatus.supported) {
      return {
        id: 'phone-key',
        label: 'Phone key & background',
        value: 'Needs iOS background setup',
        tone: 'warn',
        detail: 'Add the PaaK background files to the Xcode project and turn on Bluetooth background mode.',
      };
    }
    return {
      id: 'phone-key',
      label: 'Phone key & background',
      value: input.bgStatus.running ? 'On · Background ready' : 'On',
      tone: 'ok',
      detail: 'iOS runs background Bluetooth when the app is in the background.',
    };
  }
  return {
    id: 'phone-key',
    label: 'Phone key & background',
    value: 'Phone app only',
    tone: 'warn',
    detail: 'Background phone key runs in the installed Android or iOS app.',
  };
}

function buildNotificationItem(input: HealthReportInput): HealthCheckItem {
  const platform = input.bgStatus.platform || input.quickAccessPlatform;
  if (platform === 'android' || input.quickAccessPlatform === 'android') {
    return input.notificationAccessGranted
      ? {
          id: 'notification-access',
          label: 'Notifications & HUD access',
          value: 'Allowed',
          tone: 'ok',
          detail: 'Google Maps navigation and media popups can be forwarded to the car.',
        }
      : {
          id: 'notification-access',
          label: 'Notifications & HUD access',
          value: 'Notification access is off',
          tone: 'warn',
          detail: 'Turn on Notification access in Driving extras to forward Google Maps navigation and media popups.',
        };
  }
  if (input.quickAccessPlatform === 'ios' || platform === 'ios') {
    return {
      id: 'notification-access',
      label: 'Notifications & HUD access',
      value: 'Not required on iOS',
      tone: 'info',
      detail: 'Driving extras use system navigation and media on iOS.',
    };
  }
  return {
    id: 'notification-access',
    label: 'Notifications & HUD access',
    value: 'Phone app only',
    tone: 'info',
    detail: 'Notification access is an Android setting.',
  };
}

function buildQuickAccessItem(input: HealthReportInput): HealthCheckItem {
  if (input.quickAccessPlatform === 'android') {
    return {
      id: 'quick-access',
      label: 'Quick access',
      value: 'Home widget & Quick Settings tiles',
      tone: 'ok',
      detail: 'Lock, climate, and preconditioning work without opening the app.',
    };
  }
  if (input.quickAccessPlatform === 'ios') {
    return {
      id: 'quick-access',
      label: 'Quick access',
      value: 'Lock Screen widgets & Siri Shortcuts',
      tone: 'ok',
      detail: 'Use widgets or Siri to send quick commands.',
    };
  }
  return {
    id: 'quick-access',
    label: 'Quick access',
    value: 'Preview only',
    tone: 'info',
    detail: 'Widgets and Quick Settings tiles are available in the phone app.',
  };
}

function buildRemoteItem(input: HealthReportInput): HealthCheckItem {
  const modeLabel = input.remoteMode === 'mqtt' ? 'MQTT' : 'Local Wi-Fi (LAN)';
  if (!input.remoteReady) {
    return {
      id: 'remote-link',
      label: 'Remote link',
      value: 'Not set up',
      tone: 'info',
      detail: 'Optional. Add MQTT or Local Wi-Fi (LAN) to control the car away from Bluetooth.',
    };
  }
  const st = input.remoteStatus;
  if (st?.error) {
    return {
      id: 'remote-link',
      label: 'Remote link',
      value: `${modeLabel} · Error`,
      tone: 'fail',
      detail: st.error,
    };
  }
  if (!st) {
    return {
      id: 'remote-link',
      label: 'Remote link',
      value: `Ready · ${modeLabel}`,
      tone: 'info',
      detail: 'Configured, but the link is not connected now.',
    };
  }
  if (input.remoteMode === 'mqtt') {
    if (st.connected && st.deviceOnline) {
      return {
        id: 'remote-link',
        label: 'Remote link',
        value: 'MQTT · Online',
        tone: 'ok',
        detail: 'The server and car module are both online.',
      };
    }
    if (st.connected && !st.deviceOnline) {
      return {
        id: 'remote-link',
        label: 'Remote link',
        value: 'MQTT · Device offline',
        tone: 'warn',
        detail: 'Connected to the server. Waiting for the car module to come online.',
      };
    }
    return input.transportMode === 'mqtt'
      ? {
          id: 'remote-link',
          label: 'Remote link',
          value: 'MQTT · Not connected',
          tone: 'warn',
          detail: 'Open Remote access and connect to the MQTT server.',
        }
      : {
          id: 'remote-link',
          label: 'Remote link',
          value: 'MQTT · Ready',
          tone: 'info',
          detail: 'Configured, but the link is not connected now.',
        };
  }
  if (st.connected) {
    return {
      id: 'remote-link',
      label: 'Remote link',
      value: 'Local Wi-Fi (LAN) · Connected',
      tone: 'ok',
      detail: 'Direct link to the car module is active.',
    };
  }
  return input.transportMode === 'lan'
    ? {
        id: 'remote-link',
        label: 'Remote link',
        value: 'Local Wi-Fi (LAN) · Not connected',
        tone: 'warn',
        detail: 'Check the device address and that Wi-Fi is connected to the same network.',
      }
    : {
        id: 'remote-link',
        label: 'Remote link',
        value: 'Local Wi-Fi (LAN) · Ready',
        tone: 'info',
        detail: 'Configured, but the link is not connected now.',
      };
}

function buildFirmwareItem(input: HealthReportInput): HealthCheckItem {
  const fw = (input.firmware || '').trim();
  const cat = (input.catalogVersion || '').trim();
  if (!fw || fw.toLowerCase() === 'unknown') {
    return {
      id: 'firmware',
      label: 'Firmware',
      value: 'Not reported',
      tone: 'info',
      detail: 'Firmware version is not available over this link.',
    };
  }
  return {
    id: 'firmware',
    label: 'Firmware',
    value: cat ? `${fw} · Catalog ${cat}` : fw,
    tone: 'ok',
    detail: 'Use Firmware update in Companion settings to check for a newer build.',
  };
}

function buildWiringItem(input: HealthReportInput): HealthCheckItem {
  const can0 = input.can0?.trim();
  const can1 = input.can1?.trim();
  if (!can0 && !can1) {
    return {
      id: 'can-wiring',
      label: 'CAN wiring',
      value: 'Wiring not reported',
      tone: 'info',
      detail: 'Older firmware and MQTT do not report CAN wiring. Some controls may need a bus that is not wired.',
    };
  }
  const parts = [
    `CAN 0: ${getBusLabel(can0 || 'none', true)}`,
    `CAN 1: ${getBusLabel(can1 || 'none', true)}`,
  ];
  if (input.mitmBridgeEnabled && can0 && can0 !== 'none' && can0 === can1) {
    parts.push('MITM Bridge');
  }
  const remoteKeys = Object.entries(input.remoteBuses ?? {})
    .filter(([, binding]) => Boolean(binding))
    .map(([busId]) => getBusLabel(busId, true));
  if (remoteKeys.length > 0) {
    parts.push(`Relay: ${remoteKeys.join(', ')}`);
  }
  return {
    id: 'can-wiring',
    label: 'CAN wiring',
    value: parts.join(' · '),
    tone: 'ok',
    detail: 'Controls that need an unwired bus stay turned off.',
  };
}

function buildLastUpdateItem(input: HealthReportInput, nowMs: number): HealthCheckItem {
  const ts = input.lastUpdatedAtMs;
  if (typeof ts !== 'number' || !Number.isFinite(ts)) {
    return {
      id: 'last-update',
      label: 'Last vehicle update',
      value: 'No live values yet',
      tone: 'warn',
      detail: 'Connect to the car module and refresh to get current values.',
    };
  }
  const ageMs = Math.max(0, nowMs - ts);
  const fresh = ageMs <= STALE_AFTER_MS;
  return {
    id: 'last-update',
    label: 'Last vehicle update',
    value: formatUpdatedAgo(ts, nowMs),
    tone: fresh ? 'ok' : 'warn',
    detail: fresh
      ? 'Live values are arriving from the car module.'
      : 'Values may be old. Reconnect or refresh the dashboard.',
  };
}

export function buildHealthReport(input: HealthReportInput): HealthReport {
  const nowMs = input.nowMs ?? Date.now();
  const items: HealthCheckItem[] = [
    buildBluetoothItem(input),
    buildPhoneKeyItem(input),
    buildNotificationItem(input),
    buildQuickAccessItem(input),
    buildRemoteItem(input),
    buildFirmwareItem(input),
    buildWiringItem(input),
    buildLastUpdateItem(input, nowMs),
  ];

  const failCount = items.filter((item) => item.tone === 'fail').length;
  const warnCount = items.filter((item) => item.tone === 'warn').length;
  const overall: HealthReport['overall'] = failCount > 0 ? 'fail' : warnCount > 0 ? 'warn' : 'ok';
  const attention = failCount + warnCount;
  const summaryLine =
    overall === 'ok'
      ? 'All checks passed'
      : `${attention} ${attention === 1 ? 'item needs' : 'items need'} attention`;

  return {
    generatedAtMs: nowMs,
    overall,
    items,
    summaryLine,
  };
}

const TONE_TAG: Record<HealthTone, string> = {
  ok: 'OK',
  warn: 'WARN',
  fail: 'FAIL',
  info: 'INFO',
};

export function formatHealthReportText(report: HealthReport): string {
  const lines: string[] = [
    'CAN Do connection health',
    `Generated: ${new Date(report.generatedAtMs).toISOString()}`,
    `Overall: ${report.summaryLine}`,
    '',
  ];
  for (const item of report.items) {
    const tag = TONE_TAG[item.tone];
    const detail = item.detail ? ` - ${item.detail}` : '';
    lines.push(`[${tag}] ${item.label}: ${item.value}${detail}`);
  }
  return lines.join('\n');
}
