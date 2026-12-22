import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { LocalNotifications } from '@capacitor/local-notifications';

const PAAK_NOTIFY_CHANNEL_ID = 'can_do_paak_events';
let channelCreated = false;

export function parseDoorLockState(value?: string | null): 'locked' | 'unlocked' | null {
  if (!value) return null;
  const lower = value.toLowerCase();
  if (lower.includes('unlock')) return 'unlocked';
  if (lower.includes('lock')) return 'locked';
  return null;
}

export async function triggerLockHaptic(locked: boolean, enabled: boolean): Promise<void> {
  if (!enabled) return;
  try {
    if (Capacitor.isNativePlatform()) {
      if (locked) {
        await Haptics.impact({ style: ImpactStyle.Medium });
      } else {
        await Haptics.notification({ type: NotificationType.Success });
      }
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(locked ? 40 : [30, 50, 30]);
    }
  } catch {
    // Ignore unsupported haptic hardware
  }
}

export async function triggerHoldHaptic(phase: 'start' | 'complete', enabled: boolean): Promise<void> {
  if (!enabled) return;
  try {
    if (Capacitor.isNativePlatform()) {
      if (phase === 'start') {
        await Haptics.impact({ style: ImpactStyle.Light });
      } else {
        await Haptics.notification({ type: NotificationType.Success });
      }
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(phase === 'start' ? 20 : [35, 45, 35]);
    }
  } catch {
    // Ignore unsupported haptic hardware
  }
}

export async function triggerCalibrationHaptic(enabled: boolean): Promise<void> {
  if (!enabled) return;
  try {
    if (Capacitor.isNativePlatform()) {
      await Haptics.impact({ style: ImpactStyle.Light });
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(25);
    }
  } catch {
    // Ignore
  }
}

export async function ensureNotificationPermission(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const current = await LocalNotifications.checkPermissions();
    if (current.display === 'granted') {
      await ensureAndroidChannel();
      return true;
    }
    const req = await LocalNotifications.requestPermissions();
    if (req.display === 'granted') {
      await ensureAndroidChannel();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function ensureAndroidChannel(): Promise<void> {
  if (channelCreated || Capacitor.getPlatform() !== 'android') return;
  try {
    await LocalNotifications.createChannel({
      id: PAAK_NOTIFY_CHANNEL_ID,
      name: 'Phone auto lock and unlock',
      description: 'Lock and unlock confirmations from your CAN Do vehicle module',
      importance: 4,
      vibration: true,
    });
    channelCreated = true;
  } catch {
    // Ignore if already exists or unsupported
  }
}

export async function notifyDoorLockTransition(
  locked: boolean,
  vehicleLabel: string,
  enabled: boolean
): Promise<void> {
  if (!enabled || !Capacitor.isNativePlatform()) return;
  try {
    const granted = await ensureNotificationPermission();
    if (!granted) return;
    await LocalNotifications.schedule({
      notifications: [
        {
          id: Math.floor(Date.now() % 2_000_000_000),
          title: locked ? 'Vehicle Locked' : 'Vehicle Unlocked',
          body: `${vehicleLabel} ${locked ? 'locked' : 'unlocked'} via CAN Do`,
          channelId: PAAK_NOTIFY_CHANNEL_ID,
          autoCancel: true,
        },
      ],
    });
  } catch {
    // Ignore notification scheduling errors
  }
}
