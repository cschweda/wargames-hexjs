/**
 * Data-driven combat: odds, CRT lookup, defense doubling, exchange losses,
 * retreat selection. Pure functions over the game.json combat config — the
 * gate mutates state, this module never does. Every rule cited here comes
 * from the spec's own transcription (validated cell-by-cell in the
 * reference against two independent printings).
 */
import type { BoardUnit, Hex } from "./types.ts";
import type { GameSpec } from "./spec.ts";

export interface CrtConfig {
  columns: string[];
  rows: Record<string, string[]>;
  results: Record<string, string>;
  cite?: string;
}

export interface CombatConfig {
  crt: CrtConfig;
  odds: {
    rounding?: "defender";
    clamp_high: [number, number];
    clamp_low: [number, number];
    cite?: string;
  };
  defense_double_terrain?: string[];
  defense_double_hexside?: { features: string[]; cite?: string };
  mandatory?: { cite?: string };
  retreat?: { distance?: number; cite?: string };
  advance?: { cite?: string };
  [key: string]: unknown;
}

/** A unit's printed combat strength (att for combat units, dfn for e.g. trains). */
export const printedStrength = (u: { att: number; dfn: number }) => Math.max(u.att, u.dfn);

/**
 * Odds column from strength totals: ratio rounded down always in the
 * defender's favor (13:4 -> 3-1, 4:13 -> 1-4), clamped to the CRT's
 * printed extremes.
 */
export function oddsColumn(
  attTotal: number,
  defTotal: number,
  cfg: CombatConfig,
): { key: string; index: number } {
  const [hiA, hiB] = cfg.odds.clamp_high;
  const [loA, loB] = cfg.odds.clamp_low;
  let a: number;
  let b: number;
  if (attTotal >= defTotal) {
    a = Math.floor(attTotal / Math.max(1, defTotal));
    b = 1;
    if (a > hiA) [a, b] = [hiA, hiB];
    if (a < 1) [a, b] = [1, 1];
  } else {
    a = 1;
    b = Math.ceil(defTotal / Math.max(1, attTotal));
    if (b > loB) [a, b] = [loA, loB];
  }
  const key = `${a}-${b}`;
  const index = cfg.crt.columns.indexOf(key);
  if (index === -1) throw new Error(`odds column '${key}' not on the CRT`);
  return { key, index };
}

/** CRT cell: die row x odds column -> result code (Ae/Ar/Ex/Dr/De...). */
export function crtLookup(cfg: CombatConfig, columnIndex: number, die: number): string {
  const row = cfg.crt.rows[String(die)];
  if (!row) throw new Error(`CRT has no row for die ${die}`);
  const cell = row[columnIndex];
  if (cell === undefined) throw new Error(`CRT row ${die} has no column ${columnIndex}`);
  return cell;
}

/**
 * Defender doubling: terrain (any defender in listed terrain) or hexside
 * (EVERY attacker attacks its adjacent defenders across a listed feature).
 * Effects are NOT cumulative — the single best benefit applies [7.4].
 */
export function defenseMultiplier(
  spec: GameSpec,
  cfg: CombatConfig,
  defenders: BoardUnit[],
  attackers: BoardUnit[],
): { mult: number; reason: string | null } {
  const terrains = cfg.defense_double_terrain ?? [];
  const allDefendersDoubled =
    defenders.length > 0 &&
    defenders.every((d) => terrains.includes(spec.hexTerrain(d.col, d.row) ?? ""));
  if (allDefendersDoubled) {
    return { mult: 2, reason: `defender doubled in ${spec.hexTerrain(defenders[0]!.col, defenders[0]!.row)}` };
  }

  const feats = cfg.defense_double_hexside?.features ?? [];
  if (feats.length && attackers.length) {
    const allAcross = attackers.every((a) =>
      defenders.every((d) => {
        if (!isAdjacent(spec, [a.col, a.row], [d.col, d.row])) return true; // non-adjacent pairs don't count
        const f = spec.sideFeatures([a.col, a.row], [d.col, d.row]);
        return feats.some((feat) => !!f[feat]);
      }),
    );
    if (allAcross) return { mult: 2, reason: `defender doubled: all attacks cross ${feats.join("/")}` };
  }
  return { mult: 1, reason: null };
}

export function isAdjacent(spec: GameSpec, a: Hex, b: Hex): boolean {
  return spec.grid.neighbors(a[0], a[1]).some(([c, r]) => c === b[0] && r === b[1]);
}

/**
 * Combat contact: adjacent AND not across a prohibited hexside — adjacency
 * across a non-bridge/ford creek is NOT contact (no ZOC, no attack).
 */
export function inContact(spec: GameSpec, a: Hex, b: Hex): boolean {
  return isAdjacent(spec, a, b) && !spec.contactProhibited(a, b);
}

/**
 * Validate a player-chosen exchange loss set [7.6 Ex]: chosen units must
 * all be eligible (participating, non-bombarding), total printed strength
 * >= the defenders' total, and carry no superfluous unit (dropping any
 * chosen unit would fall below the requirement — you lose at least that
 * much, never gratuitously more).
 */
export function validateExchangeChoice<T extends { id: string; att: number; dfn: number }>(
  chosen: T[],
  pool: T[],
  required: number,
): { ok: boolean; reason?: string } {
  const poolIds = new Set(pool.map((u) => u.id));
  for (const u of chosen) {
    if (!poolIds.has(u.id)) return { ok: false, reason: `unit ${u.id} is not an eligible exchange loss` };
  }
  const total = chosen.reduce((n, u) => n + printedStrength(u), 0);
  const poolTotal = pool.reduce((n, u) => n + printedStrength(u), 0);
  if (poolTotal <= required) {
    // everything must go
    return chosen.length === pool.length
      ? { ok: true }
      : { ok: false, reason: `all participating units are lost: pool total ${poolTotal} <= required ${required}` };
  }
  if (total < required) {
    return { ok: false, reason: `chosen printed strength ${total} is less than the defenders' ${required} [7.6]` };
  }
  for (const u of chosen) {
    if (total - printedStrength(u) >= required) {
      return { ok: false, reason: `${u.id} is superfluous — losses must not exceed the requirement needlessly` };
    }
  }
  return { ok: true };
}

/**
 * Exchange losses, engine-picked (weakest first, then id) — used when the
 * pool has no real choice or as the AI's answer.
 */
export function exchangeLosses<T extends { id: string; att: number; dfn: number }>(
  attackers: T[],
  defendersPrintedTotal: number,
): T[] {
  const sorted = [...attackers].sort(
    (a, b) => printedStrength(a) - printedStrength(b) || a.id.localeCompare(b.id),
  );
  const out: T[] = [];
  let sum = 0;
  for (const u of sorted) {
    if (sum >= defendersPrintedTotal) break;
    out.push(u);
    sum += printedStrength(u);
  }
  return out;
}

/** Per-class special movement/stacking rules (declarative, from game.json). */
export interface ClassRules {
  [cls: string]: {
    road_bound?: boolean;
    blocks_through?: boolean;
    no_stack?: boolean;
    cite?: string;
  };
}

export interface RetreatOptions {
  /** open hexes: empty or within stacking limits */
  open: string[];
  /** displacement candidates [7.8]: friendly-occupied, occupant must itself have a retreat */
  displace: string[];
}

function classRule(spec: GameSpec, u: BoardUnit, key: "road_bound" | "blocks_through" | "no_stack"): boolean {
  const rules = (spec.json.movement.class_rules ?? {}) as ClassRules;
  const cls = spec.unitClass(u.name);
  return !!(cls && rules[cls]?.[key]);
}

/** Hexes no unit may enter/pass because a blocks_through unit stands there. */
export function blockedThroughHexes(spec: GameSpec, board: BoardUnit[], except?: string): Set<string> {
  const out = new Set<string>();
  for (const u of board) {
    if (u.id !== except && classRule(spec, u, "blocks_through")) {
      out.add(spec.hexKey(u.col, u.row));
    }
  }
  return out;
}

export const isRoadBound = (spec: GameSpec, u: BoardUnit) => classRule(spec, u, "road_bound");
export const isNoStack = (spec: GameSpec, u: BoardUnit) => classRule(spec, u, "no_stack");

/** Does the a-b hexside carry a road or trail (for road-bound units)? */
export function roadOrTrailSide(spec: GameSpec, a: Hex, b: Hex): boolean {
  const f = spec.sideFeatures(a, b);
  return !!f.road || !!f.trail;
}

/**
 * Retreat options for one unit [7.71/7.72/7.8]: one hex, out of ALL enemy
 * ZOCs, never into prohibited hexes or across prohibited hexsides, never
 * onto enemies; onto friendlies within stacking limits (open) — or, ONLY
 * when no open hex exists, onto a full friendly stack whose occupant can
 * itself retreat (displacement, chains allowed). Road-bound units (the
 * Train) may only retreat across road/trail hexsides [18.23]. The owner
 * chooses among options; empty options = eliminated.
 */
export function retreatOptions(
  spec: GameSpec,
  unit: BoardUnit,
  board: BoardUnit[],
  visited: Set<string> = new Set(),
): RetreatOptions {
  const enemy = spec.enemy(unit.side);
  const others = board.filter((u) => u.id !== unit.id);
  const ezoc = spec.zocHexes(others, enemy);
  const blocked = blockedThroughHexes(spec, others, unit.id);
  const occupied = new Map<string, BoardUnit[]>();
  for (const u of others) {
    const k = spec.hexKey(u.col, u.row);
    if (!occupied.has(k)) occupied.set(k, []);
    occupied.get(k)!.push(u);
  }
  const roadBound = isRoadBound(spec, unit);
  const legalSide = (nb: Hex) =>
    spec.onMap(nb[0], nb[1]) &&
    !spec.hexsideProhibited([unit.col, unit.row], nb) &&
    (!roadBound || roadOrTrailSide(spec, [unit.col, unit.row], nb)) &&
    !ezoc.has(spec.hexKey(nb[0], nb[1])) &&
    !blocked.has(spec.hexKey(nb[0], nb[1]));

  const open: string[] = [];
  const displaceable: string[] = [];
  for (const nb of spec.grid.neighbors(unit.col, unit.row)) {
    if (!legalSide(nb)) continue;
    const key = spec.hexKey(nb[0], nb[1]);
    const here = occupied.get(key) ?? [];
    if (here.some((u) => u.side !== unit.side)) continue;
    if (here.some((u) => classRule(spec, u, "no_stack"))) continue;
    if (isNoStack(spec, unit) && here.length > 0) continue;
    if (here.length === 0 || spec.stackOk(unit, nb, others)) {
      open.push(key);
    } else if (!visited.has(key)) {
      // full stack: displacement candidate if some occupant can itself retreat
      const canChain = here.some((occ) => {
        const sub = retreatOptions(spec, occ, others, new Set([...visited, key]));
        return sub.open.length > 0 || sub.displace.length > 0;
      });
      if (canChain) displaceable.push(key);
    }
  }
  open.sort();
  displaceable.sort();
  // displacement only when no other path exists [7.8]
  return { open, displace: open.length ? [] : displaceable };
}

/** Legacy deterministic pick (AI fallback / forced cases): lowest open hex. */
export function pickRetreatHex(spec: GameSpec, unit: BoardUnit, board: BoardUnit[]): Hex | null {
  const { open, displace } = retreatOptions(spec, unit, board);
  const key = open[0] ?? displace[0];
  return key ? spec.grid.parseHexnum(key) : null;
}
