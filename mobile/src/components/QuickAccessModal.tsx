import React, { useMemo, useState } from 'react';
import {
  Flame,
  LayoutGrid,
  Lock,
  Mic,
  Plus,
  Smartphone,
  Snowflake,
  Zap,
} from 'lucide-react';
import {
  formatRemoteClimateSummary,
  loadRemoteClimateSettings,
} from '@frontend/utils/remoteClimateConfig';
import type { QuickAccessCapabilities, QuickTileId } from '../ble/quickAccess';
import { ModalDialog } from './ModalDialog';

interface QuickAccessModalProps {
  open: boolean;
  vehicleTitle: string;
  unitSystem: 'imperial' | 'metric';
  capabilities: QuickAccessCapabilities;
  onPinWidget: () => Promise<{ requested: boolean; supported: boolean }>;
  onAddQuickTile: (tile: QuickTileId) => Promise<{ requested: boolean; supported: boolean; status?: string }>;
  onClose: () => void;
}

const TILE_ITEMS: Array<{
  id: QuickTileId;
  title: string;
  desc: string;
  icon: 'lock' | 'climate' | 'precon';
}> = [
  {
    id: 'lock',
    title: 'CAN Do Lock',
    desc: 'Toggle door locks (requires phone unlock to unlock car)',
    icon: 'lock',
  },
  {
    id: 'climate',
    title: 'CAN Do Climate',
    desc: 'One-tap Remote Climate start/stop using your saved preset',
    icon: 'climate',
  },
  {
    id: 'precondition',
    title: 'Preconditioning',
    desc: 'Turn high-voltage battery preconditioning on or off over Bluetooth',
    icon: 'precon',
  },
];

export function QuickAccessModal({
  open,
  vehicleTitle,
  unitSystem,
  capabilities,
  onPinWidget,
  onAddQuickTile,
  onClose,
}: QuickAccessModalProps) {
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const climateSummary = useMemo(() => {
    const cfg = loadRemoteClimateSettings();
    return formatRemoteClimateSummary(cfg, unitSystem === 'imperial' ? 'F' : 'C');
  }, [open, unitSystem]);

  const handlePinWidget = async () => {
    setBusyKey('widget');
    setStatusMsg(null);
    try {
      const res = await onPinWidget();
      if (res.requested) {
        setStatusMsg('Confirm the prompt to place the CAN Do widget on your Home Screen.');
      } else if (!res.supported) {
        setStatusMsg('Long-press your Home Screen → Widgets → CAN Do to add it manually.');
      } else {
        setStatusMsg('Could not open widget pin prompt. Add it via Home Screen → Widgets → CAN Do.');
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddTile = async (tile: QuickTileId, label: string) => {
    setBusyKey(tile);
    setStatusMsg(null);
    try {
      const res = await onAddQuickTile(tile);
      if (res.requested) {
        setStatusMsg(
          res.status === 'already_added'
            ? `${label} tile is already in your Quick Settings shade.`
            : `${label} tile request sent to Quick Settings.`
        );
      } else {
        setStatusMsg(`Swipe down twice → Edit (pencil) → drag "${label}" into Quick Settings.`);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const renderIcon = (kind: 'lock' | 'climate' | 'precon') => {
    if (kind === 'lock') return <Lock className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />;
    if (kind === 'climate') return <Snowflake className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />;
    return <Flame className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />;
  };

  return (
    <ModalDialog
      open={open}
      title="Quick Access"
      subtitle={`One-tap offline Bluetooth controls for ${vehicleTitle}`}
      onClose={onClose}
    >
      <div className="space-y-3.5 text-sm">
        {/* Synced Climate Preset Summary */}
        <div
          className="rounded-2xl p-3 border flex items-center justify-between gap-2"
          style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
        >
          <div className="min-w-0">
            <p className="text-xs font-semibold flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5" style={{ color: 'var(--success)' }} />
              One-Tap Climate Preset
            </p>
            <p className="text-xs mt-0.5 leading-snug" style={{ color: 'var(--muted)' }}>
              {climateSummary} (synced automatically)
            </p>
          </div>
        </div>

        {statusMsg && (
          <div
            className="rounded-xl p-2.5 text-xs border"
            style={{
              backgroundColor: 'color-mix(in oklch, var(--accent) 10%, transparent)',
              borderColor: 'color-mix(in oklch, var(--accent) 30%, transparent)',
            }}
          >
            {statusMsg}
          </div>
        )}

        {/* Android Home Screen Widget + Quick Settings Tiles */}
        {capabilities.platform === 'android' && (
          <>
            <div
              className="rounded-2xl p-3.5 border space-y-2.5"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold flex items-center gap-1.5">
                    <LayoutGrid className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                    Home Screen Widget (4×2)
                  </p>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                    Live battery level, lock, unlock, climate, and preconditioning right on your home screen.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void handlePinWidget()}
                className="w-full py-2 px-3 rounded-xl text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Plus className="w-3.5 h-3.5" />
                {busyKey === 'widget' ? 'Opening Prompt…' : 'Add Home Screen Widget'}
              </button>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide px-1" style={{ color: 'var(--muted)' }}>
                Android Quick Settings Tiles
              </p>
              {TILE_ITEMS.map((item) => (
                <div
                  key={item.id}
                  className="rounded-2xl p-3 border flex items-center justify-between gap-2.5"
                  style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="mt-0.5">{renderIcon(item.icon)}</div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold">{item.title}</p>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>
                        {item.desc}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleAddTile(item.id, item.title)}
                    className="px-2.5 py-1.5 rounded-xl text-xs font-semibold border shrink-0 disabled:opacity-50"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    {capabilities.supportsPinTile ? 'Add' : 'How'}
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        {/* iOS Lock Screen Widgets & Siri Shortcuts */}
        {capabilities.platform === 'ios' && (
          <div
            className="rounded-2xl p-3.5 border space-y-2.5"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            <p className="font-semibold flex items-center gap-1.5">
              <Mic className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              Lock Screen Widgets &amp; Siri Shortcuts
            </p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              Add CAN Do Lock Screen or Home Screen widgets from the iOS widget gallery, or trigger commands hands-free:
            </p>
            <ul className="text-xs space-y-1 font-mono pl-1" style={{ color: 'var(--muted)' }}>
              <li>&bull; &ldquo;Hey Siri, lock my car with CAN Do&rdquo;</li>
              <li>&bull; &ldquo;Hey Siri, start climate in CAN Do&rdquo;</li>
              <li>&bull; &ldquo;Hey Siri, start preconditioning in CAN Do&rdquo;</li>
            </ul>
          </div>
        )}

        {/* Web Preview */}
        {capabilities.platform === 'web' && (
          <div
            className="rounded-2xl p-3.5 border space-y-2"
            style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
          >
            <p className="font-semibold flex items-center gap-1.5">
              <Smartphone className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              Native Quick Access Preview
            </p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              Install the CAN Do Android or iOS companion build to pin the 4×2 Home Screen Widget,
              Android Quick Settings tiles (Lock, Climate, Preconditioning), or iOS Lock Screen Widgets &amp; Siri Shortcuts.
            </p>
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
