export type SettingsSectionId =
  | 'overview'
  | 'vehicle'
  | 'power'
  | 'wifi'
  | 'mqtt'
  | 'companion'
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
        label: 'Overview & Status',
        shortLabel: 'Overview',
        description: 'Safety switches, bus protection, and automation counters',
      },
      {
        id: 'vehicle',
        label: 'Vehicle & CAN Wiring',
        shortLabel: 'Vehicle & CAN',
        description: 'Vehicle trim, feature changes, and CAN port wiring',
      },
      {
        id: 'power',
        label: 'Power & Time',
        shortLabel: 'Power & Time',
        description: '12V battery cut-off, quiet hours, battery checks, and device clock',
      },
    ],
  },
  {
    id: 'connectivity',
    label: 'Connectivity',
    items: [
      {
        id: 'wifi',
        label: 'Wi-Fi & Hotspot',
        shortLabel: 'Wi-Fi',
        description: 'Current network, saved Wi-Fi networks, built-in hotspot, and nearby scan',
      },
      {
        id: 'mqtt',
        label: 'HA & MQTT',
        shortLabel: 'HA & MQTT',
        description: 'Home Assistant connection, watched CAN messages, and MQTT password',
      },
      {
        id: 'companion',
        label: 'Companion App',
        shortLabel: 'Companion App',
        description: 'Pair phones, proximity auto lock and unlock, and driver profiles',
      },
      {
        id: 'bluetooth',
        label: 'Bluetooth',
        shortLabel: 'Bluetooth',
        description: 'Bluetooth remote controls, button combos, and proximity beacons',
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
        description: 'Installed versions, Wi-Fi updates, schedule, and manual firmware upload',
      },
      {
        id: 'security',
        label: 'Backup & Security',
        shortLabel: 'Backup & Security',
        description: 'Setup backup and restore, hardware password encryption, bench mode, and tools',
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
