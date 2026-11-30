import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTrimFeedbackIssueUrl,
  buildVehicleWithOverrides,
  formatFeatureLabel,
  formatVehicleTrimDisplayName,
  getAllCatalogVehicleFeatures,
  getEffectiveFeatureDiff,
  resolveEffectiveVehicleFeatures,
  toggleFeatureOverride,
} from './featureOverrides.ts';
import type { Catalog, Vehicle } from '../types/catalog.ts';

const SAMPLE_VEHICLE: Vehicle = {
  id: 'ev6_wind',
  name: 'Kia EV6 Wind',
  make: 'Kia',
  model: 'EV6',
  trim: 'Wind',
  region: 'na',
  family: 'egmp',
  features: ['heated_seats', 'ventilated_seats', 'heated_wheel', 'power_tailgate'],
};

describe('featureOverrides resolver and feedback generator', () => {
  it('resolves effective vehicle features as (trim.features ∪ add) \\ remove', () => {
    const resolved = resolveEffectiveVehicleFeatures(SAMPLE_VEHICLE, {
      add: ['camera_360', 'sunroof'],
      remove: ['ventilated_seats'],
    });

    assert.equal(resolved.has('heated_seats'), true);
    assert.equal(resolved.has('camera_360'), true);
    assert.equal(resolved.has('sunroof'), true);
    assert.equal(resolved.has('ventilated_seats'), false);
    assert.equal(resolved.has('power_tailgate'), true);
  });

  it('keeps overrides minimal when toggling features on and off against trim defaults', () => {
    // Adding a non-default feature puts it into `add`
    let overrides = toggleFeatureOverride(SAMPLE_VEHICLE, undefined, 'camera_360', true);
    assert.deepEqual(overrides, { add: ['camera_360'], remove: [] });

    // Turning that added feature back off clears it completely
    overrides = toggleFeatureOverride(SAMPLE_VEHICLE, overrides, 'camera_360', false);
    assert.deepEqual(overrides, { add: [], remove: [] });

    // Removing a trim-default feature puts it into `remove`
    overrides = toggleFeatureOverride(SAMPLE_VEHICLE, overrides, 'power_tailgate', false);
    assert.deepEqual(overrides, { add: [], remove: ['power_tailgate'] });

    // Re-enabling a trim-default feature clears it from `remove`
    overrides = toggleFeatureOverride(SAMPLE_VEHICLE, overrides, 'power_tailgate', true);
    assert.deepEqual(overrides, { add: [], remove: [] });
  });

  it('computes accurate diff tokens and ignores no-op overrides', () => {
    const diff = getEffectiveFeatureDiff(SAMPLE_VEHICLE, {
      add: ['heated_seats', 'camera_360'], // heated_seats already in base -> ignored
      remove: ['sunroof', 'power_tailgate'], // sunroof not in base -> ignored
    });

    assert.equal(diff.hasChanges, true);
    assert.deepEqual(diff.added, ['camera_360']);
    assert.deepEqual(diff.removed, ['power_tailgate']);
    assert.deepEqual(diff.tokens, ['+360 Camera', '-Power Tailgate']);
    assert.equal(diff.summaryText, '+360 Camera, -Power Tailgate');
  });

  it('builds a pre-filled GitHub Issue URL with vehicle ID, region, and feature diff', () => {
    const overrides = { add: ['camera_360'], remove: ['heated_wheel'] };
    const { title, body, url } = buildTrimFeedbackIssueUrl(
      SAMPLE_VEHICLE,
      overrides,
      '2026.9.6',
      { owner: 'myorg', repo: 'can-do', branch: 'main', filePath: 'catalog/can_do_catalog.json' }
    );

    assert.equal(formatVehicleTrimDisplayName(SAMPLE_VEHICLE), 'Kia EV6 Wind (NA)');
    assert.match(title, /Kia EV6 Wind \(NA\)/);
    assert.match(title, /\+360 Camera/);
    assert.match(body, /`ev6_wind`/);
    assert.match(body, /`na`/);
    assert.match(body, /`\+camera_360`/);
    assert.match(body, /`-heated_wheel`/);
    assert.match(url, /^https:\/\/github\.com\/myorg\/can-do\/issues\/new\?title=/);

    const updatedVehicle = buildVehicleWithOverrides(SAMPLE_VEHICLE, overrides);
    assert.equal(updatedVehicle.features.includes('camera_360'), true);
    assert.equal(updatedVehicle.features.includes('heated_wheel'), false);
  });

  it('discovers all catalog features from vehicles, commands, options, and overrides', () => {
    const catalog: Catalog = {
      can_do_version: '2026.9.6',
      vehicles: [SAMPLE_VEHICLE],
      commands: [
        {
          id: 'cmd_test',
          name: 'Test',
          category: 'body',
          roles: ['action'],
          requires_feature: 'hud',
          options: [{ label: 'Opt', requires_feature: 'v2l' }],
        },
      ],
    };

    const features = getAllCatalogVehicleFeatures(catalog, { add: ['custom_optic'], remove: [] });
    const ids = features.map(f => f.id);
    assert.equal(ids.includes('hud'), true);
    assert.equal(ids.includes('v2l'), true);
    assert.equal(ids.includes('custom_optic'), true);
    assert.equal(formatFeatureLabel('custom_optic'), 'Custom Optic');
  });
});
