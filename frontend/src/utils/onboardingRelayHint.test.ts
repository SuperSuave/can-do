import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCanTopology } from '../types/settings';
import { getOnboardingRelayHint } from './onboardingRelayHint';

test('returns standard multi-bus hint when local ports are on different buses', () => {
  const hint = getOnboardingRelayHint({
    topology: normalizeCanTopology({ can0: 'm_can', can1: 'i_can', mitm_vehicle_port: 0 }),
  });

  assert.equal(hint.title, 'Need more than two CAN buses?');
  assert.match(hint.body, /Settings → Vehicle & Wiring/);
  assert.equal(hint.liveStatus, null);
});

test('returns MITM-specific 3rd bus hint when both local ports share a bus', () => {
  const hint = getOnboardingRelayHint({
    topology: normalizeCanTopology({ can0: 'm_can', can1: 'm_can', mitm_vehicle_port: 0 }),
  });

  assert.equal(hint.title, 'Need a 3rd bus alongside your in-line bridge?');
  assert.match(hint.body, /I-CAN/);
  assert.match(hint.body, /Both local ports are dedicated to the bridge/);
  assert.equal(hint.liveStatus, null);
});

test('surfaces passive live status for nearby discovered or paired relays', () => {
  const discovered = getOnboardingRelayHint({
    topology: normalizeCanTopology({ can0: 'm_can', can1: 'm_can', mitm_vehicle_port: 0 }),
    discoveredCount: 1,
  });
  assert.equal(
    discovered.liveStatus,
    '1 nearby relay detected—you can pair it right after finishing setup.'
  );

  const paired = getOnboardingRelayHint({
    topology: normalizeCanTopology({ can0: 'm_can', can1: 'i_can', mitm_vehicle_port: 0 }),
    pairedCount: 2,
  });
  assert.equal(
    paired.liveStatus,
    '2 relays already paired—manage bus assignments in Settings → Vehicle & Wiring.'
  );

  const both = getOnboardingRelayHint({
    topology: normalizeCanTopology({ can0: 'm_can', can1: 'i_can', mitm_vehicle_port: 0 }),
    pairedCount: 1,
    discoveredCount: 2,
  });
  assert.equal(
    both.liveStatus,
    '1 paired relay and 2 nearby unpaired relays detected—pair or assign buses right after setup.'
  );
});
