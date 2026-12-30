import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decodeChargePortCanFrame,
  decodeChargingCanFrame,
  decodeRearSeatEntityUpdate,
  decodeSeatComfortByte,
  decodeSeatLevel,
  decodeAirflow382CanByte,
  decodeAirflowCanByte,
  decodeAirflowEntityState,
  decodeAutoModeLevel,
  decodeFanSpeedEntityState,
  decodeDriverOnly384CanFrame,
  decodeDriverOnlyCanFrame,
  decodeOutdoorTempCanFrame,
  decodeAmbientCanFrame,
  decodeSignedInt8,
  getAmbientColorHex,
  isSameAmbientColor,
  matchesCatalogByteSpec,
  OptimisticHoldTracker,
  AMBIENT_DYNAMIC_EFFECTS,
  AMBIENT_LIGHT_THEMES,
  AMBIENT_PALETTE_64,
  isAmbientDynamicEffect,
  AIRFLOW_MODE_COMMAND_LABELS,
  displayTempToFahrenheit,
  fahrenheitToDisplayTemp,
  formatOdometerFromKm,
  normalizeHexCanId,
  parseBooleanEntityState,
  parseChargingEntityState,
  parseDualCabinTempToF,
  parsePluggedInEntityState,
  parseOdometerStateToKm,
  parseSingleCabinTempToF,
} from './cockpitDecoders.js';
import { resolveVariant } from './catalogUtils.js';
import type { Catalog, Command } from '../types/catalog.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const catalogPath = path.resolve(__dirname, '../../../catalog/can_do_catalog.json');
const catalog: Catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8'));

test('parseChargingEntityState rejects Inactive, Not Charging, and Unplugged labels', () => {
  assert.strictEqual(parseChargingEntityState('Inactive'), false);
  assert.strictEqual(parseChargingEntityState('inactive'), false);
  assert.strictEqual(parseChargingEntityState('Not Charging / Disconnected'), false);
  assert.strictEqual(parseChargingEntityState('Not Charging'), false);
  assert.strictEqual(parseChargingEntityState('Disconnected'), false);
  assert.strictEqual(parseChargingEntityState('Unplugged'), false);
  assert.strictEqual(parseChargingEntityState('OFF'), false);
  assert.strictEqual(parseChargingEntityState('Unknown'), false);
  assert.strictEqual(parseChargingEntityState(''), false);

  assert.strictEqual(parseChargingEntityState('Charging'), true);
  assert.strictEqual(parseChargingEntityState('Charging In Progress'), true);
  assert.strictEqual(parseChargingEntityState('Active'), true);
  assert.strictEqual(parseChargingEntityState('ACTIVE / PLUGGED IN'), true);
  assert.strictEqual(parseChargingEntityState('Plugged In'), true);
  assert.strictEqual(parseChargingEntityState('true'), true);
});

test('ev_charge_cable_connected maps to 0x30B D4 and parses plug state', () => {
  const cmd = catalog.commands.find(c => c.id === 'ev_charge_cable_connected') as Command;
  assert.ok(cmd, 'ev_charge_cable_connected must exist in catalog');
  assert.strictEqual(cmd.network?.state_can_id, '0x30B');
  const plugged = cmd.options?.find(o => o.label === 'Plugged In');
  const unplugged = cmd.options?.find(o => o.label === 'Unplugged');
  assert.ok(plugged && unplugged);
  assert.deepStrictEqual(plugged.match, { D4: '0x08' });
  assert.strictEqual(plugged.mask, '0x0C');
  assert.deepStrictEqual(unplugged.match, { D4: '!0x08' });
  assert.strictEqual(unplugged.mask, '0x0C');
  assert.strictEqual(matchesCatalogByteSpec([0, 0, 0, 0x08], plugged), true);
  assert.strictEqual(matchesCatalogByteSpec([0, 0, 0, 0x18], plugged), true);
  assert.strictEqual(matchesCatalogByteSpec([0, 0, 0, 0x00], unplugged), true);
  assert.strictEqual(matchesCatalogByteSpec([0, 0, 0, 0x04], unplugged), true);
  assert.strictEqual(matchesCatalogByteSpec([0, 0, 0, 0x0C], unplugged), true);
  assert.strictEqual(matchesCatalogByteSpec([0, 0, 0, 0x08], unplugged), false);
  assert.strictEqual(matchesCatalogByteSpec([0, 0, 0, 0x18], unplugged), false);

  assert.strictEqual(parsePluggedInEntityState('Plugged In'), true);
  assert.strictEqual(parsePluggedInEntityState('plugged'), true);
  assert.strictEqual(parsePluggedInEntityState('1'), true);
  assert.strictEqual(parsePluggedInEntityState('Unplugged'), false);
  assert.strictEqual(parsePluggedInEntityState('Not Plugged'), false);
  assert.strictEqual(parsePluggedInEntityState('Not Connected'), false);
  assert.strictEqual(parsePluggedInEntityState('Disconnected'), false);
  assert.strictEqual(parsePluggedInEntityState('ON'), true);
  assert.strictEqual(parsePluggedInEntityState('OFF'), false);
  assert.strictEqual(parsePluggedInEntityState('Unknown'), false);
  assert.strictEqual(parsePluggedInEntityState(''), false);
});

test('parseBooleanEntityState does not match Inactive as active or Stopped as start', () => {
  assert.strictEqual(parseBooleanEntityState('Inactive'), false);
  assert.strictEqual(parseBooleanEntityState('Turned OFF / Inactive'), false);
  assert.strictEqual(parseBooleanEntityState('OFF'), false);
  assert.strictEqual(parseBooleanEntityState('None'), false);
  assert.strictEqual(parseBooleanEntityState('Stopped'), false);
  assert.strictEqual(parseBooleanEntityState('Unknown'), false);

  assert.strictEqual(parseBooleanEntityState('Active'), true);
  assert.strictEqual(parseBooleanEntityState('Turned ON / Active'), true);
  assert.strictEqual(parseBooleanEntityState('ON'), true);
  assert.strictEqual(parseBooleanEntityState('High'), true);
  assert.strictEqual(parseBooleanEntityState('Left Signal Active / On'), true);
});

test('decodeChargingCanFrame decodes E-GMP 0x326 using Byte D5 (bits 0:1), ignoring D3 bit 0', () => {
  const condCharging = catalog.commands.find(c => c.id === 'cond_charging') as Command;
  assert.ok(condCharging, 'cond_charging must exist in catalog');
  const egmpResolved = resolveVariant(condCharging, {
    id: 'ev6_gtline',
    name: 'Kia EV6 GT-Line',
    make: 'Kia',
    model: 'EV6',
    trim: 'GT-Line',
    region: 'us',
    features: [],
    family: 'kia_ev6',
  });
  const mappedId = normalizeHexCanId(egmpResolved.network?.state_can_id);
  assert.strictEqual(mappedId, '326');

  // Unplugged / idle with D3 bit 0 set (previously falsely decoded as charging via bytes[2] & 0x01)
  assert.strictEqual(
    decodeChargingCanFrame('326', [0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00], egmpResolved.options, mappedId),
    false
  );
  // Idle with D5 = 0x10 (bits 0:1 == 0) and D3 bit 0 set
  assert.strictEqual(
    decodeChargingCanFrame('0x326', [0x00, 0x00, 0x01, 0x00, 0x10, 0x00, 0x00, 0x00], egmpResolved.options, mappedId),
    false
  );
  // Non-charging reserved bits (D5 & 0x03 == 2 or 3)
  assert.strictEqual(
    decodeChargingCanFrame('326', [0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00], egmpResolved.options, mappedId),
    false
  );
  // Active charging (D5 bits 0:1 == 1)
  assert.strictEqual(
    decodeChargingCanFrame('326', [0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00], egmpResolved.options, mappedId),
    true
  );
  assert.strictEqual(
    decodeChargingCanFrame('326', [0x00, 0x00, 0x00, 0x00, 0x11, 0x00, 0x00, 0x00], egmpResolved.options, mappedId),
    true
  );
  // Too short for D5
  assert.strictEqual(
    decodeChargingCanFrame('326', [0x00, 0x00, 0x01, 0x00], egmpResolved.options, mappedId),
    null
  );
});

test('decodeChargingCanFrame returns null for unrelated CAN IDs', () => {
  assert.strictEqual(decodeChargingCanFrame('30b', [0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x10, 0x00]), null);
  assert.strictEqual(decodeChargingCanFrame('411', [0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]), null);
  assert.strictEqual(decodeChargingCanFrame('594', [0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]), null);
});

test('odometer parsing treats unitless firmware emission as km and converts cleanly to imperial miles', () => {
  const km = parseOdometerStateToKm('90296');
  assert.strictEqual(km, 90296);
  assert.strictEqual(formatOdometerFromKm(km!, 'imperial'), 56107);
  assert.strictEqual(formatOdometerFromKm(km!, 'metric'), 90296);

  const kmFromMiles = parseOdometerStateToKm('56107 mi');
  assert.ok(kmFromMiles !== null);
  assert.strictEqual(formatOdometerFromKm(kmFromMiles!, 'imperial'), 56107);
});

test('cabin target temp parsing handles dual °F strings in both F and C display modes', () => {
  const dual = parseDualCabinTempToF('72 / 72');
  assert.deepStrictEqual(dual, { driverF: 72, passengerF: 72 });
  assert.strictEqual(fahrenheitToDisplayTemp(dual.driverF!, 'F'), 72);
  assert.strictEqual(fahrenheitToDisplayTemp(dual.driverF!, 'C'), 22);

  assert.strictEqual(parseSingleCabinTempToF('68°F'), 68);
  assert.strictEqual(parseSingleCabinTempToF('22°C'), 72);
  assert.strictEqual(displayTempToFahrenheit(22, 'C'), 72);
  assert.strictEqual(displayTempToFahrenheit(72, 'F'), 72);
});

test('seat decoders handle Off transitions and isolate rear left/right state updates', () => {
  assert.strictEqual(decodeSeatLevel('Off'), 'off');
  assert.strictEqual(decodeSeatLevel('Medium Heat'), 'heat_med');
  assert.strictEqual(decodeSeatLevel('High Cool'), 'cool_high');

  assert.strictEqual(decodeSeatComfortByte(0x16), 'off');
  assert.strictEqual(decodeSeatComfortByte(0x46), 'heat_high');
  assert.strictEqual(decodeSeatComfortByte(0x2e), 'cool_high');

  assert.deepStrictEqual(decodeRearSeatEntityUpdate('rear_right_seat_comfort', 'Off'), { right: 'off' });
  assert.deepStrictEqual(decodeRearSeatEntityUpdate('rear_left_seat_comfort', 'High Heat'), { left: 'heat_high' });
  assert.deepStrictEqual(decodeRearSeatEntityUpdate('rear_seats_comfort', 'Rear Right Off'), { right: 'off' });
  assert.deepStrictEqual(decodeRearSeatEntityUpdate('rear_seats_comfort', 'Rear Left Low Heat'), { left: 'heat_low' });
});

test('decodeChargePortCanFrame uses catalog 0x3AA Byte D5 (0x52=Open, 0x54=Closed)', () => {
  const chargePort = catalog.commands.find(c => c.id === 'charge_port_door') as Command;
  assert.ok(chargePort, 'charge_port_door must exist in catalog');
  const mappedId = normalizeHexCanId(chargePort.network?.state_can_id);
  assert.strictEqual(mappedId, '3aa');

  // D5 = 0x54 (Closed)
  assert.strictEqual(
    decodeChargePortCanFrame('3aa', [0x00, 0x00, 0x00, 0x00, 0x54, 0x00, 0x00, 0x00], chargePort.options, mappedId),
    false
  );
  // D5 = 0x52 (Open) and alternate option bits (0x02 / 0x04) via mask 0x06
  assert.strictEqual(
    decodeChargePortCanFrame('3aa', [0x00, 0x00, 0x00, 0x00, 0x52, 0x00, 0x00, 0x00], chargePort.options, mappedId),
    true
  );
  assert.strictEqual(
    decodeChargePortCanFrame('3aa', [0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00], chargePort.options, mappedId),
    true
  );
  assert.strictEqual(
    decodeChargePortCanFrame('3aa', [0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00], chargePort.options, mappedId),
    false
  );
});

test('decodeSeatComfortByte masks trim option bits via D1 & 0x78 while keeping legacy codes', () => {
  // Ventilated trim (option bits 0x06)
  assert.strictEqual(decodeSeatComfortByte(0x16), 'off');
  assert.strictEqual(decodeSeatComfortByte(0x46), 'heat_high');
  assert.strictEqual(decodeSeatComfortByte(0x4e), 'heat_med');
  assert.strictEqual(decodeSeatComfortByte(0x36), 'heat_low');
  assert.strictEqual(decodeSeatComfortByte(0x2e), 'cool_high');
  assert.strictEqual(decodeSeatComfortByte(0x26), 'cool_med');
  assert.strictEqual(decodeSeatComfortByte(0x1e), 'cool_low');
  // Heated-only trim (option bits 0x01)
  assert.strictEqual(decodeSeatComfortByte(0x11), 'off');
  assert.strictEqual(decodeSeatComfortByte(0x41), 'heat_high');
  assert.strictEqual(decodeSeatComfortByte(0x49), 'heat_med');
  assert.strictEqual(decodeSeatComfortByte(0x31), 'heat_low');
  // Legacy unmasked codes preserved
  assert.strictEqual(decodeSeatComfortByte(0x02), 'heat_high');
  assert.strictEqual(decodeSeatComfortByte(0x10), 'cool_high');
});

test('decodeAirflow382CanByte decodes live-verified 0x382 Byte D4 low nibble', () => {
  assert.strictEqual(decodeAirflow382CanByte(0x00), null);
  assert.strictEqual(decodeAirflow382CanByte(0x01), 'face');
  assert.strictEqual(decodeAirflow382CanByte(0x02), 'face_feet');
  assert.strictEqual(decodeAirflow382CanByte(0x03), 'feet');
  assert.strictEqual(decodeAirflow382CanByte(0x04), 'defrost');
  assert.strictEqual(decodeAirflow382CanByte(0x05), 'defrost');
  assert.strictEqual(decodeAirflow382CanByte(0xF8), 'auto');
});

test('decodeDriverOnly384CanFrame decodes live-verified 0x384 Byte D5 mask 0x30', () => {
  assert.strictEqual(decodeDriverOnly384CanFrame([0, 0, 0, 0]), null);
  assert.strictEqual(decodeDriverOnly384CanFrame([0, 0, 0, 0, 0x11, 0, 0, 0]), true);
  assert.strictEqual(decodeDriverOnly384CanFrame([0, 0, 0, 0, 0x01, 0, 0, 0]), false);
});

test('decodeAirflowCanByte decodes 0x31B Byte D4 nibble distribution', () => {
  assert.strictEqual(decodeAirflowCanByte(0x00), 'auto');
  assert.strictEqual(decodeAirflowCanByte(0x15), 'face');
  assert.strictEqual(decodeAirflowCanByte(0x27), 'face_feet');
  assert.strictEqual(decodeAirflowCanByte(0x32), 'feet');
  assert.strictEqual(decodeAirflowCanByte(0x40), 'defrost');
  assert.strictEqual(decodeAirflowCanByte(0x50), null);
});

test('decodeAirflowEntityState decodes textual status descriptions', () => {
  assert.strictEqual(decodeAirflowEntityState('Auto'), 'auto');
  assert.strictEqual(decodeAirflowEntityState('Body / Face Vents'), 'face');
  assert.strictEqual(decodeAirflowEntityState('Body & Legs'), 'face_feet');
  assert.strictEqual(decodeAirflowEntityState('Legs / Floor Vents'), 'feet');
  assert.strictEqual(decodeAirflowEntityState('Legs & Windshield Defog'), 'defrost');
  assert.strictEqual(decodeAirflowEntityState('Random String'), null);
});

test('AIRFLOW_MODE_COMMAND_LABELS maps modes directly to catalog options', () => {
  const airflowCmd = catalog.commands.find(c => c.id === 'climate_airflow_direction');
  assert.ok(airflowCmd, 'climate_airflow_direction must exist in catalog');
  const catalogLabels = airflowCmd.options?.map(o => o.label) || [];
  for (const [, label] of Object.entries(AIRFLOW_MODE_COMMAND_LABELS)) {
    assert.ok(
      catalogLabels.includes(label),
      `Catalog climate_airflow_direction must include label "${label}"`
    );
  }
});

test('decodeDriverOnlyCanFrame decodes 0x465 Byte D7', () => {
  // Too short
  assert.strictEqual(decodeDriverOnlyCanFrame([0, 0, 0, 0, 0, 0]), null);

  // D7 = 0x04 (Driver Only On)
  const onPayload = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00];
  assert.strictEqual(decodeDriverOnlyCanFrame(onPayload), true);

  // D7 = 0x0C (Driver Only Off)
  const offPayload = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x00];
  assert.strictEqual(decodeDriverOnlyCanFrame(offPayload), false);

  // Other bits in high nibble preserved (e.g. 0x34 -> 0x04)
  assert.strictEqual(decodeDriverOnlyCanFrame([0, 0, 0, 0, 0, 0, 0x34]), true);
  assert.strictEqual(decodeDriverOnlyCanFrame([0, 0, 0, 0, 0, 0, 0x3C]), false);
});

test('decodeAmbientCanFrame decodes 0x455 brightness level and active color option', () => {
  const ambientCmd = catalog.commands.find(c => c.id === 'ambient_light_colors') as Command;
  assert.ok(ambientCmd, 'ambient_light_colors must exist in catalog');

  // Payload 1: Pure Cyan at Level 10 (ambient.csv empirical)
  // 4B 00 14 E8 93 4F 00 00
  const cyanPayload = [0x4b, 0x00, 0x14, 0xe8, 0x93, 0x4f, 0x00, 0x00];
  const res1 = decodeAmbientCanFrame(cyanPayload, ambientCmd.options);
  assert.ok(res1);
  assert.strictEqual(res1.brightness, 10);
  assert.strictEqual(res1.activeOptionLabel, 'Color 20: Pure Cyan');
  assert.strictEqual(res1.hexColor, '#14faf9');

  // Payload 2: Deep Purple / Violet at Level 0 / Off (ambient.csv empirical)
  // 41 00 A9 8C F0 4E 00 00
  const deepPurpleOff = [0x41, 0x00, 0xa9, 0x8c, 0xf0, 0x4e, 0x00, 0x00];
  const res2 = decodeAmbientCanFrame(deepPurpleOff, ambientCmd.options);
  assert.ok(res2);
  assert.strictEqual(res2.brightness, 0);
  assert.strictEqual(res2.activeOptionLabel, 'Color 40: Deep Purple / Violet');
  assert.strictEqual(res2.hexColor, '#a923ef');

  // Payload 3: Crimson Red at Level 10 (ambient.csv empirical)
  // 4B 00 FE 04 50 44 00 00
  const crimsonRed = [0x4b, 0x00, 0xfe, 0x04, 0x50, 0x44, 0x00, 0x00];
  const res3 = decodeAmbientCanFrame(crimsonRed, ambientCmd.options);
  assert.ok(res3);
  assert.strictEqual(res3.brightness, 10);
  assert.strictEqual(res3.activeOptionLabel, 'Color 51: Crimson Red');
  assert.strictEqual(res3.hexColor, '#fe0145');

  // Payload 4: Dreamy Purple factory theme at Level 10
  // 4B 00 6B 69 55 59 00 00
  const dreamyPurple = [0x4b, 0x00, 0x6b, 0x69, 0x55, 0x59, 0x00, 0x00];
  const res4 = decodeAmbientCanFrame(dreamyPurple, ambientCmd.options);
  assert.ok(res4);
  assert.strictEqual(res4.brightness, 10);
  assert.strictEqual(res4.activeOptionLabel, 'Dreamy Purple');
  assert.strictEqual(res4.hexColor, '#6b5a95');

  // Payload 5: Orange Delight factory theme at Level 10
  // 4B 00 D0 C1 75 55 00 00
  const orangeDelight = [0x4b, 0x00, 0xd0, 0xc1, 0x75, 0x55, 0x00, 0x00];
  const res5 = decodeAmbientCanFrame(orangeDelight, ambientCmd.options);
  assert.ok(res5);
  assert.strictEqual(res5.brightness, 10);
  assert.strictEqual(res5.activeOptionLabel, 'Orange Delight');
  assert.strictEqual(res5.hexColor, '#d07057');

  // Payload 6: Golden Insight factory theme at Level 10
  // 4B 00 D9 B9 F6 55 00 00
  const goldenInsight = [0x4b, 0x00, 0xd9, 0xb9, 0xf6, 0x55, 0x00, 0x00];
  const res6 = decodeAmbientCanFrame(goldenInsight, ambientCmd.options);
  assert.ok(res6);
  assert.strictEqual(res6.brightness, 10);
  assert.strictEqual(res6.activeOptionLabel, 'Golden Insight');
  assert.strictEqual(res6.hexColor, '#d9ae5f');
});

test('AMBIENT_LIGHT_THEMES and AMBIENT_PALETTE_64 cover all 71 catalog options', () => {
  const ambientCmd = catalog.commands.find(c => c.id === 'ambient_light_colors') as Command;
  assert.ok(ambientCmd, 'ambient_light_colors must exist in catalog');
  assert.strictEqual(ambientCmd.options.length, 71);
  assert.strictEqual(AMBIENT_LIGHT_THEMES.length, 7);
  assert.strictEqual(AMBIENT_PALETTE_64.length, 64);

  // Every theme in AMBIENT_LIGHT_THEMES exists in catalog options
  for (const t of AMBIENT_LIGHT_THEMES) {
    assert.ok(
      ambientCmd.options.some(o => o.label === t.label),
      `Theme "${t.label}" must exist in catalog options`
    );
  }

  // Every palette color in AMBIENT_PALETTE_64 exists in catalog options
  for (const p of AMBIENT_PALETTE_64) {
    assert.ok(
      ambientCmd.options.some(o => o.label === p.label),
      `Palette color "${p.label}" must exist in catalog options`
    );
  }

  // Every dynamic effect in AMBIENT_DYNAMIC_EFFECTS matches catalog.effects
  const catEffects = ambientCmd.effects || [];
  assert.strictEqual(catEffects.length, 7);
  assert.strictEqual(AMBIENT_DYNAMIC_EFFECTS.length, 7);
  for (const e of AMBIENT_DYNAMIC_EFFECTS) {
    assert.ok(
      catEffects.some(ce => ce.label === e.label),
      `Dynamic effect "${e.label}" must exist in catalog.effects`
    );
    assert.strictEqual(isAmbientDynamicEffect(e.label), true);
    assert.strictEqual(isAmbientDynamicEffect(e.name), true);
    assert.strictEqual(getAmbientColorHex(e.label), e.hex);
    assert.strictEqual(isSameAmbientColor(e.label, e.name), true);
  }
  assert.strictEqual(isAmbientDynamicEffect('Dreamy Purple'), false);
  assert.strictEqual(isAmbientDynamicEffect('Color 57: Warm Sunset / Amber'), false);
});

test('decodeSignedInt8 converts negative two-complement BMS temperatures cleanly', () => {
  assert.strictEqual(decodeSignedInt8(0x00), 0);
  assert.strictEqual(decodeSignedInt8(0x19), 25);
  assert.strictEqual(decodeSignedInt8(0x7F), 127);
  assert.strictEqual(decodeSignedInt8(0xFB), -5);
  assert.strictEqual(decodeSignedInt8(0xEC), -20);
  assert.strictEqual(decodeSignedInt8(0x80), -128);
});

test('isSameAmbientColor matches prefixed catalog labels with unprefixed palette names', () => {
  assert.strictEqual(
    isSameAmbientColor('Color 20: Pure Cyan', 'Pure Cyan'),
    true
  );
  assert.strictEqual(
    isSameAmbientColor('Color 40: Deep Purple / Violet', 'color 40'),
    true
  );
  assert.strictEqual(
    isSameAmbientColor('Color 20: Pure Cyan', 'Color 51: Crimson Red'),
    false
  );
  assert.strictEqual(
    isSameAmbientColor('Golden Insight', 'golden insight'),
    true
  );
  assert.strictEqual(getAmbientColorHex('Blue Flight'), '#4f8ac3');
});

test('parseBooleanEntityState never treats "Driver Only Off" as true', () => {
  assert.strictEqual(parseBooleanEntityState('Driver Only Off'), false);
  assert.strictEqual(parseBooleanEntityState('Driver Only On'), true);
  assert.strictEqual(parseBooleanEntityState('Defroster & Mirrors Off'), false);
  assert.strictEqual(parseBooleanEntityState('Defroster & Mirrors On'), true);
  assert.strictEqual(parseBooleanEntityState('Heated Steering Wheel Off'), false);
  assert.strictEqual(parseBooleanEntityState('Heated Steering Wheel On'), true);
  assert.strictEqual(parseBooleanEntityState('Front Defrost Off'), false);
  assert.strictEqual(parseBooleanEntityState('Front Defrost On'), true);
  assert.strictEqual(parseBooleanEntityState('Recirculation Off'), false);
  assert.strictEqual(parseBooleanEntityState('Recirculation On'), true);
  assert.strictEqual(parseBooleanEntityState('Climate Off'), false);
  assert.strictEqual(parseBooleanEntityState('Climate On (Auto)'), true);
  assert.strictEqual(parseBooleanEntityState('Smart Ventilation Off'), false);
  assert.strictEqual(parseBooleanEntityState('Smart Ventilation On'), true);
  assert.strictEqual(parseBooleanEntityState('Auto Defrost Off'), false);
  assert.strictEqual(parseBooleanEntityState('Auto Defrost On'), true);
  assert.strictEqual(parseBooleanEntityState('After-Blow Off'), false);
  assert.strictEqual(parseBooleanEntityState('After-Blow On'), true);
});

test('decodeAutoModeLevel and decodeFanSpeedEntityState decode live 0x384 HVAC states', () => {
  assert.strictEqual(decodeAutoModeLevel('Off'), 'off');
  assert.strictEqual(decodeAutoModeLevel('Auto Low'), 'low');
  assert.strictEqual(decodeAutoModeLevel('Auto Medium'), 'medium');
  assert.strictEqual(decodeAutoModeLevel('Auto High'), 'high');
  assert.strictEqual(decodeAutoModeLevel(''), null);

  assert.deepStrictEqual(decodeFanSpeedEntityState('Off'), { speed: 0, isAuto: false });
  assert.deepStrictEqual(decodeFanSpeedEntityState('Climate Off'), { speed: 0, isAuto: false });
  assert.deepStrictEqual(decodeFanSpeedEntityState('Auto'), { speed: null, isAuto: true });
  assert.deepStrictEqual(decodeFanSpeedEntityState('Speed 1'), { speed: 1, isAuto: false });
  assert.deepStrictEqual(decodeFanSpeedEntityState('Speed 8 (Max)'), { speed: 8, isAuto: false });
  assert.strictEqual(decodeFanSpeedEntityState('Unknown'), null);
});

test('OptimisticHoldTracker holds stale frames during TTL and releases on matching confirmation', () => {
  const tracker = new OptimisticHoldTracker();
  tracker.setHold('drivers_seat_comfort', 'heat_high', 1800, 1000);

  // Stale medium heat frame at t=1200 is ignored while optimistic hold is active
  assert.strictEqual(tracker.shouldAccept('drivers_seat_comfort', 'heat_med', 1200), false);
  // Extending hold keeps protection active across debounce/TX
  tracker.extendHold('drivers_seat_comfort', 1800, 1500);
  assert.strictEqual(tracker.shouldAccept('drivers_seat_comfort', 'heat_med', 2900), false);

  // Confirmed value immediately releases hold
  assert.strictEqual(tracker.shouldAccept('drivers_seat_comfort', 'heat_high', 3000), true);
  // After release, subsequent changes from the car are accepted immediately
  assert.strictEqual(tracker.shouldAccept('drivers_seat_comfort', 'heat_med', 3100), true);

  // Expiration releases hold after TTL
  tracker.setHold('door_locks', 'false', 1000, 5000);
  assert.strictEqual(tracker.shouldAccept('door_locks', 'true', 6000), true);
});

test('catalog seat comfort entities all define full 8-byte 0x4A2 steps and climate_sync_toggle uses 0x4A0', () => {
  const seatIds = [
    'drivers_seat_comfort',
    'passengers_seat_comfort',
    'rear_left_seat_comfort',
    'rear_right_seat_comfort',
  ];
  const expectedKeys = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'];

  for (const id of seatIds) {
    const cmd = catalog.commands.find(c => c.id === id);
    assert.ok(cmd, `${id} must exist in catalog`);
    for (const opt of cmd.options) {
      assert.ok(Array.isArray(opt.steps) && opt.steps.length >= 2, `${id} option "${opt.label}" must have active + release steps`);
      for (const step of opt.steps) {
        const payload = step.payload as Record<string, string>;
        for (const k of expectedKeys) {
          assert.ok(k in payload, `${id} option "${opt.label}" step missing ${k}`);
        }
        assert.strictEqual(payload.D2, '0x03');
        assert.strictEqual(payload.D3, '0xFF');
        assert.strictEqual(payload.D4, '0xF3');
        assert.strictEqual(payload.D7, '0xFF');
      }
    }
  }

  const syncCmd = catalog.commands.find(c => c.id === 'climate_sync_toggle');
  assert.ok(syncCmd);
  assert.strictEqual(syncCmd.network?.action_can_id, '0x4A0');
  assert.strictEqual(syncCmd.options.length, 2);
  for (const opt of syncCmd.options) {
    assert.ok(Array.isArray(opt.steps) && opt.steps.length >= 2);
  }
});

test('decodeOutdoorTempCanFrame decodes 0x31C primary and 0x227/0x226 fallbacks while rejecting 0xFF sentinels', () => {
  assert.strictEqual(decodeOutdoorTempCanFrame('31c', [0x79, 0x7a, 0xff, 0x00, 0x00, 0x5c, 0x09, 0x00]), 19.5);
  assert.strictEqual(decodeOutdoorTempCanFrame('31c', [0x02]), -40);
  assert.strictEqual(decodeOutdoorTempCanFrame('31c', [0xca]), 60);
  assert.strictEqual(decodeOutdoorTempCanFrame('31c', [0x00]), null);
  assert.strictEqual(decodeOutdoorTempCanFrame('31c', [0x01]), null);
  assert.strictEqual(decodeOutdoorTempCanFrame('31c', [0xcb]), null);
  assert.strictEqual(decodeOutdoorTempCanFrame('31c', [0xff]), null);

  assert.strictEqual(decodeOutdoorTempCanFrame('227', [0x02, 0x4a, 0xe0, 0x0c, 0x00, 0xf1, 0x5f, 0x03]), 19.4);
  assert.strictEqual(decodeOutdoorTempCanFrame('227', [0x02, 0x2c, 0xe1, 0x0c, 0x00, 0xf1, 0xd7, 0x03]), 27.8);
  assert.strictEqual(decodeOutdoorTempCanFrame('227', [0x02, 0xa9, 0x79, 0x0d, 0x00, 0xf0, 0xff, 0x07]), null);

  assert.strictEqual(decodeOutdoorTempCanFrame('226', [0x00, 0x00, 0x00, 0x3c]), 20);
  assert.strictEqual(decodeOutdoorTempCanFrame('226', [0x06, 0xdd, 0x71, 0xff]), null);
  assert.strictEqual(decodeOutdoorTempCanFrame('226', [0x00, 0x00, 0x00, 0x65]), null);
});



