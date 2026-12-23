import React, { useState } from 'react';
import {
  Activity,
  Battery,
  Bluetooth,
  Car,
  ChevronDown,
  Radio,
  RefreshCw,
  Shield,
  Smartphone,
  Wifi,
} from 'lucide-react';
import {
  ALL_SETTINGS_ITEMS,
  SETTINGS_NAV_GROUPS,
  SettingsSectionId,
} from './settingsNav';

export interface SettingsSidebarIndicators {
  mqttEnabled?: boolean;
  mqttConnected?: boolean;
  hasUpdate?: boolean;
  isPowerGated?: boolean;
}

export interface SettingsSidebarProps {
  activeSection: SettingsSectionId;
  onSelectSection: (section: SettingsSectionId) => void;
  indicators?: SettingsSidebarIndicators;
}

const renderSectionIcon = (id: SettingsSectionId, isActive: boolean) => {
  const cls = `w-4 h-4 shrink-0 transition-colors ${isActive ? 'text-accent' : 'text-muted'}`;
  switch (id) {
    case 'overview':
      return <Activity className={cls} />;
    case 'vehicle':
      return <Car className={cls} />;
    case 'power':
      return <Battery className={cls} />;
    case 'wifi':
      return <Wifi className={cls} />;
    case 'mqtt':
      return <Radio className={cls} />;
    case 'companion':
      return <Smartphone className={cls} />;
    case 'bluetooth':
      return <Bluetooth className={cls} />;
    case 'updates':
      return <RefreshCw className={cls} />;
    case 'security':
      return <Shield className={cls} />;
  }
};

export const SettingsSidebar: React.FC<SettingsSidebarProps> = ({
  activeSection,
  onSelectSection,
  indicators,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const activeItem =
    ALL_SETTINGS_ITEMS.find(item => item.id === activeSection) || ALL_SETTINGS_ITEMS[0];
  const activeGroup = SETTINGS_NAV_GROUPS.find(g =>
    g.items.some(item => item.id === activeSection)
  );

  const renderLiveDot = (id: SettingsSectionId) => {
    if (id === 'mqtt' && indicators?.mqttEnabled) {
      return (
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${
            indicators.mqttConnected ? 'bg-success' : 'bg-warning'
          }`}
          title={indicators.mqttConnected ? 'MQTT Connected' : 'MQTT Disconnected / Connecting'}
        />
      );
    }
    if (id === 'updates' && indicators?.hasUpdate) {
      return (
        <span
          className="w-2 h-2 rounded-full shrink-0 bg-accent"
          title="Software update available"
        />
      );
    }
    if (id === 'power' && indicators?.isPowerGated) {
      return (
        <span
          className="w-2 h-2 rounded-full shrink-0 bg-danger"
          title="12V battery protection gate active"
        />
      );
    }
    return null;
  };

  const hasBackgroundAlert = Boolean(indicators?.hasUpdate || indicators?.isPowerGated);

  return (
    <>
      {/* Mobile / Tablet Grouped Section Switcher (zero horizontal overflow, 44px touch targets) */}
      <nav aria-label="Settings sections" className="lg:hidden w-full min-w-0 space-y-2">
        <button
          type="button"
          onClick={() => setMobileMenuOpen(prev => !prev)}
          aria-expanded={mobileMenuOpen}
          className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-surface border border-border flex items-center justify-between gap-3 text-left transition hover:bg-surface-secondary/60 cursor-pointer"
        >
          <span className="flex items-center gap-2.5 min-w-0">
            {renderSectionIcon(activeItem.id, true)}
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-foreground truncate">
                {activeItem.label}
              </span>
              {activeGroup && (
                <span className="block text-[11px] text-muted leading-tight">
                  {activeGroup.label}
                </span>
              )}
            </span>
          </span>

          <span className="flex items-center gap-2 shrink-0 text-xs font-medium text-muted">
            {hasBackgroundAlert && !mobileMenuOpen && (
              <span
                className={`w-2 h-2 rounded-full ${
                  indicators?.isPowerGated ? 'bg-danger' : 'bg-accent'
                }`}
                aria-hidden="true"
              />
            )}
            <span>{mobileMenuOpen ? 'Close' : 'Sections'}</span>
            <ChevronDown
              className={`w-4 h-4 text-muted transition-transform ${
                mobileMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </span>
        </button>

        {mobileMenuOpen && (
          <div className="w-full rounded-xl bg-surface border border-border p-3 space-y-3.5 shadow-sm">
            {SETTINGS_NAV_GROUPS.map(group => (
              <div key={group.id} className="space-y-1.5">
                <div className="px-1.5 text-[11px] font-semibold text-muted tracking-wide">
                  {group.label}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {group.items.map(item => {
                    const isActive = activeSection === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSelectSection(item.id);
                          setMobileMenuOpen(false);
                        }}
                        aria-current={isActive ? 'page' : undefined}
                        className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs transition-colors text-left cursor-pointer ${
                          isActive
                            ? 'bg-accent-soft/75 border border-accent/40 text-foreground font-semibold'
                            : 'bg-surface-secondary/50 border border-transparent text-muted hover:text-foreground hover:bg-surface-secondary font-medium'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          {renderSectionIcon(item.id, isActive)}
                          <span className="truncate">{item.label}</span>
                        </span>
                        {renderLiveDot(item.id)}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </nav>

      {/* Desktop 240px sticky grouped sidebar */}
      <aside aria-label="Settings navigation" className="hidden lg:block w-60 shrink-0">
        <nav className="sticky top-6 space-y-5">
          {SETTINGS_NAV_GROUPS.map(group => (
            <div key={group.id} className="space-y-1">
              <div className="px-3 pb-1 text-[11px] font-semibold text-muted tracking-wide">
                {group.label}
              </div>
              <div className="space-y-0.5">
                {group.items.map(item => {
                  const isActive = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectSection(item.id)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13px] transition-colors text-left cursor-pointer ${
                        isActive
                          ? 'bg-surface border border-border text-foreground font-semibold shadow-xs'
                          : 'border border-transparent text-muted hover:text-foreground hover:bg-surface-secondary/70 font-medium'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        {renderSectionIcon(item.id, isActive)}
                        <span className="truncate whitespace-nowrap">{item.label}</span>
                      </span>
                      {renderLiveDot(item.id)}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </aside>
    </>
  );
};
