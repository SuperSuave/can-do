import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeRelayHw, normalizeRelaysSnapshot } from './relayStore';

describe('relayStore Milestone 5 OTA normalization', () => {
  it('normalizes ota status, version fields, and clamps progress', () => {
    const snap = normalizeRelaysSnapshot({
      pairing_active: false,
      pairing_target_id: '',
      pairing_remaining_s: 0,
      primary_version: '2026.12.27-r003',
      latest_relay_version: '2026.12.27-r003',
      ota: {
        in_progress: true,
        relay_id: 'aabbccddeeff',
        stage: 'transferring',
        progress: 140,
        bytes_sent: 327680,
        total_bytes: 620496,
        target_version: '2026.12.27-r003',
        message: 'Transferring firmware over BLE...',
        error: '',
      },
      paired_relays: [
        {
          relay_id: 'aabbccddeeff',
          name: 'can-do-relay-EEFF',
          hw_type: 's3_devkit',
          fw_target: 'esp32s3-devkit',
          state: 'ready',
          ports: 2,
          fd_mask: 3,
          rssi: -48,
          vbat_volts: 12.6,
          fw_version: '2026.12.26-r006',
          ota_supported: true,
          update_available: true,
          last_status_age_ms: 400,
          port_status: [],
        },
      ],
      discovered_relays: [],
    });

    assert.ok(snap);
    assert.equal(snap.primary_version, '2026.12.27-r003');
    assert.equal(snap.latest_relay_version, '2026.12.27-r003');
    assert.equal(snap.ota?.in_progress, true);
    assert.equal(snap.ota?.progress, 100);
    assert.equal(snap.ota?.bytes_sent, 327680);
    assert.equal(snap.paired_relays[0].fw_target, 'esp32s3-devkit');
    assert.equal(snap.paired_relays[0].ota_supported, true);
    assert.equal(snap.paired_relays[0].update_available, true);
  });

  it('formats s3_devkit hardware label consistently with firmware relay_hw_type_to_str', () => {
    assert.equal(describeRelayHw('s3_devkit', 2, 3), 'S3 DevKit 2-CH · 2-Port CAN FD');
    assert.equal(describeRelayHw('wican_obd_c3', 1, 0), 'WiCAN-OBD (C3) · 1-Port Classic');
  });
});
