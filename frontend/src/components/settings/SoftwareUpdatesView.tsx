import React, { useEffect, useState } from 'react';
import { Button, ProgressBar, Spinner, Switch } from '@heroui/react';
import {
  Check,
  ChevronDown,
  Clock,
  Cpu,
  Download,
  Globe,
  HardDrive,
  RefreshCw,
  Sliders,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { Catalog } from '../../types/catalog';
import type { UserPreferences } from '../../types/settings';
import type { SystemStatusSnapshot } from '../../utils/systemStatus';
import type {
  DeviceUpdateStatus,
  UpdateCheckResult,
} from '../../services/updateService';
import { formatAutoUpdateBlockReason } from '../../services/updateService';
import type { ChannelSummary } from './OverviewDiagnosticsView';
import { isRunningOnDevice } from '../../utils/hostUtils';

export interface SoftwareUpdatesViewProps {
  status: SystemStatusSnapshot | null;
  catalog?: Catalog;
  localPrefs: UserPreferences;
  isDevkitDevice: boolean;
  channelSummary: ChannelSummary;
  updateResult: UpdateCheckResult | null;
  deviceUpdateStatus: DeviceUpdateStatus | null;
  isCheckingUpdate: boolean;
  isExecutingUpdate: boolean;
  updateProgressPct: number;
  updateMessage: string;
  otaFile: File | null;
  otaUploading: boolean;
  otaProgress: number;
  otaStatus: string;
  onCheckForUpdates: () => void;
  onInstallCloudUpdates: () => void;
  onForceResyncCurrent: () => void;
  onSavePreferences: (updated: Partial<UserPreferences>) => void;
  onSelectOtaFile: (file: File | null) => void;
  onSubmitOtaUpload: (e: React.FormEvent) => void;
}

export const SoftwareUpdatesView: React.FC<SoftwareUpdatesViewProps> = ({
  status,
  catalog,
  localPrefs,
  isDevkitDevice,
  channelSummary,
  updateResult,
  deviceUpdateStatus,
  isCheckingUpdate,
  isExecutingUpdate,
  updateProgressPct,
  updateMessage,
  otaFile,
  otaUploading,
  otaProgress,
  otaStatus,
  onCheckForUpdates,
  onInstallCloudUpdates,
  onForceResyncCurrent,
  onSavePreferences,
  onSelectOtaFile,
  onSubmitOtaUpload,
}) => {
  const [manualOtaOpen, setManualOtaOpen] = useState(false);

  const binLabel = isDevkitDevice ? 'S3 DevKit .bin' : 'S3 .bin';
  const lastCheckLabel =
    deviceUpdateStatus && deviceUpdateStatus.last_check_epoch > 0
      ? new Date(deviceUpdateStatus.last_check_epoch * 1000).toLocaleString()
      : null;
  const blockReasonText = deviceUpdateStatus
    ? formatAutoUpdateBlockReason(
        deviceUpdateStatus.auto_install_blocked_reason,
        localPrefs.update_schedule.time
      )
    : null;

  // Automatically expand if an upload is active or a file was selected
  useEffect(() => {
    if (otaFile || otaUploading || otaStatus) {
      setManualOtaOpen(true);
    }
  }, [otaFile, otaUploading, otaStatus]);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-separator">
        <div>
          <h2 className="text-lg font-semibold text-foreground tracking-tight">
            Software Updates
          </h2>
          <p className="text-xs text-muted mt-0.5">
            Manage OTA firmware upgrades, message catalog sync, and web dashboard updates over Wi-Fi
          </p>
        </div>

        <Button
          variant="primary"
          size="sm"
          isDisabled={isCheckingUpdate || isExecutingUpdate}
          onPress={onCheckForUpdates}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground text-xs font-semibold whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpdate ? 'animate-spin' : ''}`} />
          <span>{isCheckingUpdate ? 'Checking...' : 'Check for Updates'}</span>
        </Button>
      </div>

      {/* Unified Installed Versions Strip */}
      <section className="rounded-xl bg-surface border border-border grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-separator overflow-hidden">
        {/* Component 1: ESP32 Firmware */}
        <div className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Cpu className="w-3.5 h-3.5 text-accent" />
              <span>ESP32 Firmware</span>
            </span>
            <span className="text-xs font-mono font-bold tabular-nums text-accent">
              {status?.can_do_version || (status ? 'unknown' : 'Loading...')}
            </span>
          </div>
          <div className="text-[11px] text-muted font-mono truncate">
            {status?.device_id || 'ESP32-S3'} ·{' '}
            {status?.can0 || status?.can1 ? (
              channelSummary.isMitmPair
                ? channelSummary.mitmBannerLabel
                : `${channelSummary.can0Label} / ${channelSummary.can1Label}`
            ) : (
              status?.twai_state || 'TWAI Active'
            )}
          </div>
        </div>

        {/* Component 2: Message Catalog */}
        <div className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <HardDrive className="w-3.5 h-3.5 text-success" />
              <span>Message Catalog</span>
            </span>
            <span className="text-xs font-mono font-bold tabular-nums text-success">
              {catalog?.can_do_version || 'Loading...'}
            </span>
          </div>
          <div className="text-[11px] text-muted font-mono tabular-nums">
            {catalog?.commands?.length || 0} signals · {catalog?.vehicles?.length || 0} trims
          </div>
        </div>

        {/* Component 3: Web Front-End */}
        <div className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Globe className="w-3.5 h-3.5 text-accent" />
              <span>Web Front-End</span>
            </span>
            <span className="text-xs font-mono font-bold tabular-nums text-foreground">
              {typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '—'}
            </span>
          </div>
          <div className="text-[11px] text-muted font-mono">
            {isRunningOnDevice() ? 'Embedded LittleFS' : 'Cloud / Dev'} · Optimized
          </div>
        </div>
      </section>

      {/* Staged Execution Progress Banner */}
      {isExecutingUpdate && (
        <section className="p-4 rounded-xl bg-accent-soft border border-accent/40 space-y-3">
          <div className="flex items-center justify-between text-xs font-semibold text-foreground">
            <span className="flex items-center gap-2">
              <Spinner size="sm" className="text-accent" />
              <span>{updateMessage || 'Applying Updates...'}</span>
            </span>
            <span className="font-mono tabular-nums text-accent">{updateProgressPct}%</span>
          </div>
          <ProgressBar
            value={updateProgressPct}
            minValue={0}
            maxValue={100}
            aria-label="Firmware Update Progress"
            className="w-full"
          >
            <ProgressBar.Track className="w-full bg-surface-tertiary rounded-full h-2 overflow-hidden relative">
              <ProgressBar.Fill className="bg-accent h-2 rounded-full transition-all duration-300" />
            </ProgressBar.Track>
          </ProgressBar>
          <div className="flex justify-between text-[11px] text-muted font-mono">
            <span>1. Front-End</span>
            <span>2. Message Catalog</span>
            <span>3. Firmware Binary</span>
          </div>
        </section>
      )}

      {/* Available Update Banner */}
      {updateResult?.has_update && !isExecutingUpdate && (
        <section className="p-4 sm:p-5 rounded-xl bg-accent-soft/80 border border-accent/40 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-accent/15 border border-accent/30 flex items-center justify-center text-accent shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-foreground">
                    {updateResult.release_name || updateResult.version}
                  </h3>
                  {updateResult.is_rebuild && (
                    <span className="text-[11px] font-semibold text-warning">
                      · Rebuilt release available
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted mt-0.5">
                  {updateResult.is_rebuild
                    ? 'A newer build was published under the current release tag.'
                    : (updateResult.notes || 'Verified stability and vehicle definition enhancements.')}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {updateResult.assets.firmware_url && (
                <a
                  href={updateResult.assets.firmware_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface hover:bg-default-hover text-foreground border border-border text-xs font-medium transition whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 text-accent" />
                  <span>{binLabel}</span>
                </a>
              )}
              <Button
                variant="primary"
                size="sm"
                onPress={onInstallCloudUpdates}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-accent-foreground text-xs font-semibold whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{updateResult.is_rebuild ? 'Re-sync & Update' : 'Install Updates'}</span>
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-2 border-t border-accent/20 text-[11px] text-muted">
            <span className="font-mono">Order: Front-End → Catalog → Firmware</span>
            {updateResult.components.frontend && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-foreground font-medium">Web Dashboard</span>
              </>
            )}
            {updateResult.components.catalog && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-foreground font-medium">Message Catalog</span>
              </>
            )}
            {updateResult.components.firmware && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-foreground font-medium">Firmware Binary</span>
              </>
            )}
          </div>
        </section>
      )}

      {/* Up to date strip */}
      {updateResult && !updateResult.has_update && !isExecutingUpdate && (
        <div className="px-4 py-3 rounded-xl bg-surface border border-border flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-muted">
            <Check className="w-4 h-4 text-success shrink-0" />
            <span>
              All components are up to date on{' '}
              <strong className="text-foreground font-mono">{updateResult.version}</strong>
            </span>
          </div>
          <button
            type="button"
            onClick={onForceResyncCurrent}
            className="text-xs font-medium text-accent hover:underline underline-offset-2 shrink-0 cursor-pointer"
          >
            Force re-sync current version
          </button>
        </div>
      )}

      {/* Update Policy & Scheduling */}
      <section className="rounded-xl bg-surface border border-border p-4 sm:p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Sliders className="w-4 h-4 text-accent" />
            <span>Autonomous Update Policy & Off-Hours Schedule</span>
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Runs directly on the ESP32-S3 over Wi-Fi — only auto-installs while parked, ignition OFF, and 12V battery healthy.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(
            [
              { id: 'auto', title: 'Full Auto', desc: 'ESP32 installs automatically when parked' },
              { id: 'prompt', title: 'Prompt Me', desc: 'ESP32 checks & notifies in dashboard' },
              { id: 'manual', title: 'Manual Only', desc: 'Never check automatically' },
            ] as const
          ).map(option => {
            const active = localPrefs.update_policy === option.id;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => onSavePreferences({ update_policy: option.id })}
                className={`p-3 rounded-lg border text-left transition cursor-pointer ${
                  active
                    ? 'bg-accent-soft/70 border-accent text-foreground'
                    : 'bg-surface-secondary/50 border-border text-muted hover:bg-default-hover'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold text-foreground">
                  <span>{option.title}</span>
                  {active && <Check className="w-3.5 h-3.5 text-accent" />}
                </div>
                <div className="text-[11px] text-muted mt-1">{option.desc}</div>
              </button>
            );
          })}
        </div>

        {localPrefs.update_policy !== 'manual' && (
          <div className="pt-4 border-t border-separator grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-foreground">Components Included</div>
              <div className="flex flex-wrap gap-4 text-xs">
                <Switch
                  isSelected={localPrefs.update_components.frontend}
                  onChange={isSelected =>
                    onSavePreferences({
                      update_components: { ...localPrefs.update_components, frontend: isSelected },
                    })
                  }
                  size="sm"
                  aria-label="Web Front-End"
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                    <span className="text-foreground">Web Front-End</span>
                  </Switch.Content>
                </Switch>

                <Switch
                  isSelected={localPrefs.update_components.catalog}
                  onChange={isSelected =>
                    onSavePreferences({
                      update_components: { ...localPrefs.update_components, catalog: isSelected },
                    })
                  }
                  size="sm"
                  aria-label="Message Catalog"
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                    <span className="text-foreground">Message Catalog</span>
                  </Switch.Content>
                </Switch>

                <Switch
                  isSelected={localPrefs.update_components.firmware}
                  onChange={isSelected =>
                    onSavePreferences({
                      update_components: { ...localPrefs.update_components, firmware: isSelected },
                    })
                  }
                  size="sm"
                  aria-label="Firmware Binary"
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                    <span className="text-foreground">Firmware</span>
                  </Switch.Content>
                </Switch>
              </div>
            </div>

            <div className="space-y-2.5 sm:pl-4 sm:border-l border-separator">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-accent" />
                  <span>Off-Hours Window</span>
                </span>
                <Switch
                  isSelected={localPrefs.update_schedule.enabled}
                  onChange={isSelected =>
                    onSavePreferences({
                      update_schedule: { ...localPrefs.update_schedule, enabled: isSelected },
                    })
                  }
                  size="sm"
                  aria-label="Off-Hours Scheduled Time"
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                    <span className="text-[11px] font-medium text-muted">
                      {localPrefs.update_schedule.enabled ? 'On' : 'Off'}
                    </span>
                  </Switch.Content>
                </Switch>
              </div>
              {localPrefs.update_schedule.enabled && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="time"
                    value={localPrefs.update_schedule.time}
                    onChange={e =>
                      onSavePreferences({
                        update_schedule: { ...localPrefs.update_schedule, time: e.target.value },
                      })
                    }
                    className="px-2.5 py-1 rounded-lg bg-surface-secondary border border-border text-xs text-foreground font-mono tabular-nums"
                  />
                  <span className="text-[11px] text-muted">2-hr window (device local time)</span>
                </div>
              )}
            </div>
          </div>
        )}

        {deviceUpdateStatus && (
          <div className="pt-3 border-t border-separator flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  localPrefs.update_policy === 'manual'
                    ? 'bg-muted/50'
                    : deviceUpdateStatus.auto_install_blocked_reason === 'wifi_disconnected' ||
                      deviceUpdateStatus.auto_install_blocked_reason === 'low_vbat'
                    ? 'bg-warning'
                    : 'bg-success'
                }`}
              />
              <span className="truncate">
                {localPrefs.update_policy === 'manual'
                  ? 'Autonomous background checks disabled'
                  : localPrefs.update_policy === 'prompt'
                  ? 'ESP32 checks GitHub every 15 minutes and flags updates here'
                  : blockReasonText ||
                    (deviceUpdateStatus.available?.has_update
                      ? 'Ready — installing on next parked cycle'
                      : 'Autonomous updates active — watching for new releases')}
              </span>
            </div>
            {lastCheckLabel && (
              <span className="font-mono text-[10px] text-muted shrink-0">
                Device checked: {lastCheckLabel}
              </span>
            )}
          </div>
        )}
      </section>

      {/* Collapsible Advanced Drawer: Manual Firmware Binary Flash */}
      <section className="rounded-xl bg-surface border border-border overflow-hidden">
        <button
          type="button"
          onClick={() => setManualOtaOpen(prev => !prev)}
          aria-expanded={manualOtaOpen}
          className="w-full px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-surface-secondary/50 transition cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Upload className="w-4 h-4 text-muted shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">
                Advanced: Manual Firmware Binary Flash
              </div>
              <div className="text-[11px] text-muted truncate">
                Upload a custom or release .bin file directly over Wi-Fi without a USB cable
              </div>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-muted shrink-0 transition-transform ${
              manualOtaOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        {manualOtaOpen && (
          <div className="px-4 sm:px-5 pb-5 pt-4 border-t border-separator space-y-4">
            {updateResult?.assets.firmware_url && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted">Need the official compiled image?</span>
                <a
                  href={updateResult.assets.firmware_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-accent font-medium hover:underline underline-offset-2 shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isDevkitDevice ? 'Download Latest S3 DevKit .bin' : 'Download Latest S3 .bin'}</span>
                </a>
              </div>
            )}

            <form onSubmit={onSubmitOtaUpload} className="space-y-3.5 max-w-lg">
              <div className="p-4 rounded-xl border border-dashed border-border hover:border-accent transition-colors text-center bg-surface-secondary/50">
                <Upload className="w-5 h-5 text-accent mx-auto mb-1.5" />
                <div className="text-xs font-semibold text-foreground">
                  {otaFile ? otaFile.name : 'Select firmware binary (.bin)'}
                </div>
                {otaFile && (
                  <div className="text-[11px] text-muted font-mono tabular-nums mt-0.5">
                    Size: {Math.round(otaFile.size / 1024)} KB
                  </div>
                )}
                <input
                  type="file"
                  accept=".bin"
                  onChange={e => onSelectOtaFile(e.target.files?.[0] || null)}
                  className="mt-2.5 block w-full text-xs text-muted file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-border file:text-xs file:font-semibold file:bg-surface file:text-accent hover:file:bg-default-hover cursor-pointer"
                />
              </div>

              {otaUploading && (
                <div className="space-y-1">
                  <div className="flex justify-between text-xs font-mono tabular-nums text-muted">
                    <span>Uploading Image...</span>
                    <span>{otaProgress}%</span>
                  </div>
                  <div className="w-full bg-surface-tertiary rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-accent h-2 rounded-full transition-all duration-300"
                      style={{ width: `${otaProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {otaStatus && (
                <div className="text-xs font-mono text-accent-soft-foreground bg-accent-soft p-2.5 rounded-lg border border-accent/30">
                  {otaStatus}
                </div>
              )}

              <Button
                type="submit"
                variant="primary"
                size="sm"
                isDisabled={!otaFile || otaUploading}
                className="px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-semibold text-xs"
              >
                {otaUploading ? 'Flashing Firmware...' : 'Flash Firmware Binary'}
              </Button>
            </form>
          </div>
        )}
      </section>
    </div>
  );
};
