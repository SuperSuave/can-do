import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import {
  buildChargingNotification,
  type ChargingNotificationOptions,
  type ChargingStatusSnapshot,
} from './chargingStatus';
import { ensureNotificationPermission } from './feedback';

interface ChargingStatusPlugin {
  update(options: {
    title: string;
    body: string;
    socPercent: number | null;
    charging: boolean;
    ongoing: boolean;
  }): Promise<{ shown?: boolean; error?: string }>;
  clear(): Promise<{ cleared?: boolean }>;
}

const NativeChargingStatus = registerPlugin<ChargingStatusPlugin>('ChargingStatus');

export const CHARGING_NOTIFICATION_ID = 420_001;

export const ChargingStatusBridge = {
  isNativeSupported(): boolean {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ChargingStatus');
  },

  /**
   * Updates (or clears) the ongoing charging notification / Live Activity.
   * On Android this is an ongoing notification with a charge progress bar.
   * On iOS this is a Live Activity (lock screen + Dynamic Island).
   * Returns true when a native notification was shown.
   */
  async update(
    snapshot: ChargingStatusSnapshot,
    opts: ChargingNotificationOptions
  ): Promise<boolean> {
    if (!snapshot.charging) {
      await this.clear();
      return false;
    }
    if (!this.isNativeSupported()) return false;
    const content = buildChargingNotification(snapshot, opts);
    if (!content) return false;
    try {
      await ensureNotificationPermission();
    } catch {
      // Permission check is best-effort; the native update call can still resolve.
    }
    try {
      const res = await NativeChargingStatus.update({
        title: content.title,
        body: content.body,
        socPercent: snapshot.socPercent,
        charging: true,
        ongoing: content.ongoing,
      });
      return Boolean(res?.shown);
    } catch {
      return false;
    }
  },

  async clear(): Promise<void> {
    if (!this.isNativeSupported()) return;
    try {
      await NativeChargingStatus.clear();
    } catch {
      // Ignore on unsupported platforms
    }
  },

  /**
   * Sends a one-shot local notification when charging stops after being active.
   */
  async notifyChargingComplete(opts: {
    vehicleTitle: string;
    socPercent: number | null;
  }): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    try {
      const granted = await ensureNotificationPermission();
      if (!granted) return false;
      const vehicleTitle = opts.vehicleTitle.trim() || 'Your car';
      const body =
        opts.socPercent !== null
          ? `${vehicleTitle} is at ${Math.round(opts.socPercent)}%`
          : `${vehicleTitle} finished charging`;
      await LocalNotifications.schedule({
        notifications: [
          {
            id: CHARGING_NOTIFICATION_ID,
            title: 'Charging complete',
            body,
            autoCancel: true,
          },
        ],
      });
      return true;
    } catch {
      return false;
    }
  },
};
