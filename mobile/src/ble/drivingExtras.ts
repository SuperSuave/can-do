import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface DrivingExtrasNativeConfig {
  navForwardingEnabled: boolean;
  mediaPopupEnabled: boolean;
  alertPopupEnabled: boolean;
  abrpEnabled?: boolean;
  abrpIntervalSec?: number;
  abrpIncludeGps?: boolean;
  abrpUserToken?: string;
  abrpApiKey?: string;
}

export interface DrivingExtrasNativeStatus {
  supported: boolean;
  platform: 'android' | 'ios' | 'web';
  notificationAccessGranted: boolean;
  androidAutoSupported: boolean;
  navForwardedCount: number;
  mediaForwardedCount: number;
  navDebugLogCount?: number;
  abrpBgSentCount?: number;
  abrpBgLastSentAtMs?: number;
  abrpBgLastError?: string;
  abrpHasBundledApiKey?: boolean;
}

export interface BleForwardRawEvent {
  rawJson: string;
  reqId: number;
}

interface DrivingExtrasPlugin {
  configure(options: DrivingExtrasNativeConfig): Promise<{ configured: boolean }>;
  getStatus(): Promise<DrivingExtrasNativeStatus>;
  openNotificationListenerSettings(): Promise<{ opened: boolean }>;
  syncBmsTelemetry(options: {
    hvPowerText: string;
    battTempText: string;
  }): Promise<{ synced: boolean }>;
  getNavDebugLog(): Promise<{ log: string; count: number }>;
  copyNavDebugLog(): Promise<{ copied: boolean; count: number; chars: number }>;
  clearNavDebugLog(): Promise<{ cleared: boolean }>;
  reportForwardResult(options: {
    reqId: number;
    ok: boolean;
    detail: string;
  }): Promise<{ logged: boolean }>;
  addListener(
    eventName: 'bleForwardRaw',
    listenerFunc: (event: BleForwardRawEvent) => void
  ): Promise<PluginListenerHandle>;
}

const NativeDrivingExtras = registerPlugin<DrivingExtrasPlugin>('DrivingExtras');

const WEB_FALLBACK_STATUS: DrivingExtrasNativeStatus = {
  supported: false,
  platform: 'web',
  notificationAccessGranted: false,
  androidAutoSupported: false,
  navForwardedCount: 0,
  mediaForwardedCount: 0,
  navDebugLogCount: 0,
};

export const DrivingExtrasBridge = {
  isNativeSupported(): boolean {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('DrivingExtras');
  },

  async configure(cfg: DrivingExtrasNativeConfig): Promise<boolean> {
    if (!this.isNativeSupported()) return false;
    try {
      const res = await NativeDrivingExtras.configure(cfg);
      return Boolean(res?.configured);
    } catch {
      return false;
    }
  },

  async getStatus(): Promise<DrivingExtrasNativeStatus> {
    if (!this.isNativeSupported()) return { ...WEB_FALLBACK_STATUS };
    try {
      return await NativeDrivingExtras.getStatus();
    } catch {
      return { ...WEB_FALLBACK_STATUS };
    }
  },

  async openNotificationListenerSettings(): Promise<boolean> {
    if (!this.isNativeSupported()) return false;
    try {
      const res = await NativeDrivingExtras.openNotificationListenerSettings();
      return Boolean(res?.opened);
    } catch {
      return false;
    }
  },

  async syncBmsTelemetry(hvPowerText: string, battTempText: string): Promise<void> {
    if (!this.isNativeSupported()) return;
    try {
      await NativeDrivingExtras.syncBmsTelemetry({ hvPowerText, battTempText });
    } catch {
      // Ignore
    }
  },

  async getNavDebugLog(): Promise<{ log: string; count: number }> {
    if (!this.isNativeSupported()) return { log: '', count: 0 };
    try {
      return await NativeDrivingExtras.getNavDebugLog();
    } catch {
      return { log: '', count: 0 };
    }
  },

  async copyNavDebugLog(): Promise<{ copied: boolean; count: number; chars: number }> {
    if (!this.isNativeSupported()) return { copied: false, count: 0, chars: 0 };
    try {
      return await NativeDrivingExtras.copyNavDebugLog();
    } catch {
      return { copied: false, count: 0, chars: 0 };
    }
  },

  async clearNavDebugLog(): Promise<boolean> {
    if (!this.isNativeSupported()) return false;
    try {
      const res = await NativeDrivingExtras.clearNavDebugLog();
      return Boolean(res?.cleared);
    } catch {
      return false;
    }
  },

  async reportForwardResult(reqId: number, ok: boolean, detail: string): Promise<void> {
    if (!this.isNativeSupported()) return;
    try {
      await NativeDrivingExtras.reportForwardResult({ reqId, ok, detail });
    } catch {
      // Ignore diagnostic logging failures
    }
  },

  async addBleForwardListener(
    cb: (event: BleForwardRawEvent) => void
  ): Promise<() => Promise<void>> {
    if (!this.isNativeSupported()) {
      return async () => {};
    }
    try {
      const handle = await NativeDrivingExtras.addListener('bleForwardRaw', cb);
      return async () => {
        await handle.remove();
      };
    } catch {
      return async () => {};
    }
  },
};
