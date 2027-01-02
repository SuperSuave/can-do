import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeQuickDockVisibility,
  decodeIgnitionEntityState,
  decodeLiftgateStatus,
  decodeSunroofBlindState,
  decodeSunroofState,
  decodeWindowPositionState,
  DEFAULT_SUNROOF_OPEN_MODE,
  DEFAULT_WINDOW_PRESET,
  formatSunroofButtonSublabel,
  formatWindowButtonSublabel,
  isAnyWindowOpen,
  loadSunroofDefaultMode,
  loadWindowDefaultPreset,
  resolveChargePortAction,
  resolveCombinedWindowState,
  resolveSunroofBlindCommandLabel,
  resolveSunroofCommandLabel,
  resolveWindowCommandLabel,
  sanitizeSunroofOpenMode,
  sanitizeWindowPreset,
  saveSunroofDefaultMode,
  saveWindowDefaultPreset,
  supportsRemoteLiftgateClose,
  SUNROOF_DEFAULT_STORAGE_KEY,
  WINDOW_DEFAULT_STORAGE_KEY,
} from './apertureControls';

describe('apertureControls', () => {
  it('decodes ignition state safely with negative-first precedence', () => {
    assert.equal(decodeIgnitionEntityState('power_state', 'Ignition ON / Ready'), true);
    assert.equal(decodeIgnitionEntityState('power_state', 'Ignition OFF / Asleep'), false);
    assert.equal(decodeIgnitionEntityState('power_state', 'Unknown'), null);

    assert.equal(decodeIgnitionEntityState('ev_system_ready', 'EV Ready (Drive Mode)'), true);
    assert.equal(decodeIgnitionEntityState('ev_system_ready', 'EV Not Ready (Standby/Off)'), false);

    assert.equal(decodeIgnitionEntityState('car_ready_state', 'Vehicle Ready'), true);
    assert.equal(decodeIgnitionEntityState('car_ready_state', 'Vehicle Awake Not Ready'), false);
  });

  it('computes dynamic quick dock visibility across car power, gear, and sunroof equipment', () => {
    // Parked + OFF (no sunroof)
    assert.deepEqual(computeQuickDockVisibility({ ignitionOn: false, gear: 'P', hasSunroof: false }), {
      showRemoteClimate: true,
      showChargePort: true,
      showWindows: true,
      showSunroof: false,
      isCarOn: false,
      isParked: true,
      visibleCount: 5,
    });

    // Parked + OFF (with sunroof) -> sunroof still hidden while car is off
    assert.equal(
      computeQuickDockVisibility({ ignitionOn: false, gear: 'P', hasSunroof: true }).showSunroof,
      false
    );

    // Parked + OFF without I-CAN wiring -> Remote Climate hidden, 4 buttons
    assert.deepEqual(
      computeQuickDockVisibility({ ignitionOn: false, gear: 'P', hasSunroof: false, hasICanWiring: false }),
      {
        showRemoteClimate: false,
        showChargePort: true,
        showWindows: true,
        showSunroof: false,
        isCarOn: false,
        isParked: true,
        visibleCount: 4,
      }
    );

    // Parked + OFF with I-CAN wired or unknown -> Remote Climate stays visible
    assert.equal(
      computeQuickDockVisibility({ ignitionOn: false, gear: 'P', hasSunroof: false, hasICanWiring: true })
        .showRemoteClimate,
      true
    );
    assert.equal(
      computeQuickDockVisibility({ ignitionOn: false, gear: 'P', hasSunroof: false, hasICanWiring: undefined })
        .showRemoteClimate,
      true
    );

    // Parked + ON (with sunroof) -> climate hidden, port visible, sunroof visible
    assert.deepEqual(computeQuickDockVisibility({ ignitionOn: true, gear: 'P', hasSunroof: true }), {
      showRemoteClimate: false,
      showChargePort: true,
      showWindows: true,
      showSunroof: true,
      isCarOn: true,
      isParked: true,
      visibleCount: 5,
    });

    // Parked + ON (no sunroof) -> 4 buttons
    assert.deepEqual(computeQuickDockVisibility({ ignitionOn: true, gear: 'P', hasSunroof: false }), {
      showRemoteClimate: false,
      showChargePort: true,
      showWindows: true,
      showSunroof: false,
      isCarOn: true,
      isParked: true,
      visibleCount: 4,
    });

    // Driving (D) even if ignitionOn flag is stale false -> car treated as ON, port hidden
    assert.deepEqual(computeQuickDockVisibility({ ignitionOn: false, gear: 'D', hasSunroof: true }), {
      showRemoteClimate: false,
      showChargePort: false,
      showWindows: true,
      showSunroof: true,
      isCarOn: true,
      isParked: false,
      visibleCount: 4,
    });

    // Reverse without sunroof -> Lock, Liftgate, Windows (3 buttons)
    assert.deepEqual(computeQuickDockVisibility({ ignitionOn: true, gear: 'R', hasSunroof: false }), {
      showRemoteClimate: false,
      showChargePort: false,
      showWindows: true,
      showSunroof: false,
      isCarOn: true,
      isParked: false,
      visibleCount: 3,
    });
  });

  it('shows door control unless a connected cable and remote charging are available', () => {
    assert.equal(
      resolveChargePortAction({ pluggedIn: false, charging: false, remoteChargeAvailable: true }),
      'door'
    );
    assert.equal(
      resolveChargePortAction({ pluggedIn: true, charging: false, remoteChargeAvailable: false }),
      'door'
    );
    assert.equal(
      resolveChargePortAction({ pluggedIn: true, charging: false, remoteChargeAvailable: true }),
      'start'
    );
    assert.equal(
      resolveChargePortAction({ pluggedIn: true, charging: true, remoteChargeAvailable: true }),
      'stop'
    );
    // Car-reported charging still offers Stop when a car lacks the plug-state entity.
    assert.equal(
      resolveChargePortAction({ pluggedIn: false, charging: true, remoteChargeAvailable: true }),
      'stop'
    );
  });

  it('decodes window and sunroof catalog states and maps command labels accurately', () => {
    assert.equal(decodeWindowPositionState('Closed'), 'closed');
    assert.equal(decodeWindowPositionState('Slightly Open'), 'vent');
    assert.equal(decodeWindowPositionState('Half Open'), 'half');
    assert.equal(decodeWindowPositionState('Full Open'), 'full');
    assert.equal(decodeWindowPositionState(''), null);

    assert.equal(resolveCombinedWindowState('closed', 'closed'), 'closed');
    assert.equal(resolveCombinedWindowState('vent', 'vent'), 'vent');
    assert.equal(resolveCombinedWindowState('vent', 'closed'), 'mixed');
    assert.equal(resolveCombinedWindowState('closed', 'closed', 'closed', 'closed'), 'closed');
    assert.equal(resolveCombinedWindowState('half', 'half', 'half', 'half'), 'half');
    assert.equal(resolveCombinedWindowState('closed', 'closed', 'vent', 'closed'), 'mixed');
    assert.equal(isAnyWindowOpen('closed', 'closed'), false);
    assert.equal(isAnyWindowOpen('closed', 'half'), true);
    assert.equal(isAnyWindowOpen('closed', 'closed', 'closed', 'closed'), false);
    assert.equal(isAnyWindowOpen('closed', 'closed', 'closed', 'vent'), true);

    assert.equal(resolveWindowCommandLabel('closed'), 'Closed');
    assert.equal(resolveWindowCommandLabel('vent'), 'Slightly Open');
    assert.equal(resolveWindowCommandLabel('half'), 'Half Open');
    assert.equal(resolveWindowCommandLabel('full'), 'Full Open');

    assert.equal(decodeSunroofState('Closed'), 'closed');
    assert.equal(decodeSunroofState('Tilt Open'), 'tilt');
    assert.equal(decodeSunroofState('Open (Slide)'), 'slide');
    assert.equal(decodeSunroofState('Moving'), 'moving');

    assert.equal(decodeSunroofBlindState('Closed'), 'closed');
    assert.equal(decodeSunroofBlindState('Open'), 'open');
    assert.equal(decodeSunroofBlindState('Moving'), 'moving');

    assert.equal(resolveSunroofCommandLabel('closed'), 'Closed');
    assert.equal(resolveSunroofCommandLabel('tilt'), 'Tilt Open');
    assert.equal(resolveSunroofCommandLabel('slide'), 'Open (Slide)');
    assert.equal(resolveSunroofBlindCommandLabel('closed'), 'Closed');
    assert.equal(resolveSunroofBlindCommandLabel('open'), 'Open');
  });

  it('persists and sanitizes window and sunroof defaults safely', () => {
    const map = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };

    assert.equal(loadWindowDefaultPreset(mockStorage), DEFAULT_WINDOW_PRESET);
    assert.equal(loadSunroofDefaultMode(mockStorage), DEFAULT_SUNROOF_OPEN_MODE);

    saveWindowDefaultPreset('half', mockStorage);
    saveSunroofDefaultMode('slide', mockStorage);
    assert.equal(loadWindowDefaultPreset(mockStorage), 'half');
    assert.equal(loadSunroofDefaultMode(mockStorage), 'slide');

    map.set(WINDOW_DEFAULT_STORAGE_KEY, 'invalid');
    map.set(SUNROOF_DEFAULT_STORAGE_KEY, '{bad-json');
    assert.equal(loadWindowDefaultPreset(mockStorage), DEFAULT_WINDOW_PRESET);
    assert.equal(loadSunroofDefaultMode(mockStorage), DEFAULT_SUNROOF_OPEN_MODE);

    assert.equal(sanitizeWindowPreset('full'), 'full');
    assert.equal(sanitizeWindowPreset('bogus'), 'vent');
    assert.equal(sanitizeSunroofOpenMode('slide'), 'slide');
    assert.equal(sanitizeSunroofOpenMode(123), 'tilt');
  });

  it('formats concise quick-button sublabels for idle, open, and holding states', () => {
    assert.equal(formatWindowButtonSublabel('closed', 'vent', false, false), 'Vent');
    assert.equal(formatWindowButtonSublabel('closed', 'full', false, false), 'Full');
    assert.equal(formatWindowButtonSublabel('half', 'vent', false, true), 'Half');
    assert.equal(formatWindowButtonSublabel('mixed', 'vent', false, true), 'Mixed');
    assert.equal(formatWindowButtonSublabel('closed', 'half', true, false), 'Opening…');
    assert.equal(formatWindowButtonSublabel('half', 'vent', true, true), 'Closing…');

    assert.equal(formatSunroofButtonSublabel('closed', 'tilt', false), 'Tilt');
    assert.equal(formatSunroofButtonSublabel('slide', 'tilt', false), 'Open');
    assert.equal(formatSunroofButtonSublabel('moving', 'tilt', false), 'Moving');
    assert.equal(formatSunroofButtonSublabel('closed', 'slide', true), 'Opening…');
    assert.equal(formatSunroofButtonSublabel('tilt', 'tilt', true), 'Closing…');
  });

  it('allows remote liftgate close outside US-market trims only', () => {
    assert.equal(supportsRemoteLiftgateClose({ region: 'us' }), false);
    assert.equal(supportsRemoteLiftgateClose({ region: 'US' }), false);
    assert.equal(supportsRemoteLiftgateClose({ region: 'eu' }), true);
    assert.equal(supportsRemoteLiftgateClose({ region: 'global' }), true);
    assert.equal(supportsRemoteLiftgateClose({ region: 'universal' }), true);
    assert.equal(supportsRemoteLiftgateClose(undefined), true);
  });

  it('classifies liftgate status labels without treating Closing as closed', () => {
    assert.equal(decodeLiftgateStatus('Opened / Open'), 'open');
    assert.equal(decodeLiftgateStatus('Opening'), 'opening');
    assert.equal(decodeLiftgateStatus('Closing'), 'closing');
    assert.equal(decodeLiftgateStatus('Latching / Cinching'), 'latching');
    assert.equal(decodeLiftgateStatus('Closed / Shut'), 'closed');
    assert.equal(decodeLiftgateStatus('unknown'), null);
    assert.equal(decodeLiftgateStatus('--'), null);
    assert.equal(decodeLiftgateStatus(''), null);
  });
});
