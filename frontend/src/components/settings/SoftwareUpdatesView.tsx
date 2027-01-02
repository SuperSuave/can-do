import React, { useEffect, useState } from 'react';
import { Button, ProgressBar, Spinner, Switch } from '@heroui/react';
import {
  Bluetooth,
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
import { describeRelayHw, relayControl } from '../../services/relayStore';
import { useRelays } from '../relays/useRelays';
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
  const [relayNotice, setRelayNotice] = useState<string | null>(null);
  const relaysSnapshot = useRelays();
  const pairedRelays = relaysSnapshot?.paired_relays ?? [];
  const relayOta = relaysSnapshot?.ota;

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
            Install firmware, vehicle command list, and web dashboard updates over Wi-Fi
          </p>
        </div>

        <Button
          variant="primary"
          size="sm"
          isDisabled={isCheckingUpdate || isExecutingUpdate}
          onPress={onCheckForUpdates}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-accent-foreground text-xs font-semibold whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpdate ? 'animate-spin' : ''}`} />
          <span>{isCheckingUpdate ? 'Checking...' : 'Check for Updates'}</span>
        </Button>
      </div>

      {/* Unified Installed Versions Strip */}
      <section className="rounded-2xl dash-tactile-card grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-separator overflow-hidden">
        {/* Component 1: ESP32 Firmware */}
        <div className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Cpu className="w-3.5 h-3.5 text-accent" />
              <span>Device firmware</span>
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
              status?.twai_state || 'CAN active'
            )}
          </div>
        </div>

        {/* Component 2: Message Catalog */}
        <div className="p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <HardDrive className="w-3.5 h-3.5 text-success" />
              <span>Vehicle command list</span>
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
              <span>Web dashboard</span>
            </span>
            <span className="text-xs font-mono font-bold tabular-nums text-foreground">
              {typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '—'}
            </span>
          </div>
          <div className="text-[11px] text-muted font-mono">
            {isRunningOnDevice() ? 'Stored on device' : 'Cloud / Dev'} · Optimized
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
              <ProgressBar.Fill className="bg-accent h-2 rounded-full transition duration-300" />
            </ProgressBar.Track>
          </ProgressBar>
          <div className="flex justify-between text-[11px] text-muted font-mono">
            <span>1. Web dashboard</span>
            <span>2. Vehicle command list</span>
            <span>3. Firmware</span>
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
                      · Updated build available
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted mt-0.5">
                  {updateResult.is_rebuild
                    ? 'A newer build of this version is available.'
                    : (updateResult.notes || 'Stability fixes and vehicle data updates.')}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {updateResult.assets.firmware_url && (
                <a
                  href={updateResult.assets.firmware_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl dash-tactile-btn text-foreground text-xs font-medium whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 text-accent" />
                  <span>{binLabel}</span>
                </a>
              )}
              <Button
                variant="primary"
                size="sm"
                onPress={onInstallCloudUpdates}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-accent-foreground text-xs font-semibold whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{updateResult.is_rebuild ? 'Sync and update' : 'Install updates'}</span>
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-2 border-t border-accent/20 text-[11px] text-muted">
            <span className="font-mono">Order: Web dashboard → Vehicle command list → Firmware</span>
            {updateResult.components.frontend && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-foreground font-medium">Web Dashboard</span>
              </>
            )}
            {updateResult.components.catalog && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-foreground font-medium">Vehicle command list</span>
              </>
            )}
            {updateResult.components.firmware && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-foreground font-medium">Firmware</span>
              </>
            )}
          </div>
        </section>
      )}

      {/* Up to date strip */}
      {updateResult && !updateResult.has_update && !isExecutingUpdate && (
        <div className="px-4 py-3 rounded-2xl dash-tactile-card flex flex-wrap items-center justify-between gap-3">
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
            Sync this version again
          </button>
        </div>
      )}

      {/* Paired BLE Relays Firmware Section (shown when >= 1 relay is paired) */}
      {pairedRelays.length > 0 && (
        <section className="rounded-2xl dash-tactile-card p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <Bluetooth className="w-4 h-4 text-accent" aria-hidden="true" />
                <span>Paired BLE Relays</span>
              </h3>
              <p className="text-xs text-muted mt-0.5">
                {localPrefs.update_policy === 'auto' && localPrefs.update_components.relays !== false
                  ? 'Automatic updates are on — paired relays update over Bluetooth when parked'
                  : 'Update paired CAN relays wirelessly over Bluetooth from this device'}
              </p>
            </div>
            {relaysSnapshot?.latest_relay_version && (
              <span className="text-[11px] font-mono text-muted shrink-0">
                Target: {relaysSnapshot.latest_relay_version}
              </span>
            )}
          </div>

          {relayNotice && (
            <p role="alert" className="text-xs text-danger">
              {relayNotice}
            </p>
          )}

          <ul className="divide-y divide-separator">
            {pairedRelays.map(relay => {
              const isThisOta = relayOta?.relay_id === relay.relay_id && relayOta.stage !== 'idle';
              const isIndet =
                relayOta?.stage === 'validating' ||
                relayOta?.stage === 'verifying' ||
                relayOta?.stage === 'rebooting';
              return (
                <li key={relay.relay_id} className="py-3 first:pt-1 last:pb-0 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-foreground">{relay.name}</span>
                        <span className="text-xs font-mono text-accent">{relay.fw_version}</span>
                        {relay.update_available && (
                          <span className="px-1.5 py-0.5 rounded-full bg-accent-soft text-accent border border-accent/30 text-[10px] font-semibold">
                            Update available
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-muted">
                        {describeRelayHw(relay.hw_type, relay.ports, relay.fd_mask)} · {relay.state}
                      </p>
                    </div>

                    {relay.ota_supported ? (
                      <Button
                        variant={relay.update_available ? 'primary' : 'secondary'}
                        size="sm"
                        isDisabled={
                          relay.state !== 'ready' ||
                          Boolean(relayOta?.in_progress) ||
                          isExecutingUpdate
                        }
                        onPress={async () => {
                          setRelayNotice(null);
                          const res = await relayControl({
                            action: 'ota_cloud',
                            relay_id: relay.relay_id,
                          });
                          if (!res.ok) setRelayNotice(res.message || 'Failed to start relay update');
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{relay.update_available ? 'Update via BLE' : 'Reinstall via BLE'}</span>
                      </Button>
                    ) : (
                      <span className="text-[11px] text-warning">
                        USB flash required once to enable BLE OTA
                      </span>
                    )}
                  </div>

                  {isThisOta && relayOta && (
                    <div className="space-y-1.5">
                      {relayOta.in_progress ? (
                        <>
                          <div className="flex items-center justify-between text-[11px]">
                            <span id={`upd-relay-ota-${relay.relay_id}`} className="text-foreground font-medium">
                              {relayOta.message || 'Updating relay…'}
                            </span>
                            <span className="font-mono tabular-nums text-accent">
                              {isIndet ? relayOta.stage : `${relayOta.progress}%`}
                            </span>
                          </div>
                          <progress
                            className="relay-ota-progress w-full h-2 block"
                            max={100}
                            value={isIndet ? undefined : relayOta.progress}
                            aria-labelledby={`upd-relay-ota-${relay.relay_id}`}
                          />
                        </>
                      ) : (
                        <p
                          role={relayOta.stage === 'error' ? 'alert' : 'status'}
                          className={`text-xs ${relayOta.stage === 'error' ? 'text-danger' : 'text-success'}`}
                        >
                          {relayOta.stage === 'error'
                            ? relayOta.error || relayOta.message || 'Relay update failed'
                            : relayOta.message || 'Relay updated'}
                        </p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Update Policy & Scheduling */}
      <section className="rounded-2xl dash-tactile-card p-4 sm:p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Sliders className="w-4 h-4 text-accent" />
            <span>Automatic update policy and overnight schedule</span>
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Updates run on the device over Wi-Fi. Automatic installs happen only while the car is parked, the engine is off, and the 12V battery is healthy.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(
            [
              { id: 'auto', title: 'Full Auto', desc: 'The device installs updates when parked' },
              { id: 'prompt', title: 'Prompt Me', desc: 'The device checks and shows a notice on the dashboard' },
              { id: 'manual', title: 'Manual Only', desc: 'Never check automatically' },
            ] as const
          ).map(option => {
            const active = localPrefs.update_policy === option.id;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => onSavePreferences({ update_policy: option.id })}
                className={`p-3 rounded-xl text-left cursor-pointer ${
                  active
                    ? 'border bg-accent-soft border-accent/55 text-foreground dash-tactile-raised-accent'
                    : 'dash-tactile-btn text-foreground/85 hover:text-foreground'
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
                  aria-label="Web dashboard"
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                    <span className="text-foreground">Web dashboard</span>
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
                  aria-label="Vehicle command list"
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                    <span className="text-foreground">Vehicle command list</span>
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
                  aria-label="Firmware"
                >
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                    <span className="text-foreground">Firmware</span>
                  </Switch.Content>
                </Switch>

                {pairedRelays.length > 0 && (
                  <Switch
                    isSelected={localPrefs.update_components.relays !== false}
                    onChange={isSelected =>
                      onSavePreferences({
                        update_components: { ...localPrefs.update_components, relays: isSelected },
                      })
                    }
                    size="sm"
                    aria-label="BLE relays"
                  >
                    <Switch.Content>
                      <Switch.Control>
                        <Switch.Thumb />
                      </Switch.Control>
                      <span className="text-foreground">BLE relays</span>
                    </Switch.Content>
                  </Switch>
                )}
              </div>
            </div>

            <div className="space-y-2.5 sm:pl-4 sm:border-l border-separator">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-accent" />
                  <span>Overnight window</span>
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
                  <span className="text-[11px] text-muted">2-hour window (device time)</span>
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
                      deviceUpdateStatus.auto_install_blocked_reason === 'low_vbat' ||
                      deviceUpdateStatus.auto_install_blocked_reason === 'relay_low_vbat'
                    ? 'bg-warning'
                    : 'bg-success'
                }`}
              />
              <span className="truncate">
                {localPrefs.update_policy === 'manual'
                  ? 'Automatic checks are off'
                  : localPrefs.update_policy === 'prompt'
                  ? 'The device checks GitHub every 15 minutes and shows updates here'
                  : blockReasonText ||
                    (deviceUpdateStatus.available?.has_update ||
                    (localPrefs.update_components.relays !== false &&
                      deviceUpdateStatus.available?.relays)
                      ? 'Ready. It will install at the next parked window.'
                      : 'Automatic updates are on. Looking for new releases.')}
              </span>
            </div>
            {lastCheckLabel && (
              <span className="font-mono text-[11px] text-muted shrink-0">
                Device checked: {lastCheckLabel}
              </span>
            )}
          </div>
        )}
      </section>

      {/* Collapsible Advanced Drawer: Manual Firmware Binary Flash */}
      <section className="rounded-2xl dash-tactile-card overflow-hidden">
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
                Advanced: Manual firmware upload
              </div>
              <div className="text-[11px] text-muted truncate">
                Upload a firmware .bin file over Wi-Fi without a USB cable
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
                <span className="text-muted">Need the official firmware file?</span>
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
                  {otaFile ? otaFile.name : 'Select firmware file (.bin)'}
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
                    <span>Uploading firmware...</span>
                    <span>{otaProgress}%</span>
                  </div>
                  <div className="w-full bg-surface-tertiary rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-accent h-2 rounded-full transition duration-300"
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
                className="px-4 py-2 rounded-xl text-accent-foreground font-semibold text-xs"
              >
                {otaUploading ? 'Installing firmware...' : 'Install firmware'}
              </Button>
            </form>
          </div>
        )}
      </section>
    </div>
  );
};
