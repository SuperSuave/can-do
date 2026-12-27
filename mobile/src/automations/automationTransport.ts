import type { AutomationSyncMode } from '@frontend/components/AutomationBuilder';
import type { DeviceInfo } from '../ble/protocol';
import type { RemoteAccessSettings } from '../ble/storage';
import { buildWebUiUrl } from '../data/dashboardConfig';
import { normalizeLanBaseUrl, normalizeMqttWsUrl } from '../remote/types';

export type AutomationSyncChoice = 'auto' | 'lan' | 'mqtt' | 'hotspot';

export const SOFTAP_BASE_URL = 'http://192.168.4.1';

export interface MobileAutomationMqttConfig {
  wsUrl: string;
  deviceId: string;
  username?: string;
  password?: string;
  topicPrefix: string;
}

export interface MobileAutomationSyncOption {
  id: Exclude<AutomationSyncChoice, 'auto'>;
  label: string;
  active: boolean;
}

export interface ResolvedMobileAutomationSync {
  mode: AutomationSyncMode;
  activeChoice: Exclude<AutomationSyncChoice, 'auto'> | 'offline';
  label: string;
  hint: string;
  lanBaseUrl?: string;
  mqttConfig?: MobileAutomationMqttConfig;
  choices: MobileAutomationSyncOption[];
}

export interface ResolveMobileAutomationSyncInput {
  transportMode: 'ble' | 'mqtt' | 'lan';
  deviceInfo: Pick<DeviceInfo, 'id' | 'wifi' | 'ip' | 'mdns'> | null;
  remoteSettings: RemoteAccessSettings;
  mqttPassword?: string | null;
  preferredChoice?: AutomationSyncChoice;
}

function formatHostDisplay(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.replace(/^https?:\/\//i, '');
  }
}

/**
 * Resolves the automation sync transport for the mobile app.
 * Strictly never uses BLE GATT for `automations.json` transfers so BLE relays,
 * PaaK, and NimBLE stay free of bulk transfer contention.
 */
export function resolveMobileAutomationSync(
  input: ResolveMobileAutomationSyncInput
): ResolvedMobileAutomationSync {
  const {
    transportMode,
    deviceInfo,
    remoteSettings,
    mqttPassword = '',
    preferredChoice = 'auto',
  } = input;

  // 1. Discover LAN HTTP base URL (never BLE)
  let lanBaseUrl: string | null = null;
  if (transportMode === 'lan') {
    lanBaseUrl = normalizeLanBaseUrl(remoteSettings.lanBaseUrl).httpUrl;
  }
  if (!lanBaseUrl && deviceInfo?.wifi) {
    lanBaseUrl = buildWebUiUrl(deviceInfo as DeviceInfo);
  }
  if (!lanBaseUrl && remoteSettings.mode === 'lan' && remoteSettings.lanBaseUrl.trim()) {
    lanBaseUrl = normalizeLanBaseUrl(remoteSettings.lanBaseUrl).httpUrl;
  }
  if (lanBaseUrl) {
    lanBaseUrl = lanBaseUrl.replace(/\/+$/, '');
  }

  // 2. Discover Remote MQTT WebSocket config
  const normalizedMqtt = normalizeMqttWsUrl(remoteSettings.mqttBrokerUrl);
  const resolvedDeviceId = (remoteSettings.deviceId || deviceInfo?.id || '').trim();
  const mqttConfig: MobileAutomationMqttConfig | null =
    normalizedMqtt.url && resolvedDeviceId
      ? {
          wsUrl: normalizedMqtt.url,
          deviceId: resolvedDeviceId,
          ...(remoteSettings.mqttUsername.trim()
            ? { username: remoteSettings.mqttUsername.trim() }
            : {}),
          ...(mqttPassword ? { password: mqttPassword } : {}),
          topicPrefix:
            (remoteSettings.mqttTopicPrefix || 'cando').trim().replace(/^\/+|\/+$/g, '') || 'cando',
        }
      : null;

  // 3. Pick effective mode according to preference and auto priority
  let resolvedChoice: Exclude<AutomationSyncChoice, 'auto'> | 'offline';
  if (preferredChoice === 'hotspot') {
    resolvedChoice = 'hotspot';
  } else if (preferredChoice === 'lan' && lanBaseUrl) {
    resolvedChoice = 'lan';
  } else if (preferredChoice === 'mqtt' && mqttConfig) {
    resolvedChoice = 'mqtt';
  } else if (transportMode === 'lan' && lanBaseUrl) {
    resolvedChoice = 'lan';
  } else if (transportMode === 'mqtt' && mqttConfig) {
    resolvedChoice = 'mqtt';
  } else if (lanBaseUrl) {
    resolvedChoice = 'lan';
  } else if (mqttConfig) {
    resolvedChoice = 'mqtt';
  } else {
    resolvedChoice = 'offline';
  }

  // Build available switcher pills (always offer Hotspot 192.168.4.1 if LAN isn't already SoftAP)
  const choices: MobileAutomationSyncOption[] = [];
  if (lanBaseUrl) {
    choices.push({
      id: 'lan',
      label: 'Local Wi-Fi',
      active: resolvedChoice === 'lan',
    });
  }
  if (mqttConfig) {
    choices.push({
      id: 'mqtt',
      label: 'Remote MQTT',
      active: resolvedChoice === 'mqtt',
    });
  }
  if (lanBaseUrl !== SOFTAP_BASE_URL) {
    choices.push({
      id: 'hotspot',
      label: 'Hotspot (192.168.4.1)',
      active: resolvedChoice === 'hotspot',
    });
  }

  if (resolvedChoice === 'lan' && lanBaseUrl) {
    return {
      mode: 'lan',
      activeChoice: 'lan',
      label: `Local Wi-Fi · ${formatHostDisplay(lanBaseUrl)}`,
      hint:
        transportMode === 'ble'
          ? 'Syncing over Wi-Fi so Bluetooth stays dedicated to live controls and relays.'
          : 'Full sync, live diagnostics, and Trigger Learn enabled.',
      lanBaseUrl,
      choices,
    };
  }

  if (resolvedChoice === 'hotspot') {
    return {
      mode: 'lan',
      activeChoice: 'hotspot',
      label: 'Module Hotspot · 192.168.4.1',
      hint: 'Join the CAN Do Wi-Fi hotspot on your phone, then tap Load or Save.',
      lanBaseUrl: SOFTAP_BASE_URL,
      choices,
    };
  }

  if (resolvedChoice === 'mqtt' && mqttConfig) {
    return {
      mode: 'mqtt',
      activeChoice: 'mqtt',
      label: `Remote MQTT · ${mqttConfig.deviceId}`,
      hint: 'Load & save over MQTT. Live Trigger Learn and raw CAN tests need Local Wi-Fi.',
      mqttConfig,
      choices,
    };
  }

  return {
    mode: 'offline',
    activeChoice: 'offline',
    label: 'Offline Drafts',
    hint: 'Bluetooth is reserved for live controls and relays. Join Local Wi-Fi, use Module Hotspot, or set up Remote MQTT to sync.',
    choices,
  };
}
