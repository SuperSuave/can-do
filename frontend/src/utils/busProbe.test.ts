import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCatalogBusIdIndex,
  evaluateBusProbePort,
  evaluateBusProbeResponse,
  planWiringToastVerification,
} from './busProbe.ts';
import type { Catalog } from '../types/catalog.ts';
import type { CanTopologyConfig } from '../types/settings.ts';

const SAMPLE_CATALOG: Catalog = {
  can_do_version: 'test',
  vehicles: [],
  commands: [
    {
      id: 'sw_star',
      name: 'Star Button',
      category: 'Cockpit',
      type: 'event',
      roles: ['trigger'],
      network: { vehicle_bus: 'm_can', state_can_id: '0x448' },
    },
    {
      id: 'gear_shifter_dial',
      name: 'Gear Dial',
      category: 'Cockpit',
      type: 'event',
      roles: ['trigger'],
      network: { vehicle_bus: 'm_can', state_can_id: '0x130' },
    },
    {
      id: 'bms_uds_poll',
      name: 'BMS UDS',
      category: 'Battery',
      type: 'sensor',
      roles: ['condition'],
      network: { vehicle_bus: 'd_can', action_can_id: '0x7E4', state_can_id: '0x7EC' },
    },
    {
      id: 'body_door_locks',
      name: 'Body Door Locks',
      category: 'Body',
      type: 'switch',
      roles: ['trigger', 'action'],
      network: {
        rx_buses: ['m_can', 'b_can'],
        tx_buses: ['b_can'],
        state_can_id: '0x381',
        action_can_id: '0x382',
      },
    },
  ],
};

const AUTO_PHY = { can0: 'auto' as const, can1: 'auto' as const };

describe('busProbe wiring verification', () => {
  it('indexes catalog CAN IDs across all logical rx_buses and tx_buses', () => {
    const idx = buildCatalogBusIdIndex(SAMPLE_CATALOG);
    assert.equal(idx.idsByBus.get('m_can')?.has('0x448'), true);
    assert.equal(idx.idsByBus.get('m_can')?.has('0x130'), true);
    assert.equal(idx.idsByBus.get('m_can')?.has('0x381'), true);
    assert.equal(idx.idsByBus.get('m_can')?.has('0x382'), false);
    assert.equal(idx.idsByBus.get('d_can')?.has('0x7E4'), true);
    assert.equal(idx.idsByBus.get('b_can')?.has('0x381'), true);
    assert.equal(idx.idsByBus.get('b_can')?.has('0x382'), true);
  });

  it('reports match when live IDs match assigned bus', () => {
    const res = evaluateBusProbePort(
      0,
      'm_can',
      {
        online: true,
        assigned_bus: 'm_can',
        last_rx_age_ms: 40,
        recent_frames: 150,
        recent_ids: ['0x130', '0x448', '0x599'],
      },
      SAMPLE_CATALOG
    );

    assert.equal(res.status, 'match');
    assert.equal(res.headline, 'Traffic detected on CAN 0 (matches M-CAN)');
    assert.equal(res.matchedCount, 2);
  });

  it('reports mismatch when CAN 0 traffic looks like M-CAN instead of B-CAN', () => {
    const res = evaluateBusProbePort(
      0,
      'b_can',
      {
        online: true,
        assigned_bus: 'b_can',
        last_rx_age_ms: 25,
        recent_frames: 200,
        recent_ids: ['0x130', '0x448'],
      },
      SAMPLE_CATALOG
    );

    assert.equal(res.status, 'mismatch');
    assert.equal(res.headline, 'Mismatch: CAN 0 traffic looks like M-CAN, not B-CAN');
    assert.equal(res.detectedBus, 'm_can');
  });

  it('reports no traffic on silent assigned port', () => {
    const res = evaluateBusProbePort(
      1,
      'b_can',
      {
        online: true,
        assigned_bus: 'b_can',
        last_rx_age_ms: null,
        recent_frames: 0,
        recent_ids: [],
      },
      SAMPLE_CATALOG
    );

    assert.equal(res.status, 'no_traffic');
    assert.equal(res.headline, 'No traffic heard on CAN 1 — check harness or wake car');
  });

  it('evaluates full dual-port probe response', () => {
    const topo: CanTopologyConfig = {
      can0: 'm_can',
      can1: 'none',
      mitm_vehicle_port: 0,
      phy_override: AUTO_PHY,
    };

    const report = evaluateBusProbeResponse(
      {
        window_ms: 5000,
        can0: { online: true, recent_frames: 120, recent_ids: ['0x448'] },
        can1: { online: true, recent_frames: 0, recent_ids: [] },
      },
      topo,
      SAMPLE_CATALOG
    );

    assert.equal(report.can0.status, 'match');
    assert.equal(report.can1.status, 'unassigned');
  });

  it('keeps bus-0 companion steps on m_can rather than polluting i_can signatures', () => {
    const dualBusCatalog: Catalog = {
      can_do_version: 'test',
      vehicles: [],
      commands: [
        {
          id: 'remote_charging_tmu',
          name: 'Charging',
          category: 'Charging',
          type: 'switch',
          roles: ['action', 'trigger'],
          network: {
            vehicle_bus: 'i_can',
            rx_buses: ['i_can'],
            tx_buses: ['i_can'],
            state_can_id: '0x39B',
            action_can_id: '0x39B',
          },
          options: [
            {
              label: 'Start Charging',
              steps: [
                { can_id: '0x4F1', bus: 0, payload: '00D0000000000000' } as any,
                { can_id: '0x4DD', bus: 0, payload: '0000000008000000' } as any,
                { can_id: '0x39B', payload: '00000040F1031000' } as any,
              ],
            },
          ],
        },
        {
          id: 'acu_driver_seatbelt_status',
          name: 'Driver Seatbelt',
          category: 'Safety',
          type: 'binary_sensor',
          roles: ['trigger'],
          network: { vehicle_bus: 'i_can', rx_buses: ['i_can'], state_can_id: '0x20B' },
        },
      ],
    };

    const idx = buildCatalogBusIdIndex(dualBusCatalog);
    assert.equal(idx.idsByBus.get('i_can')?.has('0x4DD'), false);
    assert.equal(idx.idsByBus.get('i_can')?.has('0x4F1'), false);
    assert.equal(idx.idsByBus.get('m_can')?.has('0x4DD'), true);
    assert.equal(idx.idsByBus.get('i_can')?.has('0x20B'), true);
    assert.equal(idx.idsByBus.get('i_can')?.has('0x39B'), true);
  });

  it('plans adaptive cluster toast messages for M-CAN only, M-CAN + I-CAN, and partial pass', () => {
    const dualCatalog: Catalog = {
      can_do_version: 'test',
      vehicles: [],
      commands: [
        ...SAMPLE_CATALOG.commands,
        {
          id: 'acu_driver_seatbelt_status',
          name: 'Driver Seatbelt',
          category: 'Safety',
          type: 'binary_sensor',
          roles: ['trigger'],
          network: { vehicle_bus: 'i_can', rx_buses: ['i_can'], state_can_id: '0x20B' },
        },
      ],
    };

    // M-CAN only match
    const mOnlyReport = evaluateBusProbeResponse(
      {
        window_ms: 5000,
        can0: { online: true, recent_frames: 100, recent_ids: ['0x448'] },
        can1: { online: true, recent_frames: 0, recent_ids: [] },
      },
      { can0: 'm_can', can1: 'none', mitm_vehicle_port: 0, phy_override: AUTO_PHY },
      dualCatalog
    );
    const mOnlyPlan = planWiringToastVerification(mOnlyReport);
    assert.equal(mOnlyPlan.shouldSend, true);
    assert.equal(mOnlyPlan.title, 'CAN Do Connected');
    assert.equal(mOnlyPlan.subtitle, 'M-CAN Verified');

    // M-CAN + I-CAN both match
    const bothReport = evaluateBusProbeResponse(
      {
        window_ms: 5000,
        can0: { online: true, recent_frames: 100, recent_ids: ['0x448'] },
        can1: { online: true, recent_frames: 60, recent_ids: ['0x20B'] },
      },
      { can0: 'm_can', can1: 'i_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY },
      dualCatalog
    );
    const bothPlan = planWiringToastVerification(bothReport);
    assert.equal(bothPlan.shouldSend, true);
    assert.equal(bothPlan.title, 'CAN Do Connected');
    assert.equal(bothPlan.subtitle, 'M-CAN & I-CAN OK');

    // M-CAN match, I-CAN silent
    const partialReport = evaluateBusProbeResponse(
      {
        window_ms: 5000,
        can0: { online: true, recent_frames: 100, recent_ids: ['0x448'] },
        can1: { online: true, recent_frames: 0, recent_ids: [] },
      },
      { can0: 'm_can', can1: 'i_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY },
      dualCatalog
    );
    const partialPlan = planWiringToastVerification(partialReport);
    assert.equal(partialPlan.shouldSend, true);
    assert.equal(partialPlan.title, 'M-CAN Verified');
    assert.equal(partialPlan.subtitle, 'Check I-CAN wiring');

    // M-CAN did not match -> do not send toast
    const failedReport = evaluateBusProbeResponse(
      {
        window_ms: 5000,
        can0: { online: true, recent_frames: 0, recent_ids: [] },
        can1: { online: true, recent_frames: 60, recent_ids: ['0x20B'] },
      },
      { can0: 'm_can', can1: 'i_can', mitm_vehicle_port: 0, phy_override: AUTO_PHY },
      dualCatalog
    );
    assert.equal(planWiringToastVerification(failedReport).shouldSend, false);
  });
});
