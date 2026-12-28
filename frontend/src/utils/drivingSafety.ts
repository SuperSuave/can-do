/**
 * Driving-safe command rules shared by the web dashboard and the mobile companion.
 *
 * While the car is in Drive or Reverse, or moving at or above walking speed,
 * opening the tailgate or charge port is blocked. Closing actions and all
 * other controls (including sunroof, windows, and door locks) stay allowed.
 */

export type DrivingGear = 'P' | 'R' | 'N' | 'D';

export interface DrivingContext {
  gear: DrivingGear | string;
  speedKph: number;
  ignitionOn?: boolean;
}

export const WALKING_SPEED_KPH = 5;

export function isDrivingUnsafe(ctx: DrivingContext | null | undefined): boolean {
  if (!ctx) return false;
  const gear = String(ctx.gear ?? '').toUpperCase();
  if (gear === 'D' || gear === 'R') return true;
  return Number.isFinite(ctx.speedKph) && ctx.speedKph >= WALKING_SPEED_KPH;
}

export function drivingSafetyLabel(ctx: DrivingContext | null | undefined): string | null {
  return isDrivingUnsafe(ctx) ? 'Driving · tailgate & charge port opening disabled' : null;
}

function isClosingCommand(command: string): boolean {
  const c = command.trim().toLowerCase();
  return c.includes('clos') || c.includes('shut');
}

/**
 * Returns a short user-facing reason when this command must be blocked while
 * the car is moving, or null when the command is allowed.
 */
export function getDrivingBlockReason(
  entity: string,
  command: string,
  ctx: DrivingContext | null | undefined
): string | null {
  if (!isDrivingUnsafe(ctx)) return null;
  const ent = (entity || '').trim();
  const cmd = command || '';

  switch (ent) {
    case 'trunk':
      return isClosingCommand(cmd) ? null : 'Tailgate cannot open while driving';

    case 'charge_port_door':
      return isClosingCommand(cmd) ? null : 'Charge port cannot open while driving';

    default:
      return null;
  }
}
