import React, { useState } from 'react';
import { Button } from '@heroui/react';
import {
  BatteryWarning,
  Moon,
  PauseCircle,
  Radio,
  RefreshCw,
  ShieldAlert,
  Unplug,
} from 'lucide-react';
import { CanTopologyConfig } from '../types/settings';
import { resolveDeviceBaseUrl } from '../utils/hostUtils';
import {
  BlockingBannerKind,
  deriveGlobalBlockingStates,
  GlobalBlockingBannerItem,
  SystemStatusSnapshot,
} from '../utils/systemStatus';

export interface GlobalStatusRibbonProps {
  status: SystemStatusSnapshot | null;
  canTopology?: CanTopologyConfig | null;
  min12vGateVoltage?: number;
  min12vGateEnabled?: boolean;
  onRefreshStatus: () => Promise<void> | void;
  onNavigateToPowerSettings?: () => void;
}

export const GlobalStatusRibbon: React.FC<GlobalStatusRibbonProps> = ({
  status,
  canTopology,
  min12vGateVoltage = 12.2,
  min12vGateEnabled = true,
  onRefreshStatus,
  onNavigateToPowerSettings,
}) => {
  const [busyKind, setBusyKind] = useState<BlockingBannerKind | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const items = deriveGlobalBlockingStates(status, canTopology, min12vGateVoltage, min12vGateEnabled);
  if (items.length === 0) return null;

  const runRecoveryAction = async (item: GlobalBlockingBannerItem) => {
    if (item.kind === 'vbat_gate') {
      onNavigateToPowerSettings?.();
      return;
    }

    setBusyKind(item.kind);
    setErrorMsg(null);
    try {
      const baseUrl = resolveDeviceBaseUrl(localStorage.getItem('cando_device_host'));
      let payload: Record<string, unknown> | null = null;

      if (item.kind === 'listen_only') {
        payload = {
          action: 'toggle_sniffer',
          sniffer_mode: false,
          hardware_listen_only: false,
        };
      } else if (item.kind === 'gvret') {
        payload = { action: 'disconnect_gvret' };
      } else if (item.kind === 'automations_paused') {
        payload = { action: 'toggle_automations', automations_enabled: true };
      }

      if (!payload) return;

      const res = await fetch(`${baseUrl}/api/system/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });

      if (!res.ok) {
        const text = (await res.text().catch(() => '')).trim();
        throw new Error(text || `HTTP ${res.status}`);
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('cando:status-changed'));
      }
      await onRefreshStatus();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Action failed');
    } finally {
      setBusyKind(null);
    }
  };

  const renderIcon = (kind: BlockingBannerKind) => {
    switch (kind) {
      case 'listen_only':
        return <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-warning" />;
      case 'gvret':
        return <Unplug className="w-3.5 h-3.5 shrink-0 text-warning" />;
      case 'automations_paused':
        return <PauseCircle className="w-3.5 h-3.5 shrink-0 text-warning" />;
      case 'vbat_gate':
        return <BatteryWarning className="w-3.5 h-3.5 shrink-0 text-danger" />;
      case 'bus_asleep':
        return <Moon className="w-3.5 h-3.5 shrink-0 text-accent" />;
      default:
        return <Radio className="w-3.5 h-3.5 shrink-0" />;
    }
  };

  const getRowClasses = (severity: GlobalBlockingBannerItem['severity']) => {
    if (severity === 'danger') {
      return 'bg-danger-soft/90 text-danger-soft-foreground border-danger/35';
    }
    if (severity === 'warning') {
      return 'bg-warning-soft/90 text-warning-soft-foreground border-warning/35';
    }
    return 'bg-accent-soft/80 text-accent-soft-foreground border-accent/30';
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="w-full border-y border-separator/70 bg-surface/95"
    >
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-1.5 space-y-1.5">
        {items.map(item => {
          const isBusy = busyKind === item.kind;
          return (
            <div
              key={item.kind}
              className={`flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-3 py-1.5 rounded-xl border text-xs font-medium ${getRowClasses(item.severity)}`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {renderIcon(item.kind)}
                <span className="leading-snug truncate sm:whitespace-normal">
                  {item.message}
                </span>
              </div>

              {item.actionLabel && (
                <Button
                  size="sm"
                  variant="outline"
                  isDisabled={isBusy}
                  onPress={() => runRecoveryAction(item)}
                  className={`h-6 px-2.5 text-[11px] font-bold rounded-lg border shrink-0 transition inline-flex items-center gap-1 ${
                    item.severity === 'danger'
                      ? 'bg-danger/15 hover:bg-danger/25 text-danger border-danger/40'
                      : 'bg-surface/80 hover:bg-surface text-foreground border-border'
                  }`}
                >
                  {isBusy && <RefreshCw className="w-3 h-3 animate-spin" />}
                  <span>{isBusy ? 'Working…' : item.actionLabel}</span>
                </Button>
              )}
            </div>
          );
        })}

        {errorMsg && (
          <div className="text-[11px] text-danger font-medium px-2">
            Unable to apply action: {errorMsg}
          </div>
        )}
      </div>
    </div>
  );
};
