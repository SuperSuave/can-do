import { CanTopologyConfig } from '../types/settings';
import { isMitmEligible } from './busTopology';

export interface OnboardingRelayHintInput {
  topology: CanTopologyConfig;
  pairedCount?: number;
  discoveredCount?: number;
}

export interface OnboardingRelayHint {
  title: string;
  body: string;
  liveStatus: string | null;
}

/**
 * Pure copy helper for the Step 2 (CAN Bus Wiring) BLE relay callout in onboarding.
 * Adapts to whether both local ports are dedicated to an inline MITM bridge and
 * surfaces a passive hint if the primary S3 already sees paired or nearby relays.
 */
export function getOnboardingRelayHint({
  topology,
  pairedCount = 0,
  discoveredCount = 0,
}: OnboardingRelayHintInput): OnboardingRelayHint {
  const mitm = isMitmEligible(topology);

  const title = mitm
    ? 'Need a 3rd bus alongside your in-line bridge?'
    : 'Need more than two CAN buses?';

  const body = mitm
    ? 'Both local ports are dedicated to the bridge. Add an optional CAN Do BLE relay anytime for I-CAN (remote climate and charging), D-CAN, or CAN FD buses—power one on nearby to auto-discover or manage it in Settings → Vehicle & Wiring.'
    : 'Add extra buses (such as I-CAN, D-CAN, or CAN FD) anytime with an optional CAN Do BLE relay. Power one on nearby to auto-discover, or manage relays in Settings → Vehicle & Wiring.';

  let liveStatus: string | null = null;
  if (discoveredCount > 0 && pairedCount > 0) {
    liveStatus = `${pairedCount} paired ${pairedCount === 1 ? 'relay' : 'relays'} and ${discoveredCount} nearby unpaired ${discoveredCount === 1 ? 'relay' : 'relays'} detected—pair or assign buses right after setup.`;
  } else if (discoveredCount > 0) {
    liveStatus = `${discoveredCount} nearby ${discoveredCount === 1 ? 'relay' : 'relays'} detected—you can pair it right after finishing setup.`;
  } else if (pairedCount > 0) {
    liveStatus = `${pairedCount} ${pairedCount === 1 ? 'relay' : 'relays'} already paired—manage bus assignments in Settings → Vehicle & Wiring.`;
  }

  return { title, body, liveStatus };
}
