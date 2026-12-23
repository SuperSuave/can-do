import React from 'react';
import { BatteryCharging, BellRing, Info } from 'lucide-react';
import { ModalDialog } from './ModalDialog';

interface ChargingStatusModalProps {
  open: boolean;
  enabled: boolean;
  notifyComplete: boolean;
  platform: 'android' | 'ios' | 'web';
  onToggleEnabled: (enabled: boolean) => void;
  onToggleNotifyComplete: (value: boolean) => void;
  onClose: () => void;
}

function ToggleRow({
  icon,
  label,
  description,
  checked,
  onChange,
}: {
  icon: React.ReactNode;
  label: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div
      className="flex items-center justify-between gap-3 rounded-2xl border p-3"
      style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
    >
      <div className="min-w-0">
        <p className="text-sm font-semibold flex items-center gap-1.5">
          <span className="shrink-0" style={{ color: 'var(--accent)' }}>
            {icon}
          </span>
          {label}
        </p>
        <p className="mt-0.5 text-xs leading-snug" style={{ color: 'var(--muted)' }}>
          {description}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className="relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors"
        style={{ backgroundColor: checked ? 'var(--success)' : 'var(--border)' }}
      >
        <span
          className="inline-block h-5 w-5 rounded-full bg-white shadow transition-transform"
          style={{ transform: checked ? 'translateX(24px)' : 'translateX(4px)' }}
        />
      </button>
    </div>
  );
}

export function ChargingStatusModal({
  open,
  enabled,
  notifyComplete,
  platform,
  onToggleEnabled,
  onToggleNotifyComplete,
  onClose,
}: ChargingStatusModalProps) {
  const surfaceLabel =
    platform === 'android'
      ? 'Android ongoing notification'
      : platform === 'ios'
        ? 'iPhone Lock Screen and Dynamic Island card'
        : 'Android and iPhone app';

  return (
    <ModalDialog
      open={open}
      title="Charging status"
      subtitle="See charging progress without opening the app"
      onClose={onClose}
    >
      <div className="space-y-3 text-sm">
        <ToggleRow
          icon={<BatteryCharging className="h-4 w-4" />}
          label="Show charging outside the app"
          description={`Uses the ${surfaceLabel} to show charge level, charging power, and time to finish while the car is charging.`}
          checked={enabled}
          onChange={onToggleEnabled}
        />
        <ToggleRow
          icon={<BellRing className="h-4 w-4" />}
          label="Alert me when charging ends"
          description="Sends a phone alert when the car changes from charging to not charging. On Android, this also works in the background over Bluetooth or Remote."
          checked={notifyComplete}
          onChange={onToggleNotifyComplete}
        />

        <div
          className="flex items-start gap-2 rounded-xl border p-2.5 text-[11px]"
          style={{
            backgroundColor: 'var(--surface-secondary)',
            borderColor: 'var(--border)',
            color: 'var(--muted)',
          }}
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span>
            On Android with Bluetooth or Remote connected, updates and the finish alert continue
            while the app is in the background. On iPhone, they wait until the app runs again.
          </span>
        </div>

        {platform === 'web' && (
          <div
            className="flex items-start gap-2 rounded-xl border p-2.5 text-[11px]"
            style={{
              backgroundColor: 'var(--surface-secondary)',
              borderColor: 'var(--border)',
              color: 'var(--muted)',
            }}
          >
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            <span>
              This is a browser preview. Install the Android or iOS companion app to use the
              ongoing notification and Lock Screen card.
            </span>
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
