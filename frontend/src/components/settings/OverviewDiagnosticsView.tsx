import React from 'react';
import { Alert, Button, Switch } from '@heroui/react';
import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  RefreshCw,
  Shield,
  SignalHigh,
  SignalLow,
  SignalMedium,
  SignalZero,
  Wifi,
  Zap,
} from 'lucide-react';
import type { SystemStatusSnapshot } from '../../utils/systemStatus';
import type { AutomationRule } from '../../types/automation';
import type { AutomationDiag, WifiStatus } from '../DeviceDashboard';
import { MITM_MISMATCH_LOCK_REASON } from '../../utils/busTopology';

export interface ChannelSummary {
  isMitmPair: boolean;
  mitmBannerLabel?: string;
  can0Label: string;
  can1Label: string;
  can0Bus: string;
  can1Bus: string;
}

export interface OverviewDiagnosticsViewProps {
  connected: boolean;
  status: SystemStatusSnapshot | null;
  wifi: WifiStatus | null;
  automations: AutomationDiag[];
  automationRules: AutomationRule[];
  automationsLoading: boolean;
  channelSummary: ChannelSummary;
  mitmEligible: boolean;
  effectiveMitmEnabled: boolean;
  wiringSaving: boolean;
  isDeployingRules: boolean;
  isPullingRules: boolean;
  onToggleAutomations: (nextVal?: boolean) => void;
  onToggleListenOnly: (nextVal?: boolean) => void;
  onToggleSniffer: (nextVal?: boolean) => void;
  onToggleMitmBridge: (nextVal?: boolean) => void;
  onDeploy?: () => void;
  onPull?: () => void;
  onRefreshDiagnostics: () => void;
  onNavigateToAutomations?: () => void;
}

const getSignalIcon = (rssi: number) => {
  if (rssi >= -60) return <SignalHigh className="w-3.5 h-3.5 text-success" />;
  if (rssi >= -75) return <SignalMedium className="w-3.5 h-3.5 text-accent" />;
  if (rssi >= -85) return <SignalLow className="w-3.5 h-3.5 text-warning" />;
  return <SignalZero className="w-3.5 h-3.5 text-danger" />;
};

export const OverviewDiagnosticsView: React.FC<OverviewDiagnosticsViewProps> = ({
  connected,
  status,
  wifi,
  automations,
  automationRules,
  automationsLoading,
  channelSummary,
  mitmEligible,
  effectiveMitmEnabled,
  wiringSaving,
  isDeployingRules,
  isPullingRules,
  onToggleAutomations,
  onToggleListenOnly,
  onToggleSniffer,
  onToggleMitmBridge,
  onDeploy,
  onPull,
  onRefreshDiagnostics,
  onNavigateToAutomations,
}) => {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-separator">
        <div>
          <h2 className="text-lg font-semibold text-foreground tracking-tight">
            Overview & Diagnostics
          </h2>
          <p className="text-xs text-muted mt-0.5">
            Live hardware safety switches, CAN channel state, and edge automation rule counters
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onDeploy && (
            <Button
              variant="primary"
              size="sm"
              onPress={onDeploy}
              isDisabled={isDeployingRules}
              className="px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-accent-foreground font-semibold text-xs inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ArrowUpFromLine className={`w-3.5 h-3.5 ${isDeployingRules ? 'animate-bounce' : ''}`} />
              <span>Deploy Rules</span>
            </Button>
          )}
          {onPull && (
            <Button
              variant="outline"
              size="sm"
              onPress={onPull}
              isDisabled={isPullingRules}
              className="px-3 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover border border-border text-foreground font-medium text-xs inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ArrowDownToLine className={`w-3.5 h-3.5 ${isPullingRules ? 'animate-bounce' : ''}`} />
              <span>Pull</span>
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            isIconOnly
            onPress={onRefreshDiagnostics}
            isDisabled={automationsLoading}
            className="p-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover border border-border text-foreground"
            aria-label="Refresh diagnostics"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${automationsLoading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {/* Advisory banner when sniffer mode is active */}
      {status?.sniffer_mode && (
        <Alert status="warning" className="p-3 rounded-xl border text-xs font-medium">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>
              Passive Sniffer Mode is active: Outgoing CAN packets are strictly silenced to protect diagnostic stability on sensitive vehicle buses.
            </Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      {/* Hardware & Engine Control Deck (2x2 clean grid) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {/* Control 1: Automations Engine */}
        <div className="rounded-xl bg-surface border border-border p-4 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-muted">
            <span className="font-medium">Automations Engine</span>
            <Zap className="w-4 h-4 text-warning" />
          </div>
          <div className="flex items-baseline gap-2 font-mono tabular-nums">
            <span
              className={`text-base font-bold ${
                status?.automations_enabled ? 'text-success' : 'text-muted'
              }`}
            >
              {status?.automations_enabled ? 'Active' : 'Muted'}
            </span>
            <span className="text-xs text-muted">
              · {automations.length > 0 ? automations.length : automationRules.length} rules
            </span>
          </div>
          <div className="text-xs text-muted pt-2 border-t border-separator flex items-center justify-between">
            <span>Edge evaluation loop</span>
            <Switch
              isSelected={status?.automations_enabled ?? false}
              onChange={onToggleAutomations}
              size="sm"
              aria-label="Toggle Automations"
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          </div>
        </div>

        {/* Control 2: CAN HAT Channels & Listen-Only */}
        <div className="rounded-xl bg-surface border border-border p-4 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-muted">
            <span className="font-medium">{status?.can0 || status?.can1 ? 'CAN HAT Channels' : 'CAN Bus Wiring'}</span>
            <Activity className="w-4 h-4 text-accent" />
          </div>
          <div className="flex items-center gap-2 flex-wrap font-mono text-xs tabular-nums">
            {channelSummary.isMitmPair ? (
              <span
                className={`font-bold ${
                  status?.can0?.bus_off || status?.can1?.bus_off
                    ? 'text-danger'
                    : status?.can0?.online && status?.can1?.online
                    ? 'text-accent'
                    : 'text-warning'
                }`}
              >
                {channelSummary.mitmBannerLabel}
              </span>
            ) : (
              ([
                { key: 'can0' as const, label: channelSummary.can0Label, busId: channelSummary.can0Bus },
                { key: 'can1' as const, label: channelSummary.can1Label, busId: channelSummary.can1Bus },
              ]).map((ch, idx) => {
                const bus = status?.[ch.key];
                const isUnconnected = ch.busId === 'none';
                const isBusOff = Boolean(bus?.bus_off);
                const isListenOnly = Boolean(bus?.listen_only);
                const isOk = Boolean(bus?.online && !isBusOff && !isUnconnected);
                return (
                  <React.Fragment key={ch.key}>
                    {idx > 0 && <span aria-hidden="true" className="text-border">/</span>}
                    <span
                      className={`font-semibold ${
                        isBusOff
                          ? 'text-danger'
                          : isListenOnly
                          ? 'text-warning'
                          : isOk
                          ? 'text-success'
                          : 'text-muted'
                      }`}
                    >
                      {ch.label}
                      {isBusOff ? ' (Bus-Off)' : isListenOnly ? ' (RO)' : ''}
                    </span>
                  </React.Fragment>
                );
              })
            )}
          </div>
          <div className="text-xs text-muted pt-2 border-t border-separator flex items-center justify-between">
            <span className="truncate font-mono text-[11px]">
              {status?.hardware_listen_only
                ? 'Stealth Listen-Only'
                : status?.twai_state || (connected ? 'Normal PHY ACK' : 'Offline Preview')}
            </span>
            <Switch
              isSelected={status?.hardware_listen_only ?? false}
              onChange={onToggleListenOnly}
              size="sm"
              aria-label="Toggle Listen-Only Mode"
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          </div>
        </div>

        {/* Control 3: Wi-Fi Link Summary */}
        <div className="rounded-xl bg-surface border border-border p-4 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-muted">
            <span className="font-medium">Wi-Fi Link</span>
            {wifi?.sta_rssi ? getSignalIcon(wifi.sta_rssi) : <Wifi className="w-4 h-4 text-accent" />}
          </div>
          <div className="text-base font-bold text-foreground truncate font-mono">
            {wifi?.sta_connected ? wifi.sta_ssid : (wifi?.ap_active ? 'CAN Do SoftAP' : 'No Link')}
          </div>
          <div className="text-xs text-muted pt-2 border-t border-separator font-mono tabular-nums flex items-center justify-between gap-2">
            <span className="truncate">{wifi?.sta_ip || wifi?.ap_ip || '192.168.4.1'}</span>
            {wifi?.sta_rssi ? (
              <span className="text-foreground font-semibold shrink-0">{wifi.sta_rssi} dBm</span>
            ) : (
              <span className="text-muted shrink-0">AP Mode</span>
            )}
          </div>
        </div>

        {/* Control 4: Bus Protection & MITM Bridge */}
        <div className="rounded-xl bg-surface border border-border p-4 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-muted">
            <span className="font-medium">Bus Protection</span>
            <Shield className={`w-4 h-4 ${status?.sniffer_mode ? 'text-warning' : 'text-success'}`} />
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div
                className={`text-base font-bold font-mono ${
                  status?.sniffer_mode ? 'text-warning' : 'text-success'
                }`}
              >
                {status?.sniffer_mode ? 'Passive (No Tx)' : 'Bidirectional'}
              </div>
              <div className="text-[11px] text-muted truncate">
                {status?.sniffer_mode ? 'Zero bus collision risk' : 'Transmit commands active'}
              </div>
            </div>
            <Switch
              isSelected={status?.sniffer_mode ?? false}
              onChange={onToggleSniffer}
              size="sm"
              aria-label="Toggle Passive Sniffer"
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          </div>

          {(status?.dual_can || !connected) && (
            <div className="pt-2 border-t border-separator flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <div className="font-medium text-foreground flex items-center gap-1.5">
                  <span>MITM Bridge</span>
                  <span aria-hidden="true" className="text-border">·</span>
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      !mitmEligible
                        ? 'text-muted'
                        : status?.sniffer_mode || status?.hardware_listen_only
                        ? 'text-warning'
                        : effectiveMitmEnabled
                        ? 'text-accent'
                        : 'text-muted'
                    }`}
                  >
                    {!mitmEligible
                      ? 'Locked'
                      : status?.sniffer_mode || status?.hardware_listen_only
                      ? 'Paused'
                      : effectiveMitmEnabled
                      ? 'Active'
                      : 'Bypass'}
                  </span>
                </div>
                <span
                  className="text-[11px] text-muted block truncate"
                  title={!mitmEligible ? MITM_MISMATCH_LOCK_REASON : undefined}
                >
                  {!mitmEligible
                    ? MITM_MISMATCH_LOCK_REASON
                    : status?.sniffer_mode || status?.hardware_listen_only
                    ? 'Silenced by passive or listen-only mode'
                    : effectiveMitmEnabled
                    ? (channelSummary.mitmBannerLabel || 'Inline CAN0 ⇄ CAN1 filtering active')
                    : 'Both ports on same bus — ready for inline MITM'}
                </span>
              </div>
              <Switch
                isSelected={effectiveMitmEnabled}
                isDisabled={!mitmEligible || Boolean(status?.sniffer_mode || status?.hardware_listen_only) || wiringSaving}
                onChange={onToggleMitmBridge}
                size="sm"
                aria-label="Toggle Dual-CAN MITM Bridge"
              >
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>
            </div>
          )}
        </div>
      </div>

      {/* Edge Automations Diagnostics List */}
      <section className="rounded-xl bg-surface border border-border overflow-hidden">
        <div className="px-4 py-3.5 border-b border-separator flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              Edge Automations Diagnostics
            </h3>
            <p className="text-xs text-muted">
              Real-time trigger counters and cooldown state running on ESP32 LittleFS
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-muted">
            {Array.isArray(automations) ? automations.length : 0} active
          </span>
        </div>

        <div className="p-4">
          {!Array.isArray(automations) || automations.length === 0 ? (
            <div className="text-center py-10 text-muted border border-dashed border-border rounded-xl">
              <Zap className="w-7 h-7 text-warning/60 mx-auto mb-2" />
              <h4 className="text-sm font-semibold text-foreground">
                {automationsLoading ? 'Querying device diagnostic endpoint...' : 'No active automation rules on device'}
              </h4>
              <p className="text-xs text-muted max-w-sm mx-auto mt-1 mb-4">
                Deploy your rules from the Automation Builder or check your device connection.
              </p>
              {onNavigateToAutomations && (
                <Button
                  variant="outline"
                  size="sm"
                  onPress={onNavigateToAutomations}
                  className="px-4 py-1.5 rounded-lg bg-surface-secondary hover:bg-default-hover border border-border text-xs font-semibold text-accent"
                >
                  Open Automation Builder
                </Button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-separator border border-border rounded-xl overflow-hidden">
              {automations.map(rule => (
                <div
                  key={rule.id}
                  className="p-3.5 bg-surface hover:bg-surface-secondary/40 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold text-xs text-foreground truncate" title={rule.name || rule.id}>
                        {rule.name || rule.id}
                      </span>
                      <span aria-hidden="true" className="text-border">·</span>
                      <span
                        className={`text-[11px] font-semibold ${
                          rule.enabled ? 'text-success' : 'text-muted'
                        }`}
                      >
                        {rule.enabled ? 'Active' : 'Muted'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono tabular-nums text-muted">
                      <span>
                        Mode: <strong className="text-foreground uppercase">{rule.trigger_mode || 'any'}</strong>
                        {rule.trigger_mode && rule.trigger_mode !== 'any'
                          ? ` (${Math.round((rule.trigger_window_ms ?? 8000) / 1000)}s)`
                          : ''}
                      </span>
                      <span aria-hidden="true" className="text-border">·</span>
                      <span>
                        Triggers: <strong className="text-foreground">{rule.triggers?.length || 0}</strong>
                      </span>
                      <span aria-hidden="true" className="text-border">·</span>
                      <span>
                        Actions: <strong className="text-foreground">{rule.actions?.length || 0}</strong>
                      </span>
                      <span aria-hidden="true" className="text-border">·</span>
                      <span>
                        Cooldown: <strong className="text-foreground">{rule.cooldown_ms ?? 500}ms</strong>
                      </span>
                    </div>
                  </div>

                  <div className="text-[11px] font-mono tabular-nums text-muted shrink-0">
                    Last fired:{' '}
                    <strong className="text-foreground">
                      {rule.last_exec_sec_ago !== undefined && rule.last_exec_sec_ago >= 0
                        ? `${rule.last_exec_sec_ago}s ago`
                        : rule.last_fired || 'Never'}
                    </strong>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
