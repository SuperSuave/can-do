/**
 * Driving-safe command rules shared by the web dashboard and the mobile companion.
 *
 * While the car is in Drive or Reverse, or moving at or above walking speed,
 * commands that can unlock or open the car are blocked. Locking, closing, and
 * stopping actions stay allowed.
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
  return isDrivingUnsafe(ctx) ? 'Driving · unlock & open controls limited' : null;
}

function isClosingCommand(command: string): boolean {
  const c = command.trim().toLowerCase();
  return c.includes('clos') || c.includes('shut');
}

function isClimateStopCommand(command: string): boolean {
  const c = command.trim().toLowerCase();
  return c.includes('stop') || /\boff\b/.test(c);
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
    case 'door_locks':
    case 'telematics_remote_door_locks':
      return cmd.toLowerCase().includes('unlock') ? 'Unlock is disabled while driving' : null;

    case 'front_windows':
    case 'driver_window':
    case 'passenger_window':
      return isClosingCommand(cmd) ? null : 'Windows cannot open while driving';

    case 'sunroof':
      return isClosingCommand(cmd) ? null : 'Sunroof cannot open while driving';

    case 'sunroof_blind':
      return null;

    case 'trunk':
      return 'Liftgate is disabled while driving';

    case 'hood':
      return isClosingCommand(cmd) ? null : 'Hood cannot open while driving';

    case 'charge_port_door':
      return isClosingCommand(cmd) ? null : 'Charge port cannot open while driving';

    case 'remote_climate_tmu':
      return isClimateStopCommand(cmd) ? null : 'Remote climate cannot start while driving';

    case 'remote_charging_tmu':
      return isClimateStopCommand(cmd) ? null : 'Charging cannot start while driving';

    default:
      return null;
  }
}
