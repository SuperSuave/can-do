import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REMOTE_CLIMATE_HANDOFF,
  normalizeRemoteClimateHandoff,
} from '../types/settings';
import {
  buildRemoteClimateStartPayload,
  buildRemoteClimateStopPayload,
  clampRemoteClimateTempC,
  classifyRemoteClimateRelease,
  computeRemoteClimateHoldProgress,
  cycleRemoteClimateSeatCool,
  cycleRemoteClimateSeatHeat,
  DEFAULT_REMOTE_CLIMATE_SETTINGS,
  formatRemainingCountdown,
  formatRemoteClimateSeatLevel,
  formatRemoteClimateSummary,
  formatRemoteClimateTemp,
  loadRemoteClimateSettings,
  matchesRemoteClimatePreset,
  REMOTE_CLIMATE_HOLD_MS,
  REMOTE_CLIMATE_PRESETS,
  REMOTE_CLIMATE_RING_DELAY_MS,
  REMOTE_CLIMATE_STORAGE_KEY,
  REMOTE_CLIMATE_TAP_MAX_MS,
  sanitizeRemoteClimateSeatLevel,
  sanitizeRemoteClimateSettings,
  saveRemoteClimateSettings,
  stepRemoteClimateTempC,
} from './remoteClimateConfig';

describe('remoteClimateConfig', () => {
  it('clamps and rounds temperature to 0.5°C within [14, 32]', () => {
    assert.equal(clampRemoteClimateTempC(22), 22);
    assert.equal(clampRemoteClimateTempC(22.24), 22);
    assert.equal(clampRemoteClimateTempC(22.26), 22.5);
    assert.equal(clampRemoteClimateTempC(10), 14);
    assert.equal(clampRemoteClimateTempC(40), 32);
    assert.equal(clampRemoteClimateTempC(Number.NaN), 22);
  });

  it('steps temperature cleanly in Fahrenheit and Celsius with bounds', () => {
    assert.equal(formatRemoteClimateTemp(22, 'F'), '72°F');
    assert.equal(formatRemoteClimateTemp(22, 'C'), '22°C');
    assert.equal(formatRemoteClimateTemp(24.5, 'C'), '24.5°C');

    // Step in F: 72°F -> 73°F -> 72°F
    const upF = stepRemoteClimateTempC(22, 1, 'F');
    assert.equal(formatRemoteClimateTemp(upF, 'F'), '73°F');
    const downF = stepRemoteClimateTempC(upF, -1, 'F');
    assert.equal(formatRemoteClimateTemp(downF, 'F'), '72°F');

    // F bounds: 58°F floor, 90°F ceiling
    assert.equal(formatRemoteClimateTemp(stepRemoteClimateTempC(14, -1, 'F'), 'F'), '58°F');
    assert.equal(formatRemoteClimateTemp(stepRemoteClimateTempC(32, 1, 'F'), 'F'), '90°F');

    // C steps & bounds
    assert.equal(stepRemoteClimateTempC(22, 1, 'C'), 22.5);
    assert.equal(stepRemoteClimateTempC(14, -1, 'C'), 14);
    assert.equal(stepRemoteClimateTempC(32, 1, 'C'), 32);
  });

  it('sanitizes invalid fields and strips steering heat when unequipped', () => {
    const clean = sanitizeRemoteClimateSettings(
      {
        tempC: 99,
        frontDefrost: true,
        rearDefrost: false,
        steeringHeat: true,
        durationMinutes: 42,
      },
      { hasHeatedWheel: false }
    );
    assert.deepEqual(clean, {
      tempC: 32,
      frontDefrost: true,
      rearDefrost: false,
      steeringHeat: false,
      durationMinutes: 15,
    });
  });

  it('builds firmware-compatible start and stop JSON payloads', () => {
    const startJson = buildRemoteClimateStartPayload(
      {
        tempC: 24.5,
        frontDefrost: true,
        rearDefrost: true,
        steeringHeat: true,
        durationMinutes: 20,
      },
      { hasHeatedWheel: true }
    );
    assert.deepEqual(JSON.parse(startJson), {
      action: 'start',
      temp: 24.5,
      defrost: true,
      rear_defrost: true,
      steering_heat: true,
      duration: 1200,
    });

    const noWheelJson = buildRemoteClimateStartPayload(
      {
        tempC: 23,
        frontDefrost: false,
        rearDefrost: false,
        steeringHeat: true,
        durationMinutes: 15,
      },
      { hasHeatedWheel: false }
    );
    assert.equal(JSON.parse(noWheelJson).steering_heat, false);

    assert.deepEqual(JSON.parse(buildRemoteClimateStopPayload()), { action: 'stop' });
  });

  it('persists and loads settings safely with fallback on malformed JSON', () => {
    const map = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };

    assert.deepEqual(loadRemoteClimateSettings(mockStorage), DEFAULT_REMOTE_CLIMATE_SETTINGS);

    const custom = {
      tempC: 20,
      frontDefrost: false,
      rearDefrost: true,
      steeringHeat: true,
      durationMinutes: 30,
    };
    saveRemoteClimateSettings(custom, mockStorage);
    assert.deepEqual(loadRemoteClimateSettings(mockStorage), custom);

    map.set(REMOTE_CLIMATE_STORAGE_KEY, '{not-json');
    assert.deepEqual(loadRemoteClimateSettings(mockStorage), DEFAULT_REMOTE_CLIMATE_SETTINGS);
  });

  it('classifies 3-zone tap / aborted_hold / ignore releases accurately', () => {
    assert.equal(classifyRemoteClimateRelease(0, false), 'tap');
    assert.equal(classifyRemoteClimateRelease(150, false), 'tap');
    assert.equal(classifyRemoteClimateRelease(REMOTE_CLIMATE_TAP_MAX_MS - 1, false), 'tap');
    assert.equal(classifyRemoteClimateRelease(REMOTE_CLIMATE_TAP_MAX_MS, false), 'aborted_hold');
    assert.equal(classifyRemoteClimateRelease(900, false), 'aborted_hold');
    assert.equal(classifyRemoteClimateRelease(100, true), 'ignore');
    assert.equal(classifyRemoteClimateRelease(-5, false), 'ignore');
  });

  it('keeps hold ring hidden during initial tap window and scales cleanly to 100%', () => {
    assert.equal(computeRemoteClimateHoldProgress(0), 0);
    assert.equal(computeRemoteClimateHoldProgress(REMOTE_CLIMATE_RING_DELAY_MS - 1), 0);
    assert.equal(computeRemoteClimateHoldProgress(REMOTE_CLIMATE_RING_DELAY_MS), 0);

    const mid = (REMOTE_CLIMATE_RING_DELAY_MS + REMOTE_CLIMATE_HOLD_MS) / 2;
    assert.equal(computeRemoteClimateHoldProgress(mid), 50);

    assert.equal(computeRemoteClimateHoldProgress(REMOTE_CLIMATE_HOLD_MS), 100);
    assert.equal(computeRemoteClimateHoldProgress(REMOTE_CLIMATE_HOLD_MS + 500), 100);
  });

  it('formats compact summaries, preset matching, and countdowns', () => {
    assert.equal(
      formatRemoteClimateSummary(DEFAULT_REMOTE_CLIMATE_SETTINGS, 'F'),
      '72°F · 15m'
    );
    assert.equal(
      formatRemoteClimateSummary(REMOTE_CLIMATE_PRESETS[2].settings, 'F', { hasHeatedWheel: true }),
      '76°F · Defrost · Wheel'
    );
    assert.equal(
      formatRemoteClimateSummary(
        { tempC: 23, frontDefrost: false, rearDefrost: true, steeringHeat: false, durationMinutes: 15 },
        'C'
      ),
      '23°C · Rear'
    );

    // Preset matching respects hasHeatedWheel: false
    const warmPreset = REMOTE_CLIMATE_PRESETS[1].settings;
    assert.equal(
      matchesRemoteClimatePreset(
        { ...warmPreset, steeringHeat: false },
        warmPreset,
        { hasHeatedWheel: false }
      ),
      true
    );

    assert.equal(formatRemainingCountdown(900), '15:00');
    assert.equal(formatRemainingCountdown(65), '1:05');
    assert.equal(formatRemainingCountdown(0), '0:00');
    assert.equal(formatRemainingCountdown(-12), '0:00');
  });

  it('normalizes split remote climate handoff toggles with safe defaults', () => {
    assert.deepEqual(normalizeRemoteClimateHandoff(undefined), DEFAULT_REMOTE_CLIMATE_HANDOFF);
    assert.deepEqual(normalizeRemoteClimateHandoff(null), {
      enabled: false,
      temperature: true,
      steering_heat: true,
      seats: true,
      rear_defrost: true,
      front_defrost: false,
    });
    assert.deepEqual(
      normalizeRemoteClimateHandoff({ enabled: true, temperature: false, front_defrost: true }),
      {
        enabled: true,
        temperature: false,
        steering_heat: true,
        seats: true,
        rear_defrost: true,
        front_defrost: true,
      }
    );
  });

  it('cycles, sanitizes, formats, and serializes remote climate seat comfort options', () => {
    // Front heat cycles High -> Med -> Low -> Off; switching from cool jumps to High
    assert.equal(cycleRemoteClimateSeatHeat('none', false), 'heat_high');
    assert.equal(cycleRemoteClimateSeatHeat('heat_high', false), 'heat_med');
    assert.equal(cycleRemoteClimateSeatHeat('heat_med', false), 'heat_low');
    assert.equal(cycleRemoteClimateSeatHeat('heat_low', false), 'none');
    assert.equal(cycleRemoteClimateSeatHeat('cool_med', false), 'heat_high');

    // Front cool cycles High -> Med -> Low -> Off; switching from heat jumps to High
    assert.equal(cycleRemoteClimateSeatCool('none'), 'cool_high');
    assert.equal(cycleRemoteClimateSeatCool('cool_high'), 'cool_med');
    assert.equal(cycleRemoteClimateSeatCool('cool_med'), 'cool_low');
    assert.equal(cycleRemoteClimateSeatCool('cool_low'), 'none');
    assert.equal(cycleRemoteClimateSeatCool('heat_high'), 'cool_high');

    // Rear heat is 2-stage High -> Low -> Off; rear cool is stripped
    assert.equal(cycleRemoteClimateSeatHeat('none', true), 'heat_high');
    assert.equal(cycleRemoteClimateSeatHeat('heat_high', true), 'heat_low');
    assert.equal(cycleRemoteClimateSeatHeat('heat_low', true), 'none');
    assert.equal(sanitizeRemoteClimateSeatLevel('cool_high', { isRear: true }), 'none');
    assert.equal(sanitizeRemoteClimateSeatLevel('heat_med', { isRear: true }), 'heat_high');
    assert.equal(sanitizeRemoteClimateSeatLevel('heat_high', { hasHeatedSeats: false }), 'none');
    assert.equal(sanitizeRemoteClimateSeatLevel('cool_high', { hasVentilatedSeats: false }), 'none');

    assert.equal(formatRemoteClimateSeatLevel('heat_high', false), 'Heat 3');
    assert.equal(formatRemoteClimateSeatLevel('cool_low', false), 'Cool 1');
    assert.equal(formatRemoteClimateSeatLevel('heat_high', true), 'High');
    assert.equal(formatRemoteClimateSeatLevel('none', false), 'Off');

    // Start JSON payload emits exact firmware keys (driver_seat / passenger_seat / rear_left_seat / rear_right_seat)
    const withSeats = {
      tempC: 23,
      frontDefrost: false,
      rearDefrost: false,
      steeringHeat: true,
      driverSeat: 'heat_high' as const,
      passengerSeat: 'cool_med' as const,
      rearLeftSeat: 'heat_low' as const,
      rearRightSeat: 'none' as const,
      durationMinutes: 15,
    };
    const parsed = JSON.parse(
      buildRemoteClimateStartPayload(withSeats, {
        hasHeatedWheel: true,
        hasHeatedSeats: true,
        hasVentilatedSeats: true,
      })
    );
    assert.deepEqual(parsed, {
      action: 'start',
      temp: 23,
      defrost: false,
      rear_defrost: false,
      steering_heat: true,
      driver_seat: 'heat_high',
      passenger_seat: 'cool_med',
      rear_left_seat: 'heat_low',
      duration: 900,
    });
    assert.equal('rear_right_seat' in parsed, false);

    // Stripping ventilated seats removes passenger cool_med while keeping heated seats
    const noVentParsed = JSON.parse(
      buildRemoteClimateStartPayload(withSeats, {
        hasHeatedWheel: true,
        hasHeatedSeats: true,
        hasVentilatedSeats: false,
      })
    );
    assert.equal('passenger_seat' in noVentParsed, false);
    assert.equal(noVentParsed.driver_seat, 'heat_high');

    // Summary & preset matching reflect configured seats
    assert.equal(
      formatRemoteClimateSummary(withSeats, 'F', {
        hasHeatedWheel: true,
        hasHeatedSeats: true,
        hasVentilatedSeats: true,
      }),
      '73°F · Wheel · Seats'
    );
    assert.equal(matchesRemoteClimatePreset(withSeats, REMOTE_CLIMATE_PRESETS[1].settings), false);
  });
});
