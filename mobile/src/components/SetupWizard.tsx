import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Car,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  UserRound,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { vehicles as catalogVehicles } from 'virtual:can-do-vehicles';
import type { CanDoBleClient } from '../ble/client';
import {
  DRIVER_PROFILE_OPTIONS,
  type DeviceInfo,
  type DriverProfileId,
  type Vehicle,
  type WifiScanAp,
  type WifiStatusMessage,
} from '../ble/protocol';
import { ModalDialog } from './ModalDialog';

export type WizardStep = 'pair' | 'wifi' | 'vehicle' | 'done';

interface SetupWizardProps {
  client: CanDoBleClient;
  deviceInfo: DeviceInfo;
  authenticated: boolean;
  pairingOpen: boolean;
  initialVehicleId: string;
  initialDriverProfile?: DriverProfileId;
  initialStep?: WizardStep;
  /** Dongle is already set up: only pair this phone, then finish. */
  skipSetup?: boolean;
  onPaired: (deviceInfo: DeviceInfo, driverProfile: DriverProfileId) => void;
  onComplete: (result: { vehicleId: string; wifiStatus: WifiStatusMessage | null }) => void;
  onCancel?: () => void;
}

const STEPS: { id: WizardStep; label: string }[] = [
  { id: 'pair', label: 'Pair' },
  { id: 'wifi', label: 'Wi-Fi' },
  { id: 'vehicle', label: 'Vehicle' },
  { id: 'done', label: 'Ready' },
];

export function SetupWizard({
  client,
  deviceInfo,
  authenticated,
  pairingOpen,
  initialVehicleId,
  initialDriverProfile = 'none',
  initialStep,
  skipSetup = false,
  onPaired,
  onComplete,
  onCancel,
}: SetupWizardProps) {
  const [pairedAtStart] = useState(authenticated);
  const [step, setStep] = useState<WizardStep>(
    initialStep ?? (authenticated ? (skipSetup ? 'done' : 'wifi') : 'pair')
  );
  const [phoneName, setPhoneName] = useState('My Phone');
  const [phoneNameTouched, setPhoneNameTouched] = useState(false);
  const [driverProfile, setDriverProfile] = useState<DriverProfileId>(initialDriverProfile);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [isPairingOpen, setIsPairingOpen] = useState(pairingOpen || deviceInfo.pairing);
  const [pairedPhoneId, setPairedPhoneId] = useState<string | null>(client.currentPhoneId);

  // Wi-Fi step state
  const [wifiScanning, setWifiScanning] = useState(false);
  const [wifiAps, setWifiAps] = useState<WifiScanAp[]>([]);
  const [wifiError, setWifiError] = useState<string | null>(null);
  const [selectedAp, setSelectedAp] = useState<WifiScanAp | null>(null);
  const [wifiPassword, setWifiPassword] = useState('');
  const [showWifiPassword, setShowWifiPassword] = useState(false);
  const [wifiConnecting, setWifiConnecting] = useState(false);
  const [wifiStatus, setWifiStatus] = useState<WifiStatusMessage | null>(null);
  const [bleOnlyChosen, setBleOnlyChosen] = useState(false);

  // Vehicle step state (sourced strictly from catalog/can_do_catalog.json via virtual:can-do-vehicles)
  const [selectedVehicleId, setSelectedVehicleId] = useState(initialVehicleId || 'ev6_gtline');
  const [makeFilter, setMakeFilter] = useState<string>('All');
  const [lanSyncing, setLanSyncing] = useState(false);
  const [lanSynced, setLanSynced] = useState(false);

  const makes = useMemo(() => {
    const unique = new Set<string>();
    for (const v of catalogVehicles) {
      if (v.make) unique.add(v.make);
    }
    return ['All', ...unique];
  }, []);

  const filteredVehicles = useMemo(() => {
    if (makeFilter === 'All') return catalogVehicles;
    return catalogVehicles.filter((v) => v.make === makeFilter);
  }, [makeFilter]);

  const selectedVehicle: Vehicle | undefined = useMemo(
    () => catalogVehicles.find((v) => v.id === selectedVehicleId) ?? catalogVehicles[0],
    [selectedVehicleId]
  );

  // Auto-scan Wi-Fi when entering the Wi-Fi step
  useEffect(() => {
    if (step === 'wifi' && wifiAps.length === 0 && !wifiScanning) {
      void runWifiScan();
    }
  }, [step]);

  async function handleCheckPairingAgain() {
    setPairError(null);
    try {
      const info = await client.readDeviceInfo();
      setIsPairingOpen(info.pairing);
      if (!info.pairing) {
        setPairError('Pairing is still closed on the CAN Do device.');
      }
    } catch (err) {
      setPairError(err instanceof Error ? err.message : 'Could not refresh device details');
    }
  }

  async function handlePairSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPhoneNameTouched(true);
    const trimmed = phoneName.trim();
    if (!trimmed) return;

    setPairingBusy(true);
    setPairError(null);
    try {
      const cred = await client.pair(trimmed);
      setPairedPhoneId(cred.phoneId);
      if (driverProfile !== 'none') {
        try {
          await client.setPaakConfig({ driverProfile });
        } catch {
          // Non-fatal: user can also retry from Phone Settings
        }
      }
      const refreshed = client.currentDeviceInfo ?? deviceInfo;
      onPaired(refreshed, driverProfile);
      setStep(skipSetup ? 'done' : 'wifi');
    } catch (err) {
      setPairError(err instanceof Error ? err.message : 'Pairing failed');
    } finally {
      setPairingBusy(false);
    }
  }

  async function runWifiScan() {
    setWifiScanning(true);
    setWifiError(null);
    try {
      const aps = await client.scanWifi();
      setWifiAps(aps);
    } catch (err) {
      setWifiError(err instanceof Error ? err.message : 'Wi-Fi scan failed');
    } finally {
      setWifiScanning(false);
    }
  }

  async function handleWifiConnect(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedAp) return;
    if (selectedAp.auth > 0 && wifiPassword.length < 8) return;

    setWifiConnecting(true);
    setWifiError(null);
    try {
      const result = await client.connectWifi(selectedAp.ssid, wifiPassword, 80, (progress) => {
        setWifiStatus(progress);
      });
      setWifiStatus(result);
      if (result.state === 'connected') {
        setSelectedAp(null);
        setWifiPassword('');
        setBleOnlyChosen(false);
        setStep('vehicle');
      } else {
        setWifiError(result.error || 'Could not connect to Wi-Fi network');
      }
    } catch (err) {
      setWifiError(err instanceof Error ? err.message : 'Wi-Fi connection failed');
    } finally {
      setWifiConnecting(false);
    }
  }

  async function handleVehicleContinue() {
    const ip = wifiStatus?.ip || client.currentDeviceInfo?.ip || '';
    if (ip) {
      setLanSyncing(true);
      const ok = await client.syncVehiclePreferenceOverLan(ip, selectedVehicleId);
      setLanSynced(ok);
      setLanSyncing(false);
    }
    setStep('done');
  }

  const steps = skipSetup
    ? pairedAtStart
      ? STEPS.filter((s) => s.id === 'done')
      : STEPS.filter((s) => s.id === 'pair' || s.id === 'done')
    : STEPS;
  const currentIdx = steps.findIndex((s) => s.id === step);

  return (
    <div className="min-h-dvh flex flex-col px-4 safe-top safe-bottom max-w-lg mx-auto">
      {/* Top progress header */}
      <div className="flex items-center justify-between py-2 mb-3">
        <div>
          <p className="text-xs font-medium" style={{ color: 'var(--accent)' }}>
            {skipSetup ? 'Phone setup' : 'First-time setup'} · {deviceInfo.id}
          </p>
          <h1 className="text-xl font-bold tracking-tight">
            {skipSetup ? 'Connect This Phone' : 'Configure CAN Do'}
          </h1>
        </div>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="text-xs font-medium px-3 py-1.5 rounded-lg"
            style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
          >
            Close
          </button>
        )}
      </div>

      {/* Stepper */}
      <ol
        className={`grid gap-2 mb-6 ${
          steps.length === 4 ? 'grid-cols-4' : steps.length === 2 ? 'grid-cols-2' : 'grid-cols-1'
        }`}
        aria-label="Setup steps"
      >
        {steps.map((s, i) => {
          const done = i < currentIdx;
          const active = i === currentIdx;
          return (
            <li key={s.id} className="flex flex-col gap-1">
              <div
                className="h-1.5 rounded-full transition-colors"
                style={{
                  backgroundColor: done || active ? 'var(--accent)' : 'var(--border)',
                  opacity: done ? 0.6 : 1,
                }}
              />
              <span
                className="text-[11px] font-medium"
                style={{ color: active ? 'var(--foreground)' : 'var(--muted)' }}
              >
                {s.label}
              </span>
            </li>
          );
        })}
      </ol>

      {/* STEP 1: PAIR */}
      {step === 'pair' && (
        <div
          className="rounded-2xl p-5 border flex-1 flex flex-col justify-between gap-6"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div>
            <div
              className="w-12 h-12 rounded-xl flex items-center justify-center mb-4"
              style={{
                backgroundColor: 'color-mix(in oklch, var(--accent) 16%, transparent)',
                color: 'var(--accent)',
              }}
            >
              <KeyRound className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-semibold">
              {deviceInfo.unprov ? 'New CAN Do found' : 'Pair this phone'}
            </h2>
            <p className="text-sm mt-1" style={{ color: 'var(--muted)' }}>
              Pairing saves a secure key in your phone&apos;s protected storage, so future connections unlock automatically.
            </p>

            {!isPairingOpen ? (
              <div
                className="mt-4 rounded-xl p-4 border text-sm"
                style={{
                  backgroundColor: 'color-mix(in oklch, var(--warning) 12%, transparent)',
                  borderColor: 'color-mix(in oklch, var(--warning) 35%, transparent)',
                }}
              >
                <p className="font-semibold">Pairing is closed</p>
                <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>
                  Open pairing in the CAN Do web dashboard (Settings → Bluetooth) for 2 minutes, then tap Check again.
                </p>
                <button
                  type="button"
                  onClick={handleCheckPairingAgain}
                  className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg"
                  style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Check again
                </button>
              </div>
            ) : (
              <form id="pair-form" onSubmit={handlePairSubmit} className="mt-5 space-y-3" noValidate>
                <div>
                  <label htmlFor="phone-name" className="block text-sm font-medium mb-1">
                    Phone name
                  </label>
                  <span id="phone-name-hint" className="block text-xs mb-1.5" style={{ color: 'var(--muted)' }}>
                    Shown in CAN Do settings (1–32 characters).
                  </span>
                  <input
                    id="phone-name"
                    type="text"
                    required
                    minLength={1}
                    maxLength={32}
                    value={phoneName}
                    onChange={(e) => setPhoneName(e.target.value)}
                    onBlur={() => setPhoneNameTouched(true)}
                    aria-invalid={phoneNameTouched && phoneName.trim().length === 0 ? 'true' : 'false'}
                    aria-describedby={
                      phoneNameTouched && phoneName.trim().length === 0
                        ? 'phone-name-hint phone-name-error'
                        : 'phone-name-hint'
                    }
                    className={`field-input ${
                      phoneNameTouched && phoneName.trim().length === 0 ? 'user-invalid-fallback' : ''
                    }`}
                    placeholder="e.g. Alex's iPhone"
                  />
                  <div id="phone-name-error" className="field-error-msg">
                    Enter a short name for this phone.
                  </div>
                </div>

                <fieldset className="pt-1 space-y-2">
                  <legend className="text-sm font-medium flex items-center gap-1.5">
                    <UserRound className="w-4 h-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                    Driving profile for this phone
                  </legend>
                  <p className="text-xs leading-snug" style={{ color: 'var(--muted)' }}>
                    CAN Do picks the phone closest to the module at unlock or startup and switches the car to that driver profile.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {DRIVER_PROFILE_OPTIONS.map((opt) => {
                      const selected = driverProfile === opt.value;
                      const inputId = `wizard-driver-profile-${opt.value}`;
                      return (
                        <label
                          key={opt.value}
                          htmlFor={inputId}
                          className="relative flex items-center gap-2.5 px-3 py-2.5 min-h-12 rounded-xl border cursor-pointer transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2"
                          style={{
                            backgroundColor: selected
                              ? 'color-mix(in oklch, var(--accent) 14%, transparent)'
                              : 'var(--surface-secondary)',
                            borderColor: selected ? 'var(--accent)' : 'var(--border)',
                            outlineColor: 'var(--accent)',
                          }}
                        >
                          <input
                            id={inputId}
                            type="radio"
                            name="wizard_driver_profile"
                            value={opt.value}
                            checked={selected}
                            onChange={() => setDriverProfile(opt.value)}
                            className="sr-only"
                          />
                          <span
                            aria-hidden="true"
                            className="w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center"
                            style={{
                              borderColor: selected ? 'var(--accent)' : 'var(--muted)',
                            }}
                          >
                            {selected && (
                              <span
                                className="w-2 h-2 rounded-full"
                                style={{ backgroundColor: 'var(--accent)' }}
                              />
                            )}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-xs font-semibold leading-tight">
                              {opt.shortLabel}
                            </span>
                            <span
                              className="block text-[10px] leading-snug mt-0.5"
                              style={{ color: 'var(--muted)' }}
                            >
                              {opt.description}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              </form>
            )}

            {pairError && (
              <div
                role="alert"
                className="mt-4 rounded-xl px-3.5 py-2.5 text-xs border"
                style={{
                  backgroundColor: 'color-mix(in oklch, var(--danger) 12%, transparent)',
                  borderColor: 'color-mix(in oklch, var(--danger) 35%, transparent)',
                  color: 'var(--danger)',
                }}
              >
                {pairError}
              </div>
            )}
          </div>

          <button
            type="submit"
            form="pair-form"
            disabled={!isPairingOpen || pairingBusy || phoneName.trim().length === 0}
            className="w-full py-3.5 rounded-xl font-semibold text-white inline-flex items-center justify-center gap-2 disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <ShieldCheck className="w-4 h-4" />
            {pairingBusy ? 'Saving key...' : 'Pair and save key'}
          </button>
        </div>
      )}

      {/* STEP 2: WI-FI (OPTIONAL) */}
      {step === 'wifi' && (
        <div
          className="rounded-2xl p-5 border flex-1 flex flex-col gap-4"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <Wifi className="w-5 h-5" style={{ color: 'var(--accent)' }} />
                Connect Home Wi-Fi
              </h2>
              <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>
                Optional. Turns on Wi-Fi updates, Home Assistant over MQTT, and the web dashboard on your home network.
              </p>
            </div>
            <button
              type="button"
              onClick={runWifiScan}
              disabled={wifiScanning}
              className="shrink-0 p-2 rounded-lg"
              style={{ backgroundColor: 'var(--surface-secondary)' }}
              aria-label="Rescan Wi-Fi networks"
            >
              <RefreshCw className={`w-4 h-4 ${wifiScanning ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {wifiError && (
            <div
              role="alert"
              className="rounded-xl px-3.5 py-2.5 text-xs border"
              style={{
                backgroundColor: 'color-mix(in oklch, var(--danger) 12%, transparent)',
                borderColor: 'color-mix(in oklch, var(--danger) 35%, transparent)',
                color: 'var(--danger)',
              }}
            >
              {wifiError}
            </div>
          )}

          <div className="flex-1 space-y-2 max-h-80 overflow-y-auto pr-0.5">
            {wifiScanning && wifiAps.length === 0 ? (
              <div className="py-10 text-center text-sm" style={{ color: 'var(--muted)' }}>
                Scanning nearby 2.4 GHz Wi-Fi networks...
              </div>
            ) : wifiAps.length === 0 ? (
              <div className="py-10 text-center text-sm" style={{ color: 'var(--muted)' }}>
                No networks found yet. Tap refresh, or continue in Bluetooth-only mode.
              </div>
            ) : (
              wifiAps.map((ap) => (
                <button
                  key={ap.ssid}
                  type="button"
                  onClick={() => {
                    setSelectedAp(ap);
                    setWifiPassword('');
                    setWifiError(null);
                  }}
                  className="w-full text-left px-3.5 py-3 rounded-xl border flex items-center justify-between gap-2 transition-colors"
                  style={{
                    backgroundColor: 'var(--surface-secondary)',
                    borderColor: 'var(--border)',
                  }}
                >
                  <div className="min-w-0 flex items-center gap-2.5">
                    {ap.auth > 0 ? (
                      <Lock className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--muted)' }} />
                    ) : (
                      <Wifi className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--muted)' }} />
                    )}
                    <span className="text-sm font-medium truncate">{ap.ssid}</span>
                    {ap.known && (
                      <span
                        className="text-[10px] font-medium px-1.5 py-0.5 rounded-full"
                        style={{
                          backgroundColor: 'color-mix(in oklch, var(--success) 16%, transparent)',
                          color: 'var(--success)',
                        }}
                      >
                        Saved
                      </span>
                    )}
                  </div>
                  <span className="text-xs shrink-0" style={{ color: 'var(--muted)' }}>
                    {ap.rssi} dBm
                  </span>
                </button>
              ))
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setBleOnlyChosen(true);
              setStep('vehicle');
            }}
            className="w-full py-3 rounded-xl text-sm font-medium inline-flex items-center justify-center gap-2 border"
            style={{
              backgroundColor: 'var(--surface-secondary)',
              borderColor: 'var(--border)',
            }}
          >
            <WifiOff className="w-4 h-4" />
            Skip — use Bluetooth only
          </button>
        </div>
      )}

      {/* Wi-Fi Password Native <dialog> */}
      <ModalDialog
        open={Boolean(selectedAp)}
        title={selectedAp?.ssid ?? 'Wi-Fi Password'}
        subtitle={
          selectedAp && selectedAp.auth > 0
            ? 'Sent securely over Bluetooth to your CAN Do device'
            : 'Open network — tap Connect to join'
        }
        onClose={() => {
          if (!wifiConnecting) setSelectedAp(null);
        }}
      >
        <form onSubmit={handleWifiConnect} className="space-y-4">
          {selectedAp && selectedAp.auth > 0 && (
            <div>
              <label htmlFor="wifi-pass" className="block text-sm font-medium mb-1">
                Wi-Fi Password
              </label>
              <span id="wifi-pass-hint" className="block text-xs mb-1.5" style={{ color: 'var(--muted)' }}>
                Wi-Fi passwords need at least 8 characters.
              </span>
              <div className="relative">
                <input
                  id="wifi-pass"
                  type={showWifiPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  maxLength={64}
                  autoComplete="current-password"
                  autoFocus
                  value={wifiPassword}
                  onChange={(e) => setWifiPassword(e.target.value)}
                  aria-describedby="wifi-pass-hint"
                  className="field-input pr-10"
                  placeholder="Enter network password"
                />
                <button
                  type="button"
                  onClick={() => setShowWifiPassword((v) => !v)}
                  aria-label={showWifiPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5"
                  style={{ color: 'var(--muted)' }}
                >
                  {showWifiPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="field-error-msg" data-for-input="true">
                Password must be 8–64 characters.
              </div>
            </div>
          )}

          {wifiConnecting && (
            <p className="text-xs font-medium" style={{ color: 'var(--accent)' }}>
              Connecting CAN Do to {selectedAp?.ssid}… ({wifiStatus?.state ?? 'connecting'})
            </p>
          )}

          {wifiError && (
            <p role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>
              {wifiError}
            </p>
          )}

          <div className="flex gap-2 justify-end pt-1">
            <button
              type="button"
              disabled={wifiConnecting}
              onClick={() => setSelectedAp(null)}
              className="px-4 py-2.5 rounded-xl text-sm font-medium"
              style={{ backgroundColor: 'var(--surface-secondary)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={wifiConnecting || (Boolean(selectedAp && selectedAp.auth > 0) && wifiPassword.length < 8)}
              className="px-4 py-2.5 rounded-xl text-sm font-semibold text-white disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {wifiConnecting ? 'Connecting…' : 'Connect'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* STEP 3: VEHICLE & TRIM */}
      {step === 'vehicle' && (
        <div
          className="rounded-2xl p-5 border flex-1 flex flex-col gap-4"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div>
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <Car className="w-5 h-5" style={{ color: 'var(--accent)' }} />
              Pick Your Vehicle & Trim
            </h2>
            <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>
              Sets up dashboard comfort controls (seats, heated wheel, battery preconditioning) for your car.
            </p>
          </div>

          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {makes.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMakeFilter(m)}
                className="shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-colors"
                style={{
                  backgroundColor: makeFilter === m ? 'var(--accent)' : 'var(--surface-secondary)',
                  color: makeFilter === m ? '#fff' : 'var(--foreground)',
                }}
              >
                {m}
              </button>
            ))}
          </div>

          <div className="flex-1 space-y-2 max-h-80 overflow-y-auto pr-0.5">
            {filteredVehicles.map((v) => {
              const active = v.id === selectedVehicleId;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setSelectedVehicleId(v.id)}
                  className="w-full text-left p-3.5 rounded-xl border transition-colors"
                  style={{
                    backgroundColor: active
                      ? 'color-mix(in oklch, var(--accent) 12%, var(--surface))'
                      : 'var(--surface-secondary)',
                    borderColor: active ? 'var(--accent)' : 'var(--border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="text-sm font-semibold">
                        {v.make === 'Universal' ? v.name : `${v.make} ${v.model} · ${v.trim}`}
                      </span>
                      <span
                        className="ml-2 text-[10px] uppercase font-semibold px-1.5 py-0.5 rounded"
                        style={{ backgroundColor: 'var(--surface)', color: 'var(--muted)' }}
                      >
                        {v.region}
                      </span>
                    </div>
                    {active && <Check className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />}
                  </div>
                  {v.features.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {v.features.slice(0, 5).map((f) => (
                        <span
                          key={f}
                          className="text-[10px] px-1.5 py-0.5 rounded"
                          style={{ backgroundColor: 'var(--surface)', color: 'var(--muted)' }}
                        >
                          {f.replace(/_/g, ' ')}
                        </span>
                      ))}
                      {v.features.length > 5 && (
                        <span className="text-[10px]" style={{ color: 'var(--muted)' }}>
                          +{v.features.length - 5}
                        </span>
                      )}
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={lanSyncing}
            onClick={handleVehicleContinue}
            className="w-full py-3.5 rounded-xl font-semibold text-white inline-flex items-center justify-center gap-2 disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            {lanSyncing ? 'Saving Preferences…' : 'Continue'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* STEP 4: ALL SET */}
      {step === 'done' && (
        <div
          className="rounded-2xl p-6 border flex-1 flex flex-col justify-between gap-6 text-center"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div className="pt-4">
            <div
              className="w-16 h-16 mx-auto rounded-full flex items-center justify-center mb-4"
              style={{
                backgroundColor: 'color-mix(in oklch, var(--success) 18%, transparent)',
                color: 'var(--success)',
              }}
            >
              <CheckCircle2 className="w-9 h-9" />
            </div>
            <h2 className="text-xl font-bold">CAN Do Is Ready</h2>
            <p className="text-sm mt-1" style={{ color: 'var(--muted)' }}>
              Your phone is paired and can control the car without internet over Bluetooth.
            </p>

            <dl
              className="mt-6 rounded-xl p-4 text-left text-xs space-y-2.5 border"
              style={{ backgroundColor: 'var(--surface-secondary)', borderColor: 'var(--border)' }}
            >
              <div className="flex justify-between gap-2">
                <dt style={{ color: 'var(--muted)' }}>Paired key ID</dt>
                <dd className="font-mono font-semibold">{pairedPhoneId ?? 'Authenticated'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt style={{ color: 'var(--muted)' }}>Connection</dt>
                <dd className="font-semibold">
                  {wifiStatus?.state === 'connected'
                    ? `${wifiStatus.ssid} (${wifiStatus.ip})`
                    : bleOnlyChosen
                      ? 'Bluetooth only (offline)'
                      : deviceInfo.wifi
                        ? `Wi-Fi (${deviceInfo.ip || deviceInfo.mdns})`
                        : 'Bluetooth only (offline)'}
                </dd>
              </div>
              {!skipSetup && (
                <div className="flex justify-between gap-2">
                  <dt style={{ color: 'var(--muted)' }}>Vehicle Trim</dt>
                  <dd className="font-semibold">
                    {selectedVehicle
                      ? selectedVehicle.make === 'Universal'
                        ? selectedVehicle.name
                        : `${selectedVehicle.make} ${selectedVehicle.model} ${selectedVehicle.trim}`
                      : selectedVehicleId}
                  </dd>
                </div>
              )}
              {lanSynced && (
                <div className="flex justify-between gap-2">
                  <dt style={{ color: 'var(--muted)' }}>Device web sync</dt>
                  <dd style={{ color: 'var(--success)' }}>Synced on your network</dd>
                </div>
              )}
            </dl>
            {skipSetup && (
              <p className="mt-3 text-xs leading-snug" style={{ color: 'var(--muted)' }}>
                Wi-Fi and vehicle setup were skipped. You can change them later in Companion Settings.
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={() => onComplete({ vehicleId: selectedVehicleId, wifiStatus })}
            className="w-full py-3.5 rounded-xl font-semibold text-white"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            Open remote control
          </button>
        </div>
      )}
    </div>
  );
}
