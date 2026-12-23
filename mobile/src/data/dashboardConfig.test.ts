import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCanTopology } from '@frontend/types/settings';
import { getCommandAvailability } from '@frontend/utils/busTopology';
import type { CatalogSummaryEntity } from '../ble/protocol';
import { DASHBOARD_SYNC_ENTITY_IDS, buildCatalogFromSummary } from './dashboardConfig';

const SUMMARY: CatalogSummaryEntity[] = [
  {
    id: 'remote_climate_tmu',
    name: 'Remote Climate',
    category: 'Climate',
    domain: 'switch',
    controllable: true,
    options: ['Remote Climate On', 'Remote Climate Off'],
    rx_buses: ['i_can'],
    tx_buses: ['i_can'],
  },
  {
    id: 'sunroof',
    name: 'Sunroof',
    category: 'Body',
    domain: 'cover',
    controllable: true,
    rx_buses: ['m_can'],
    tx_buses: ['m_can'],
    requires_feature: 'sunroof',
  },
  {
    id: 'door_locks',
    name: 'Door Locks',
    category: 'Security',
    domain: 'lock',
    controllable: true,
  },
];

test('dashboard sync list includes the EV plug-state entity', () => {
  assert.ok(DASHBOARD_SYNC_ENTITY_IDS.includes('ev_charge_cable_connected'));
  assert.ok(DASHBOARD_SYNC_ENTITY_IDS.includes('cond_charging'));
});

test('buildCatalogFromSummary maps bus and feature metadata from newer firmware', () => {
  const catalog = buildCatalogFromSummary('2026.12.22-r001', [], SUMMARY);
  const climate = catalog.commands.find((c) => c.id === 'remote_climate_tmu');
  assert.ok(climate);
  assert.deepEqual(climate.network?.rx_buses, ['i_can']);
  assert.deepEqual(climate.network?.tx_buses, ['i_can']);
  assert.equal(climate.requires_feature, undefined);

  const sunroof = catalog.commands.find((c) => c.id === 'sunroof');
  assert.ok(sunroof);
  assert.deepEqual(sunroof.network?.tx_buses, ['m_can']);
  assert.equal(sunroof.requires_feature, 'sunroof');

  // Older firmware / summary entries without bus data keep the old shape.
  const locks = catalog.commands.find((c) => c.id === 'door_locks');
  assert.ok(locks);
  assert.equal(locks.network, undefined);
  assert.deepEqual(locks.roles, ['action', 'trigger']);
  assert.deepEqual(locks.options, []);
});

test('summary bus metadata grays out controls when the needed CAN bus is not wired', () => {
  const catalog = buildCatalogFromSummary('v', [], SUMMARY);
  const climate = catalog.commands.find((c) => c.id === 'remote_climate_tmu');
  assert.ok(climate);

  const mCanOnly = normalizeCanTopology({ can0: 'm_can', can1: 'none' });
  const unavailable = getCommandAvailability(climate, mCanOnly, false, new Set());
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.txAvailable, false);
  assert.match(unavailable.dimmedReason ?? '', /I-CAN/);

  const withICan = normalizeCanTopology({ can0: 'm_can', can1: 'i_can' });
  const available = getCommandAvailability(climate, withICan, false, new Set());
  assert.equal(available.available, true);
  assert.equal(available.txAvailable, true);
  assert.equal(available.matchedTxBus, 'i_can');
});

test('summary feature metadata grays out controls when the vehicle lacks the feature', () => {
  const catalog = buildCatalogFromSummary('v', [], SUMMARY);
  const sunroof = catalog.commands.find((c) => c.id === 'sunroof');
  assert.ok(sunroof);
  const topology = normalizeCanTopology({ can0: 'm_can', can1: 'none' });

  const withoutFeature = getCommandAvailability(sunroof, topology, false, new Set(['heated_seats']));
  assert.equal(withoutFeature.available, false);
  assert.equal(withoutFeature.txDimmedReason, 'Needs Sunroof');
  assert.equal(withoutFeature.reasonKind, 'feature');

  const withFeature = getCommandAvailability(sunroof, topology, false, new Set(['sunroof']));
  assert.equal(withFeature.available, true);
});

test('buildCatalogFromSummary ignores invalid bus names and deduplicates', () => {
  const catalog = buildCatalogFromSummary(
    'v',
    [],
    [
      {
        id: 'mixed',
        name: 'Mixed',
        category: 'Test',
        domain: 'switch',
        controllable: true,
        rx_buses: ['M_CAN', 'bogus', 'm_can', 'b_can'],
        tx_buses: [],
      },
    ]
  );
  const cmd = catalog.commands[0];
  assert.deepEqual(cmd.network, { rx_buses: ['m_can', 'b_can'] });
});
