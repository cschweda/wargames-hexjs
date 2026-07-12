/**
 * Spec-driven legal-destination solver: Dijkstra over GameSpec.moveCost with
 * the ZOC semantics the spec declares. Friendly hexes are pathable but not
 * endable (unless a stacking spec allows); enemy hexes block.
 *
 * Not yet ported from the reference: the Afrika-Korps extended semantics
 * (dual road budget, stop terrain, once-per-turn non-road escarpment moves,
 * per-unit same-first-step ZOC). The spec fields exist in types.ts; this
 * solver covers the local.js/B&G feature set plus caps and stacking.
 */
import type { BoardUnit, Destination, Hex } from "./types.ts";
import type { GameSpec } from "./spec.ts";

const EPS = 1e-9;

export interface MoveOptions {
  /** hexes no unit may enter or pass (e.g. a Train stands there [18.21]) */
  blockedHexes?: Set<string>;
  /** every step must cross a road/trail hexside (the Train [18.23]) */
  roadBound?: boolean;
  /** this unit may never end stacked (the Train [18.22]) */
  noStack?: boolean;
}

export function legalDestinations(
  spec: GameSpec,
  unit: BoardUnit,
  ma: number,
  board: BoardUnit[],
  options: MoveOptions = {},
): Map<string, Destination> {
  if (spec.usesExtendedMovement) {
    return legalDestinationsExtended(spec, unit, ma, board, options);
  }
  const enemy = spec.enemy(unit.side);
  const epos = new Set<string>();
  const fpos = new Set<string>();
  for (const u of board) {
    if (u.id === unit.id) continue;
    (u.side === enemy ? epos : fpos).add(spec.hexKey(u.col, u.row));
  }
  const blocked = options.blockedHexes ?? new Set<string>();

  const ezoc = spec.zocHexes(board, enemy);
  const startKey = spec.hexKey(unit.col, unit.row);
  const out = new Map<string, Destination>();
  if (spec.zoc.locked_at_start && ezoc.has(startKey)) return out;

  const stopOnEnter = !!spec.zoc.stop_on_enter;
  const enterEnemy = !!spec.movement.enter_enemy_hex;

  const best = new Map<string, Destination>([
    [startKey, { col: unit.col, row: unit.row, cost: 0 }],
  ]);
  // simple array-scan priority queue: boards are hundreds of hexes, not millions
  const pq: Array<[number, number, number]> = [[0, unit.col, unit.row]];
  while (pq.length) {
    let bi = 0;
    for (let i = 1; i < pq.length; i++) if (pq[i]![0] < pq[bi]![0]) bi = i;
    const [cost, cc, cr] = pq.splice(bi, 1)[0]!;
    const ck = spec.hexKey(cc, cr);
    if (cost > (best.get(ck)?.cost ?? Infinity) + EPS) continue;
    // movement ends on entering enemy ZOC: the hex is reachable, never exited
    if (ck !== startKey && ezoc.has(ck) && stopOnEnter) continue;
    for (const [nc, nr] of spec.grid.neighbors(cc, cr)) {
      const nk = spec.hexKey(nc, nr);
      if (epos.has(nk) && !enterEnemy) continue;
      if (blocked.has(nk)) continue;
      if (options.roadBound) {
        const f = spec.sideFeatures([cc, cr], [nc, nr]);
        if (!f.road && !f.trail) continue;
      }
      if (options.noStack && fpos.has(nk)) continue; // may not even pass through [18.22]
      const step = spec.moveCost([cc, cr], [nc, nr]);
      if (step === null) continue;
      const total = cost + step;
      if (total > ma + EPS) continue;
      if (total < (best.get(nk)?.cost ?? Infinity) - EPS) {
        best.set(nk, { col: nc, row: nr, cost: total });
        pq.push([total, nc, nr]);
      }
    }
  }

  for (const [k, v] of best) {
    if (k === startKey) continue;
    if (epos.has(k)) continue;
    if (fpos.has(k) && (options.noStack || !spec.stackOk(unit, [v.col, v.row], board))) continue;
    out.set(k, v);
  }
  return out;
}

// ------------------------------------------------------------------ extended
// Port of the reference _legal_destinations_ext (Afrika Korps rules 17/18):
// dual budget (normal MA + road bonus) as a Pareto frontier, stop terrain,
// ONE non-road move on-or-off a road stop-terrain hex per turn, multi-road
// through-pair whitelists, class-aware enemy hexes (supply/HQ never block;
// AV'd units may be crossed but not ended on), per-unit same-first-step ZOC,
// supply units barred from entering enemy ZOC.

interface StepCheck {
  ok: boolean;
  roadSide: boolean;
  nonroad: boolean;
  terminal: boolean;
}

function stepCheck(
  spec: GameSpec,
  cur: Hex,
  nb: Hex,
  prev: Hex | null,
  cameByRoad: boolean,
  nonroadUsed: boolean,
): StepCheck {
  const roads = spec.hexRoadSides();
  const curKey = `${cur[0]},${cur[1]}`;
  let roadSide = roads.get(curKey)?.has(`${nb[0]},${nb[1]}`) ?? false;
  const nbStop = spec.terrainStop.has(spec.hexTerrain(nb[0], nb[1]) ?? "");
  const curRoadStop =
    spec.terrainStop.has(spec.hexTerrain(cur[0], cur[1]) ?? "") && (roads.get(curKey)?.size ?? 0) > 0;
  const nbRoadStop = nbStop && (roads.get(`${nb[0]},${nb[1]}`)?.size ?? 0) > 0;
  // 17.3/17.32: in a multi-road hex, free road through-traffic only along the
  // same road — whitelisted (entry, exit) pairs; other exits are non-road
  if (roadSide && curRoadStop && cameByRoad && prev) {
    const pairs = spec.roadPairs.get(spec.hexKey(cur[0], cur[1]));
    if (pairs) {
      const key = [`${prev[0]},${prev[1]}`, `${nb[0]},${nb[1]}`].sort().join("|");
      if (!pairs.has(key)) roadSide = false;
    }
  }
  let nonroad = nonroadUsed;
  if (!roadSide && (curRoadStop || nbRoadStop)) {
    // 18.41/18.42/18.5: ONE non-road move on-or-off road stop-terrain per turn
    if (nonroadUsed) return { ok: false, roadSide, nonroad, terminal: false };
    nonroad = true;
  }
  // entering plain stop-terrain ends movement (18.1/18.3); road stop-terrain
  // never auto-stops (road exits free, non-road exits flag-limited)
  const terminal = nbStop && !nbRoadStop;
  return { ok: true, roadSide, nonroad, terminal };
}

function legalDestinationsExtended(
  spec: GameSpec,
  unit: BoardUnit,
  ma: number,
  board: BoardUnit[],
  options: MoveOptions = {},
): Map<string, Destination> {
  const enemy = spec.enemy(unit.side);
  const others = board.filter((u) => u.id !== unit.id);
  const fpos = new Set(
    others.filter((u) => u.side !== enemy).map((u) => spec.hexKey(u.col, u.row)),
  );
  const blocked = options.blockedHexes ?? new Set<string>();

  // class-aware enemy hexes (AK 5.4/9.1/15.22/22.3)
  const enemyByHex = new Map<string, BoardUnit[]>();
  for (const u of others) {
    if (u.side !== enemy) continue;
    const k = spec.hexKey(u.col, u.row);
    if (!enemyByHex.has(k)) enemyByHex.set(k, []);
    enemyByHex.get(k)!.push(u);
  }
  const transparent = (u: BoardUnit) =>
    spec.enemyPassClasses.has(spec.unitClass(u.name) ?? "") ||
    !!(u as { zoc_negated?: boolean }).zoc_negated;
  let eblock: Set<string>;
  let epass: Set<string>;
  let enoEnd: Set<string>;
  if (spec.enemyPassClasses.size) {
    eblock = new Set(
      [...enemyByHex.entries()].filter(([, us]) => us.some((u) => !transparent(u))).map(([k]) => k),
    );
    epass = new Set([...enemyByHex.keys()].filter((k) => !eblock.has(k)));
    enoEnd = new Set(
      [...epass].filter((k) =>
        enemyByHex.get(k)!.some((u) => !!(u as { zoc_negated?: boolean }).zoc_negated),
      ),
    );
  } else if (spec.movement.enter_enemy_hex) {
    eblock = new Set();
    epass = new Set(enemyByHex.keys());
    enoEnd = new Set(enemyByHex.keys()); // enterable, never endable (legacy bool)
  } else {
    eblock = new Set(enemyByHex.keys());
    epass = new Set();
    enoEnd = new Set();
  }

  const canEnd = (key: string, h: Hex): boolean => {
    if (eblock.has(key) || enoEnd.has(key)) return false;
    if (epass.has(key) && !spec.enemyPassClasses.size) return false;
    if (fpos.has(key) && (options.noStack || !spec.stackOk(unit, h, others))) return false;
    return true;
  };

  const ezoc = spec.zocHexes(others, enemy);
  const startKey = spec.hexKey(unit.col, unit.row);
  const out = new Map<string, Destination>();
  if (spec.zoc.locked_at_start && ezoc.has(startKey)) return out;
  const stopOnEnter = !!spec.zoc.stop_on_enter;
  const supplyNoZoc =
    !!spec.zoc.supply_no_enter && spec.unitClass(unit.name) === "supply";
  // 8.3: a unit starting in ZOC may not step into another hex covered by the
  // ZOC of ANY unit already covering its start hex
  const bannedFirst = new Set<string>();
  if (spec.zoc.same_unit_first_step && ezoc.has(startKey)) {
    for (const zset of spec.zocByUnit(others, enemy).values()) {
      if (zset.has(startKey)) for (const k of zset) bannedFirst.add(k);
    }
  }
  const roadMp = spec.roadBonus ? spec.roadBonus.mp : 0;

  // state: hex + nonroadUsed + entry (prev hex, tracked only inside
  // multi-road exception hexes) -> Pareto frontier of (normal, road) spent
  const entryKey = (h: Hex, prev: Hex | null) =>
    spec.roadPairs.has(spec.hexKey(h[0], h[1])) && prev ? `${prev[0]},${prev[1]}` : "";
  const stateKey = (h: Hex, nonroad: boolean, entry: string) =>
    `${h[0]},${h[1]}|${nonroad ? 1 : 0}|${entry}`;

  const best = new Map<string, Array<[number, number]>>();
  best.set(stateKey([unit.col, unit.row], false, ""), [[0, 0]]);
  interface QItem {
    n: number;
    r: number;
    hex: Hex;
    nonroad: boolean;
    entry: string;
    prev: Hex | null;
    byRoad: boolean;
  }
  const pq: QItem[] = [{ n: 0, r: 0, hex: [unit.col, unit.row], nonroad: false, entry: "", prev: null, byRoad: false }];
  const dests = new Map<string, number>();

  while (pq.length) {
    let bi = 0;
    for (let i = 1; i < pq.length; i++) {
      if (pq[i]!.n < pq[bi]!.n || (pq[i]!.n === pq[bi]!.n && pq[i]!.r < pq[bi]!.r)) bi = i;
    }
    const it = pq.splice(bi, 1)[0]!;
    const curKey = spec.hexKey(it.hex[0], it.hex[1]);
    const sk = stateKey(it.hex, it.nonroad, it.entry);
    const frontier = best.get(sk) ?? [];
    if (!frontier.some(([pn, pr]) => pn === it.n && pr === it.r)) continue;
    if (curKey !== startKey) {
      if (canEnd(curKey, it.hex)) {
        if (!dests.has(curKey) || it.n < dests.get(curKey)!) dests.set(curKey, it.n);
      }
      if (ezoc.has(curKey) && stopOnEnter) continue; // 8.1: entered ZOC, stop
    }
    for (const nb of spec.grid.neighbors(it.hex[0], it.hex[1])) {
      const nbKey = spec.hexKey(nb[0], nb[1]);
      if (eblock.has(nbKey)) continue; // 5.4: enemy combat unit
      if (blocked.has(nbKey)) continue;
      if (curKey === startKey && bannedFirst.has(nbKey)) continue;
      if (supplyNoZoc && ezoc.has(nbKey)) continue;
      if (options.roadBound) {
        const f = spec.sideFeatures(it.hex, nb);
        if (!f.road && !f.trail) continue;
      }
      if (options.noStack && fpos.has(nbKey)) continue;
      const c = spec.moveCost(it.hex, nb);
      if (c === null) continue;
      const check = stepCheck(spec, it.hex, nb, it.prev, it.byRoad, it.nonroad);
      if (!check.ok) continue;
      const pays: Array<[number, number]> = [[it.n + c, it.r]];
      if (check.roadSide && it.r + c <= roadMp + EPS) pays.push([it.n, it.r + c]); // 17.1 bonus budget
      for (const [n2, r2] of pays) {
        if (n2 > ma + EPS || r2 > roadMp + EPS) continue;
        const entry2 = entryKey(nb, it.hex);
        const sk2 = stateKey(nb, check.nonroad, entry2);
        const fr = best.get(sk2) ?? [];
        if (fr.some(([pn, pr]) => pn <= n2 + EPS && pr <= r2 + EPS)) continue;
        const pruned = fr.filter(([pn, pr]) => !(n2 <= pn + EPS && r2 <= pr + EPS));
        pruned.push([n2, r2]);
        best.set(sk2, pruned);
        if (check.terminal) {
          if (canEnd(nbKey, nb) && (!dests.has(nbKey) || n2 < dests.get(nbKey)!)) {
            dests.set(nbKey, n2);
          }
        } else {
          pq.push({ n: n2, r: r2, hex: nb, nonroad: check.nonroad, entry: entry2, prev: it.hex, byRoad: check.roadSide });
        }
      }
    }
  }

  dests.delete(startKey);
  for (const [key, cost] of dests) {
    const [c, r] = spec.grid.parseHexnum(key);
    if (canEnd(key, [c, r])) out.set(key, { col: c, row: r, cost });
  }
  return out;
}

/** Convenience: the hex-distance BFS reachable set ignoring terrain (1 MP/hex). */
export function reachableWithin(spec: GameSpec, start: Hex, budget: number): Set<string> {
  const seen = new Set<string>([spec.hexKey(start[0], start[1])]);
  let frontier: Hex[] = [start];
  for (let d = 0; d < budget; d++) {
    const next: Hex[] = [];
    for (const cur of frontier) {
      for (const nb of spec.grid.neighbors(cur[0], cur[1])) {
        const k = spec.hexKey(nb[0], nb[1]);
        if (seen.has(k) || !spec.onMap(nb[0], nb[1])) continue;
        seen.add(k);
        next.push(nb);
      }
    }
    frontier = next;
  }
  return seen;
}
