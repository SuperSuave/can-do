import React from 'react';
import { AlertTriangle } from 'lucide-react';
import type { CommandAvailability } from '../utils/busTopology';
import {
  getSunroofModeLabel,
  getSunroofStateLabel,
  getWindowPresetLabel,
  getWindowStateLabel,
  isAnyWindowOpen,
  resolveCombinedWindowState,
  SUNROOF_BLIND_OPTIONS,
  SUNROOF_OPEN_OPTIONS,
  SUNROOF_POSITION_OPTIONS,
  WINDOW_POSITION_OPTIONS,
  WINDOW_PRESET_OPTIONS,
  type SunroofBlindState,
  type SunroofOpenMode,
  type SunroofState,
  type WindowPosition,
  type WindowPreset,
} from '../utils/apertureControls';

export const FrontWindowsIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M5 19V9l4.5-4H19v14H5z" />
    <path d="M5 13h14" />
    <path d="M12 15.5v2" />
    <path d="M10.5 16.5L12 18l1.5-1.5" />
  </svg>
);

export const SunroofIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M3 16h18" />
    <path d="M5 16l2.5-6h9l2.5 6" />
    <path d="M8.5 10l5.5-2.5" />
    <path d="M16.5 6.5l1.5-1.5" />
    <path d="M19 8.5h1.5" />
  </svg>
);

interface UnavailableBannerProps {
  label: string;
  avail: CommandAvailability;
  onNavigateToSettings?: () => void;
  onDismiss: () => void;
}

const UnavailableBanner: React.FC<UnavailableBannerProps> = ({
  label,
  avail,
  onNavigateToSettings,
  onDismiss,
}) => {
  if (avail.available) return null;
  return (
    <div className="p-3 rounded-xl bg-warning-soft/50 border border-warning/40 flex flex-wrap items-center justify-between gap-2 text-xs text-warning-soft-foreground">
      <span className="flex items-center gap-2 font-medium">
        <AlertTriangle className="w-4 h-4 text-warning shrink-0" />
        <span>
          {label} unavailable ({avail.dimmedReason || 'Requires M-CAN'}).
        </span>
      </span>
      {onNavigateToSettings && (
        <button
          type="button"
          onClick={() => {
            onDismiss();
            onNavigateToSettings();
          }}
          className="px-3 py-1 rounded-full bg-warning-soft/70 hover:bg-warning-soft border border-warning/45 text-warning-soft-foreground font-semibold text-[11px] cursor-pointer transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Bus Wiring Settings
        </button>
      )}
    </div>
  );
};

export interface WindowsBottomSheetProps {
  defaultPreset: WindowPreset;
  driverWindow: WindowPosition;
  passengerWindow: WindowPosition;
  rearLeftWindow?: WindowPosition;
  rearRightWindow?: WindowPosition;
  hasRearAutoWindows?: boolean;
  frontAvail: CommandAvailability;
  driverAvail: CommandAvailability;
  passengerAvail: CommandAvailability;
  allWindowsAvail?: CommandAvailability;
  rearLeftAvail?: CommandAvailability;
  rearRightAvail?: CommandAvailability;
  onChangeDefaultPreset: (preset: WindowPreset) => void;
  onSetFrontWindows: (pos: WindowPosition) => void;
  onSetDriverWindow: (pos: WindowPosition) => void;
  onSetPassengerWindow: (pos: WindowPosition) => void;
  onSetAllWindows?: (pos: WindowPosition) => void;
  onSetRearLeftWindow?: (pos: WindowPosition) => void;
  onSetRearRightWindow?: (pos: WindowPosition) => void;
  onNavigateToSettings?: () => void;
  onDismiss: () => void;
}

export const WindowsBottomSheet: React.FC<WindowsBottomSheetProps> = ({
  defaultPreset,
  driverWindow,
  passengerWindow,
  rearLeftWindow = 'closed',
  rearRightWindow = 'closed',
  hasRearAutoWindows = false,
  frontAvail,
  driverAvail,
  passengerAvail,
  allWindowsAvail,
  rearLeftAvail,
  rearRightAvail,
  onChangeDefaultPreset,
  onSetFrontWindows,
  onSetDriverWindow,
  onSetPassengerWindow,
  onSetAllWindows,
  onSetRearLeftWindow,
  onSetRearRightWindow,
  onNavigateToSettings,
  onDismiss,
}) => {
  const combinedFront = resolveCombinedWindowState(driverWindow, passengerWindow);
  const combinedAll = resolveCombinedWindowState(
    driverWindow,
    passengerWindow,
    rearLeftWindow,
    rearRightWindow
  );

  const renderPositionRow = (
    idPrefix: string,
    title: string,
    statusLabel: string,
    activeValue: WindowPosition | 'mixed',
    disabled: boolean,
    onSelect: (pos: WindowPosition) => void
  ) => (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          {title}
        </span>
        <span className="text-xs font-mono tabular-nums text-foreground font-semibold">
          {statusLabel}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {WINDOW_POSITION_OPTIONS.map((opt) => {
          const isActive = activeValue === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              id={`${idPrefix}-${opt.value}`}
              disabled={disabled}
              aria-pressed={isActive}
              onClick={() => onSelect(opt.value)}
              className={`min-h-[44px] px-2 py-2 rounded-2xl text-xs font-semibold transition whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                disabled
                  ? 'opacity-50 pointer-events-none bg-surface-secondary text-muted border border-border'
                  : isActive
                    ? opt.value === 'closed'
                      ? 'dash-tactile-lock-active cursor-pointer'
                      : 'border bg-warning-soft text-warning-soft-foreground border-warning/45 dash-tactile-raised-accent cursor-pointer'
                    : 'dash-tactile-btn text-foreground cursor-pointer'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div id="windows-control-sheet" className="p-5 space-y-4">
      <UnavailableBanner
        label={hasRearAutoWindows ? 'Windows' : 'Front Windows'}
        avail={frontAvail}
        onNavigateToSettings={onNavigateToSettings}
        onDismiss={onDismiss}
      />

      {/* Default Hold-to-Open Preset */}
      <div className="p-4 rounded-2xl dash-tactile-well space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Hold-to-Open Default
          </span>
          <span className="text-xs font-mono tabular-nums text-foreground font-semibold">
            {getWindowPresetLabel(defaultPreset)}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {WINDOW_PRESET_OPTIONS.map((opt) => {
            const isSelected = defaultPreset === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                id={`windows-default-${opt.value}`}
                aria-pressed={isSelected}
                onClick={() => onChangeDefaultPreset(opt.value)}
                className={`min-h-[42px] px-3 py-2 rounded-full text-xs font-semibold transition whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  isSelected
                    ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                    : 'dash-tactile-btn text-foreground/90 hover:text-foreground'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted">
          Saved automatically for press-and-hold on the dashboard button.
        </p>
      </div>

      {/* All 4 Windows (only on trims equipped with rear auto safety windows) */}
      {hasRearAutoWindows && onSetAllWindows && (
        renderPositionRow(
          'windows-all',
          'All 4 Windows',
          getWindowStateLabel(combinedAll),
          combinedAll,
          !(allWindowsAvail?.available ?? false),
          onSetAllWindows
        )
      )}

      {/* Both Front Windows */}
      {renderPositionRow(
        'windows-both',
        'Both Front Windows',
        getWindowStateLabel(combinedFront),
        combinedFront,
        !frontAvail.available,
        onSetFrontWindows
      )}

      <div className="border-t border-separator/60 pt-4 space-y-4">
        {/* Driver Window */}
        {renderPositionRow(
          'windows-driver',
          'Driver Window',
          getWindowStateLabel(driverWindow),
          driverWindow,
          !driverAvail.available,
          onSetDriverWindow
        )}

        {/* Passenger Window */}
        {renderPositionRow(
          'windows-passenger',
          'Passenger Window',
          getWindowStateLabel(passengerWindow),
          passengerWindow,
          !passengerAvail.available,
          onSetPassengerWindow
        )}

        {/* Rear Windows (gated behind rear_auto_windows) */}
        {hasRearAutoWindows && onSetRearLeftWindow && (
          renderPositionRow(
            'windows-rear-left',
            'Rear Left Window',
            getWindowStateLabel(rearLeftWindow),
            rearLeftWindow,
            !(rearLeftAvail?.available ?? false),
            onSetRearLeftWindow
          )
        )}

        {hasRearAutoWindows && onSetRearRightWindow && (
          renderPositionRow(
            'windows-rear-right',
            'Rear Right Window',
            getWindowStateLabel(rearRightWindow),
            rearRightWindow,
            !(rearRightAvail?.available ?? false),
            onSetRearRightWindow
          )
        )}
      </div>
    </div>
  );
};

export interface WindowsBottomSheetFooterProps {
  defaultPreset: WindowPreset;
  driverWindow: WindowPosition;
  passengerWindow: WindowPosition;
  rearLeftWindow?: WindowPosition;
  rearRightWindow?: WindowPosition;
  hasRearAutoWindows?: boolean;
  frontAvail: CommandAvailability;
  allWindowsAvail?: CommandAvailability;
  onSetFrontWindows: (pos: WindowPosition) => void;
  onSetAllWindows?: (pos: WindowPosition) => void;
  onDismiss: () => void;
}

export const WindowsBottomSheetFooter: React.FC<WindowsBottomSheetFooterProps> = ({
  defaultPreset,
  driverWindow,
  passengerWindow,
  rearLeftWindow = 'closed',
  rearRightWindow = 'closed',
  hasRearAutoWindows = false,
  frontAvail,
  allWindowsAvail,
  onSetFrontWindows,
  onSetAllWindows,
  onDismiss,
}) => {
  const useAllWindows = Boolean(hasRearAutoWindows && onSetAllWindows && allWindowsAvail?.available);
  const anyOpen = useAllWindows
    ? isAnyWindowOpen(driverWindow, passengerWindow, rearLeftWindow, rearRightWindow)
    : isAnyWindowOpen(driverWindow, passengerWindow);
  const primaryDisabled = useAllWindows ? !allWindowsAvail?.available : !frontAvail.available;
  const runPrimary = useAllWindows && onSetAllWindows ? onSetAllWindows : onSetFrontWindows;
  return (
    <>
      <button
        type="button"
        onClick={onDismiss}
        className="min-h-[44px] px-5 py-2 rounded-full dash-tactile-btn text-foreground text-xs font-bold transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        Close
      </button>
      {anyOpen ? (
        <button
          type="button"
          id="windows-close-all-btn"
          disabled={primaryDisabled}
          onClick={() => {
            runPrimary('closed');
            onDismiss();
          }}
          className="flex-1 min-h-[44px] px-5 py-2.5 rounded-full dash-tactile-lock-active text-xs font-bold hover:opacity-95 disabled:opacity-50 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {useAllWindows ? 'Close All Windows' : 'Close Both Windows'}
        </button>
      ) : (
        <button
          type="button"
          id="windows-open-default-btn"
          disabled={primaryDisabled}
          onClick={() => {
            runPrimary(defaultPreset);
            onDismiss();
          }}
          className="flex-1 min-h-[44px] px-5 py-2.5 rounded-full border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent text-xs font-bold hover:opacity-95 disabled:opacity-50 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {useAllWindows
            ? `Open All Windows · ${getWindowPresetLabel(defaultPreset)}`
            : `Open Windows · ${getWindowPresetLabel(defaultPreset)}`}
        </button>
      )}
    </>
  );
};

export interface SunroofBottomSheetProps {
  defaultMode: SunroofOpenMode;
  sunroofState: SunroofState;
  sunroofBlindState: SunroofBlindState;
  sunroofAvail: CommandAvailability;
  blindAvail: CommandAvailability;
  onChangeDefaultMode: (mode: SunroofOpenMode) => void;
  onSetSunroof: (pos: 'closed' | SunroofOpenMode) => void;
  onSetSunroofBlind: (pos: 'closed' | 'open') => void;
  onNavigateToSettings?: () => void;
  onDismiss: () => void;
}

export const SunroofBottomSheet: React.FC<SunroofBottomSheetProps> = ({
  defaultMode,
  sunroofState,
  sunroofBlindState,
  sunroofAvail,
  blindAvail,
  onChangeDefaultMode,
  onSetSunroof,
  onSetSunroofBlind,
  onNavigateToSettings,
  onDismiss,
}) => (
  <div id="sunroof-control-sheet" className="p-5 space-y-4">
    <UnavailableBanner
      label="Sunroof"
      avail={sunroofAvail}
      onNavigateToSettings={onNavigateToSettings}
      onDismiss={onDismiss}
    />

    {/* Default Hold-to-Open Mode */}
    <div className="p-4 rounded-2xl dash-tactile-well space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          Hold-to-Open Default
        </span>
        <span className="text-xs font-mono tabular-nums text-foreground font-semibold">
          {getSunroofModeLabel(defaultMode)}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {SUNROOF_OPEN_OPTIONS.map((opt) => {
          const isSelected = defaultMode === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              id={`sunroof-default-${opt.value}`}
              aria-pressed={isSelected}
              onClick={() => onChangeDefaultMode(opt.value)}
              className={`min-h-[42px] px-3 py-2 rounded-full text-xs font-semibold transition whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                isSelected
                  ? 'border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent'
                  : 'dash-tactile-btn text-foreground/90 hover:text-foreground'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-muted">
        Saved automatically for press-and-hold on the dashboard button.
      </p>
    </div>

    {/* Sunroof Glass */}
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          Sunroof Glass
        </span>
        <span className="text-xs font-mono tabular-nums text-foreground font-semibold">
          {getSunroofStateLabel(sunroofState)}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {SUNROOF_POSITION_OPTIONS.map((opt) => {
          const isActive = sunroofState === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              id={`sunroof-glass-${opt.value}`}
              disabled={!sunroofAvail.available}
              aria-pressed={isActive}
              onClick={() => onSetSunroof(opt.value)}
              className={`min-h-[44px] px-3 py-2 rounded-2xl text-xs font-semibold transition whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                !sunroofAvail.available
                  ? 'opacity-50 pointer-events-none bg-surface-secondary text-muted border border-border'
                  : isActive
                    ? opt.value === 'closed'
                      ? 'dash-tactile-lock-active cursor-pointer'
                      : 'border bg-warning-soft text-warning-soft-foreground border-warning/45 dash-tactile-raised-accent cursor-pointer'
                    : 'dash-tactile-btn text-foreground cursor-pointer'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>

    {/* Sunroof Shade */}
    <div className="space-y-1.5 border-t border-separator/60 pt-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          Sunroof Shade
        </span>
        <span className="text-xs font-mono tabular-nums text-foreground font-semibold">
          {sunroofBlindState === 'moving'
            ? 'Moving'
            : sunroofBlindState === 'open'
              ? 'Open'
              : 'Closed'}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {SUNROOF_BLIND_OPTIONS.map((opt) => {
          const isActive = sunroofBlindState === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              id={`sunroof-blind-${opt.value}`}
              disabled={!blindAvail.available}
              aria-pressed={isActive}
              onClick={() => onSetSunroofBlind(opt.value)}
              className={`min-h-[44px] px-3 py-2 rounded-2xl text-xs font-semibold transition whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                !blindAvail.available
                  ? 'opacity-50 pointer-events-none bg-surface-secondary text-muted border border-border'
                  : isActive
                    ? opt.value === 'closed'
                      ? 'dash-tactile-lock-active cursor-pointer'
                      : 'border bg-warning-soft text-warning-soft-foreground border-warning/45 dash-tactile-raised-accent cursor-pointer'
                    : 'dash-tactile-btn text-foreground cursor-pointer'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  </div>
);

export interface SunroofBottomSheetFooterProps {
  defaultMode: SunroofOpenMode;
  sunroofState: SunroofState;
  sunroofAvail: CommandAvailability;
  onSetSunroof: (pos: 'closed' | SunroofOpenMode) => void;
  onDismiss: () => void;
}

export const SunroofBottomSheetFooter: React.FC<SunroofBottomSheetFooterProps> = ({
  defaultMode,
  sunroofState,
  sunroofAvail,
  onSetSunroof,
  onDismiss,
}) => {
  const isOpen = sunroofState !== 'closed';
  return (
    <>
      <button
        type="button"
        onClick={onDismiss}
        className="min-h-[44px] px-5 py-2 rounded-full dash-tactile-btn text-foreground text-xs font-bold transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        Close
      </button>
      {isOpen ? (
        <button
          type="button"
          id="sunroof-close-btn"
          disabled={!sunroofAvail.available}
          onClick={() => {
            onSetSunroof('closed');
            onDismiss();
          }}
          className="flex-1 min-h-[44px] px-5 py-2.5 rounded-full dash-tactile-lock-active text-xs font-bold hover:opacity-95 disabled:opacity-50 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Close Sunroof
        </button>
      ) : (
        <button
          type="button"
          id="sunroof-open-default-btn"
          disabled={!sunroofAvail.available}
          onClick={() => {
            onSetSunroof(defaultMode);
            onDismiss();
          }}
          className="flex-1 min-h-[44px] px-5 py-2.5 rounded-full border bg-accent-soft text-accent-soft-foreground border-accent/45 dash-tactile-raised-accent text-xs font-bold hover:opacity-95 disabled:opacity-50 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {`Open Sunroof · ${getSunroofModeLabel(defaultMode)}`}
        </button>
      )}
    </>
  );
};
