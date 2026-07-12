/**
 * Unit facing: discrete-orientation math for games whose counters face a
 * hexside or hexspine. A FacingConfig mirrors the game.json `facing` shape
 * (Tobruk: count 6, step_deg 60, offset_deg 30 — pointy-top hexside facings).
 *
 * Facing index i points at bearing offset_deg + i * step_deg, where bearings
 * are screen-space: 0 degrees = up/north, clockwise positive (y grows down).
 */

export interface FacingConfig {
  count: number;
  step_deg: number;
  offset_deg?: number;
}

const posMod = (n: number, m: number) => ((n % m) + m) % m;

/** Wrap a facing index (negatives included) into 0..count-1. */
export function normalizeFacing(cfg: FacingConfig, facing: number): number {
  return posMod(facing, cfg.count);
}

/** Screen bearing of a facing index, in [0, 360). */
export function facingToDeg(cfg: FacingConfig, facing: number): number {
  return posMod((cfg.offset_deg ?? 0) + normalizeFacing(cfg, facing) * cfg.step_deg, 360);
}

/**
 * Minimal signed pivot from one facing to another: positive clockwise,
 * negative counter-clockwise (from 0 to 5 with count 6 = -1). An exact
 * half-turn pivots positive (+count/2).
 */
export function pivotSteps(cfg: FacingConfig, from: number, to: number): number {
  const d = posMod(to - from, cfg.count);
  return d > cfg.count / 2 ? d - cfg.count : d;
}

/** Screen-space bearing in degrees: 0 = up/north, clockwise positive. */
const bearingDeg = (from: [number, number], to: [number, number]): number =>
  posMod((Math.atan2(to[0] - from[0], from[1] - to[1]) * 180) / Math.PI, 360);

/**
 * The facing index whose angle is nearest the bearing of the step from
 * `from` to `to` (both in grid col/row coordinates). Ties break toward
 * the lower index.
 */
export function facingOfStep(
  grid: { hexToPixel(c: number, r: number): [number, number] },
  cfg: FacingConfig,
  from: [number, number],
  to: [number, number],
): number {
  const bearing = bearingDeg(grid.hexToPixel(from[0], from[1]), grid.hexToPixel(to[0], to[1]));
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < cfg.count; i++) {
    const d = posMod(bearing - facingToDeg(cfg, i), 360);
    const diff = Math.min(d, 360 - d);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}
