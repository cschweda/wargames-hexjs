/**
 * Line of sight for artillery bombardment [8.3]: traced center-to-center,
 * blocked by intervening blocking terrain. The target's and firer's own
 * hexes never block [8.34]; units never block [8.35]; an LOS running
 * along a hexside is blocked only if BOTH adjacent hexes block [8.32].
 *
 * Implementation: sample the center-to-center segment finely; each sample
 * resolves to its nearest hex center. A sample nearly equidistant between
 * two centers lies on a hexside — those contribute (a,b) PAIRS judged by
 * the both-block rule; unambiguous samples contribute single hexes.
 */
import type { GameSpec } from "./spec.ts";
import type { Hex } from "./types.ts";

export interface LosTrace {
  /** unambiguous intervening hexes (endpoints excluded) */
  through: string[];
  /** hexside-congruent segments as [a, b] hexnum pairs */
  pairs: Array<[string, string]>;
}

export function traceLos(spec: GameSpec, from: Hex, to: Hex): LosTrace {
  const grid = spec.grid;
  const [x0, y0] = grid.hexToPixel(from[0], from[1]);
  const [x1, y1] = grid.hexToPixel(to[0], to[1]);
  const fromKey = spec.hexKey(from[0], from[1]);
  const toKey = spec.hexKey(to[0], to[1]);
  const congruentEps = 0.09 * Math.min(grid.dx, grid.dy);
  const steps = Math.max(24, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (Math.min(grid.dx, grid.dy) / 5)));

  const through = new Set<string>();
  const pairs = new Set<string>();
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const px = x0 + (x1 - x0) * t;
    const py = y0 + (y1 - y0) * t;
    const [c, r] = grid.pixelToHex(px, py);
    // nearest + second-nearest center among the hex and its neighbors
    let best: { key: string; d: number } | null = null;
    let second: { key: string; d: number } | null = null;
    for (const [nc, nr] of [[c, r] as Hex, ...grid.neighbors(c, r)]) {
      const [hx, hy] = grid.hexToPixel(nc, nr);
      const d = Math.hypot(hx - px, hy - py);
      const entry = { key: spec.hexKey(nc, nr), d };
      if (!best || d < best.d) {
        second = best;
        best = entry;
      } else if (!second || d < second.d) {
        second = entry;
      }
    }
    if (!best) continue;
    if (second && Math.abs(second.d - best.d) < congruentEps) {
      const [a, b] = [best.key, second.key].sort();
      if (a !== fromKey && a !== toKey && b !== fromKey && b !== toKey) {
        pairs.add(`${a}|${b}`);
      }
      continue;
    }
    if (best.key !== fromKey && best.key !== toKey) through.add(best.key);
  }
  return {
    through: [...through],
    pairs: [...pairs].map((p) => p.split("|") as [string, string]),
  };
}

/** Is the LOS clear of `blockingTerrain` per [8.3x]? */
export function losClear(spec: GameSpec, from: Hex, to: Hex, blockingTerrain: string[]): boolean {
  const blocks = (key: string) => {
    const [c, r] = spec.grid.parseHexnum(key);
    return blockingTerrain.includes(spec.hexTerrain(c, r) ?? "");
  };
  const { through, pairs } = traceLos(spec, from, to);
  if (through.some(blocks)) return false;
  return !pairs.some(([a, b]) => blocks(a) && blocks(b)); // [8.32]
}

/**
 * Does the LOS cross any of the given hexside features (ford/bridge/creek)
 * or an impassable hex? Used for the solely-bombarded defender doubling.
 */
export function losCrossesFeatureOrImpassable(
  spec: GameSpec,
  from: Hex,
  to: Hex,
  features: string[],
): boolean {
  const { through, pairs } = traceLos(spec, from, to);
  for (const key of through) {
    const [c, r] = spec.grid.parseHexnum(key);
    if (!spec.onMap(c, r)) return true; // impassable hex on the line
  }
  for (const [a, b] of pairs) {
    const f = spec.sideFeatures(spec.grid.parseHexnum(a), spec.grid.parseHexnum(b));
    if (features.some((feat) => !!f[feat])) return true;
  }
  // segments that cross a hexside transversally: consecutive through-hexes
  // that are adjacent — check the feature on their shared side
  for (let i = 0; i < through.length; i++) {
    for (let j = i + 1; j < through.length; j++) {
      const a = spec.grid.parseHexnum(through[i]!);
      const b = spec.grid.parseHexnum(through[j]!);
      if (spec.grid.neighbors(a[0], a[1]).some(([c, r]) => c === b[0] && r === b[1])) {
        const f = spec.sideFeatures(a, b);
        if (features.some((feat) => !!f[feat])) return true;
      }
    }
  }
  return false;
}
