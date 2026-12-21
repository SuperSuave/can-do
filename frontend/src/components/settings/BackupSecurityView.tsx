import React from 'react';
import { Button, Switch } from '@heroui/react';
import {
  Car,
  Download,
  RotateCcw,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type { SystemStatusSnapshot } from '../../utils/systemStatus';
import type { UserPreferences } from '../../types/settings';
import type { AutomationRule } from '../../types/automation';
import { DeviceSecurityBackupSection } from '../DeviceSecurityBackupSection';

export interface BackupSecurityViewProps {
  status: SystemStatusSnapshot | null;
  connected: boolean;
  getApiUrl: (endpoint: string) => string;
  localPrefs: UserPreferences;
  automationRules: AutomationRule[];
  onUpdatePreferences: (updated: Partial<UserPreferences>) => void;
  onPullAutomationsFromDevice?: (silent?: boolean) => Promise<void>;
  onRefreshDevice: () => Promise<void>;
  onTriggerReboot: (title: string, message: string) => void;
  onManualReboot: () => void;
  onDownloadLogs: () => void;
  onRerunOnboarding?: () => void;
  showNotice: (message: string, type?: 'success' | 'error' | 'info') => void;
}

export const BackupSecurityView: React.FC<BackupSecurityViewProps> = ({
  status,
  connected,
  getApiUrl,
  localPrefs,
  automationRules,
  onUpdatePreferences,
  onPullAutomationsFromDevice,
  onRefreshDevice,
  onTriggerReboot,
  onManualReboot,
  onDownloadLogs,
  onRerunOnboarding,
  showNotice,
}) => {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="pb-4 border-b border-separator">
        <h2 className="text-lg font-semibold text-foreground tracking-tight">
          Backup & Security
        </h2>
        <p className="text-xs text-muted mt-0.5">
          Back up or restore your setup, turn on hardware encryption for saved passwords, and use bench tools.
        </p>
      </div>

      {/* Hardware NVS Encryption + Setup Backup / Restore */}
      <DeviceSecurityBackupSection
        status={status}
        connected={connected}
        getApiUrl={getApiUrl}
        preferences={localPrefs}
        automationRules={automationRules}
        onUpdatePreferences={onUpdatePreferences}
        onPullAutomationsFromDevice={onPullAutomationsFromDevice}
        onRefreshDevice={onRefreshDevice}
        onTriggerReboot={onTriggerReboot}
        showNotice={showNotice}
      />

      {/* Device Utilities & Bench Mode */}
      <section className="rounded-xl bg-surface border border-border overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-separator">
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Wrench className="w-4 h-4 text-accent" />
            <span>Device tools & bench mode</span>
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Offline preview, setup guide, log download, and device restart
          </p>
        </div>

        <div className="divide-y divide-separator">
          {/* Row 1: Dashboard Demo Telemetry */}
          <div className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Car className="w-3.5 h-3.5 text-muted shrink-0" />
                <span>Dashboard Preview & Bench Simulation</span>
              </div>
              <p className="text-[11px] text-muted mt-0.5">
                Show sample EV6 data on the dashboard when offline. This stops when live CAN data arrives.
              </p>
            </div>
            <Switch
              id="settings-demo-telemetry-switch"
              isSelected={Boolean(localPrefs.demo_telemetry_enabled)}
              onChange={isSelected => {
                onUpdatePreferences({ demo_telemetry_enabled: isSelected });
                showNotice(
                  isSelected ? 'Dashboard demo telemetry enabled' : 'Dashboard demo telemetry cleared',
                  'info'
                );
              }}
              size="sm"
              aria-label="Toggle Dashboard Demo Telemetry"
              className="shrink-0"
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
                <span className="text-xs font-medium text-muted">
                  {localPrefs.demo_telemetry_enabled ? 'On' : 'Off'}
                </span>
              </Switch.Content>
            </Switch>
          </div>

          {/* Row 2: Re-run Setup Wizard */}
          {onRerunOnboarding && (
            <div className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-muted shrink-0" />
                  <span>Setup guide</span>
                </div>
                <p className="text-[11px] text-muted mt-0.5">
                  Open the setup guide again for vehicle, units, CAN wiring, and Wi-Fi.
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onPress={onRerunOnboarding}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover text-foreground text-xs font-medium border border-border whitespace-nowrap shrink-0 w-fit"
              >
                <Sparkles className="w-3.5 h-3.5 text-accent" />
                <span>Open setup guide</span>
              </Button>
            </div>
          )}

          {/* Row 3: Session Logs */}
          <div className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Download className="w-3.5 h-3.5 text-muted shrink-0" />
                <span>Session logs</span>
              </div>
              <p className="text-[11px] text-muted mt-0.5">
                Download the WebSocket and system log messages from this browser session as a text file.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onPress={onDownloadLogs}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover text-foreground text-xs font-medium border border-border whitespace-nowrap shrink-0 w-fit"
            >
              <Download className="w-3.5 h-3.5 text-muted" />
              <span>Download Logs (.txt)</span>
            </Button>
          </div>

          {/* Row 4: Hardware Reboot */}
          <div className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <RotateCcw className="w-3.5 h-3.5 text-warning shrink-0" />
                <span>Restart device</span>
              </div>
              <p className="text-[11px] text-muted mt-0.5">
                Restarts the device and reconnects Wi-Fi, MQTT, and CAN.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onPress={onManualReboot}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover text-foreground text-xs font-medium border border-border whitespace-nowrap shrink-0 w-fit"
            >
              <RotateCcw className="w-3.5 h-3.5 text-warning" />
              <span>Reboot Device</span>
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
};
