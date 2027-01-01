import { Capacitor, registerPlugin } from '@capacitor/core';
import type { BackgroundTransportMode } from './backgroundStatus';

export interface PaakBackgroundConfig {
  enabled: boolean;
  deviceId: string;
  bleDeviceId: string;
  deviceName?: string;
  phoneId: string;
  keyHex: string;
  findMyCarEnabled?: boolean;
  chargingStatusEnabled?: boolean;
  chargingNotifyComplete?: boolean;
  chargingActive?: boolean;
  vehicleTitle?: string;
  unitSystem?: string;
  transportMode?: 'ble' | 'lan' | 'mqtt';
  remoteLanBaseUrl?: string;
  remoteMqttUrl?: string;
  remoteMqttUsername?: string;
  remoteMqttPassword?: string;
  remoteMqttTopicPrefix?: string;
  remoteDeviceId?: string;
}

export interface PaakBackgroundStatus {
  supported: boolean;
  running: boolean;
  standby?: boolean;
  connected: boolean;
  authenticated: boolean;
  bleActive?: boolean;
  remoteActive?: boolean;
  ignoringBatteryOptimizations: boolean;
  transportMode?: BackgroundTransportMode;
  platform: 'android' | 'ios' | 'web';
}

export interface PaakBackgroundPlugin {
  configure(options: PaakBackgroundConfig): Promise<{ configured: boolean }>;
  enterStandby(): Promise<{ running: boolean; standby?: boolean }>;
  start(): Promise<{ running: boolean }>;
  stop(): Promise<{ running: boolean }>;
  getStatus(): Promise<PaakBackgroundStatus>;
  isIgnoringBatteryOptimizations(): Promise<{ ignoring: boolean }>;
  requestBatteryOptimizationExemption(): Promise<{ requested: boolean }>;
}

const NativePaakBackground = registerPlugin<PaakBackgroundPlugin>('PaakBackground');

const WEB_FALLBACK_STATUS: PaakBackgroundStatus = {
  supported: false,
  running: false,
  standby: false,
  connected: false,
  authenticated: false,
  ignoringBatteryOptimizations: true,
  transportMode: 'ble',
  platform: 'web',
};

/**
 * Cross-platform wrapper around the native PaakBackground Capacitor plugin.
 * On Android: drives PaakBackgroundService (foregroundServiceType="connectedDevice")
 * with autoConnect=true GATT reconnect and silent HMAC-SHA256 AUTH (no EVENT_STATE).
 * On iOS: drives CBCentralManager state restoration filtered by GATT_SERVICE_UUID.
 * On Web/Mock: degrades cleanly to no-op stubs.
 */
export const PaakBackgroundBridge = {
  isNativeSupported(): boolean {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('PaakBackground');
  },

  async configure(config: PaakBackgroundConfig): Promise<boolean> {
    if (!this.isNativeSupported()) return false;
    try {
      const res = await NativePaakBackground.configure(config);
      return Boolean(res?.configured);
    } catch {
      return false;
    }
  },

  async enterStandby(): Promise<boolean> {
    if (!this.isNativeSupported()) return false;
    try {
      const res = await NativePaakBackground.enterStandby();
      return Boolean(res?.running);
    } catch {
      return false;
    }
  },

  async start(): Promise<boolean> {
    if (!this.isNativeSupported()) return false;
    try {
      const res = await NativePaakBackground.start();
      return Boolean(res?.running);
    } catch {
      return false;
    }
  },

  async stop(): Promise<boolean> {
    if (!this.isNativeSupported()) return false;
    try {
      const res = await NativePaakBackground.stop();
      return !res?.running;
    } catch {
      return false;
    }
  },

  async getStatus(): Promise<PaakBackgroundStatus> {
    if (!this.isNativeSupported()) return { ...WEB_FALLBACK_STATUS };
    try {
      return await NativePaakBackground.getStatus();
    } catch {
      return { ...WEB_FALLBACK_STATUS };
    }
  },

  async isIgnoringBatteryOptimizations(): Promise<boolean> {
    if (!this.isNativeSupported()) return true;
    try {
      const res = await NativePaakBackground.isIgnoringBatteryOptimizations();
      return Boolean(res?.ignoring);
    } catch {
      return true;
    }
  },

  async requestBatteryOptimizationExemption(): Promise<boolean> {
    if (!this.isNativeSupported()) return false;
    try {
      const res = await NativePaakBackground.requestBatteryOptimizationExemption();
      return Boolean(res?.requested);
    } catch {
      return false;
    }
  },
};
