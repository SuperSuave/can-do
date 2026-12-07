export type SettingsSectionId =
  | 'overview'
  | 'vehicle'
  | 'power'
  | 'wifi'
  | 'mqtt'
  | 'bluetooth'
  | 'updates'
  | 'security';

export interface SettingsNavItem {
  id: SettingsSectionId;
  label: string;
  shortLabel: string;
  description: string;
}

export interface SettingsNavGroup {
  id: 'device' | 'connectivity' | 'maintenance';
  label: string;
  items: SettingsNavItem[];
}

export const SETTINGS_NAV_GROUPS: SettingsNavGroup[] = [
  {
    id: 'device',
    label: 'Device',
    items: [
      {
        id: 'overview',
        label: 'Overview & Diagnostics',
        shortLabel: 'Overview',
        description: 'Live hardware switches, bus protection, and edge automation counters',
      },
      {
        id: 'vehicle',
        label: 'Vehicle & CAN Wiring',
        shortLabel: 'Vehicle & CAN',
        description: 'Vehicle trim profile, equipped feature overrides, and dual-CAN port wiring',
      },
      {
        id: 'power',
        label: 'Power & Time',
        shortLabel: 'Power & Time',
        description: '12V auxiliary battery cutoff gate, quiet hours, UDS polling, and device clock',
      },
    ],
  },
  {
    id: 'connectivity',
    label: 'Connectivity',
    items: [
      {
        id: 'wifi',
        label: 'Wi-Fi & Access Point',
        shortLabel: 'Wi-Fi & AP',
        description: 'Station status, auto-roaming networks, SoftAP hotspot, and airwave scanner',
      },
      {
        id: 'mqtt',
        label: 'HA & MQTT',
        shortLabel: 'HA & MQTT',
        description: 'Home Assistant integration, monitored CAN IDs, and MQTT broker credentials',
      },
      {
        id: 'bluetooth',
        label: 'Bluetooth',
        shortLabel: 'Bluetooth',
        description: 'ESP32-S3 BLE HID controllers, button combos, and proximity beacons',
      },
    ],
  },
  {
    id: 'maintenance',
    label: 'Maintenance',
    items: [
      {
        id: 'updates',
        label: 'Software Updates',
        shortLabel: 'Updates',
        description: 'Installed component versions, cloud OTA upgrades, scheduling, and manual flash',
      },
      {
        id: 'security',
        label: 'Backup & Security',
        shortLabel: 'Backup & Security',
        description: 'Setup backup & restore, hardware NVS encryption, bench mode, and device utilities',
      },
    ],
  },
];

export const ALL_SETTINGS_ITEMS: SettingsNavItem[] = SETTINGS_NAV_GROUPS.flatMap(g => g.items);

const VALID_SECTIONS = new Set<SettingsSectionId>(ALL_SETTINGS_ITEMS.map(item => item.id));

export function normalizeSavedSettingsSection(raw: string | null): SettingsSectionId {
  if (!raw) return 'overview';
  if (raw === 'automations') return 'overview';
  if (raw === 'ota') return 'updates';
  if (VALID_SECTIONS.has(raw as SettingsSectionId)) {
    return raw as SettingsSectionId;
  }
  return 'overview';
}
