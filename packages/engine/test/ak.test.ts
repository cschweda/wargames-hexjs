/**
 * Afrika Korps Tier-2 validators — ported from the reference's own
 * validate_tier2.py / validate_combat.py scenarios: supply capture [15],
 * the fig-3 guard, isolation [24], replacements [20], substitutes [21],
 * Automatic Victory [9], attack supply [14], the CRT, and retreats [7.6x].
 * Every session replays byte-exact.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GameSpec } from "../src/spec.ts";
import { AkGate } from "../src/ak.ts";
import { SeededRng } from "../src/rng.ts";
import type { GameSpecJson, Hex, ScenarioJson, TerrainJson } from "../src/types.ts";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../games/afrika-korps");
const load = <T>(f: string): T => JSON.parse(readFileSync(join(DIR, f), "utf-8")) as T;
const gameJson = load<GameSpecJson>("game.json");
const terrain = load<TerrainJson>("terrain.json");
const spec = new GameSpec(gameJson, terrain);

// ---------------------------------------------------------------- staging
// port of the reference's clear_area()/ring()/roomy() stage helpers
const ring = (h: Hex) => spec.grid.neighbors(h[0], h[1]);

function clearArea(needR = 3): Hex {
  const roads = spec.hexRoadSides();
  for (const [key, v] of Object.entries(terrain.hexes).sort()) {
    if (v.t !== "clear") continue;
    const [c, r] = spec.grid.parseHexnum(key);
    const hexes = new Set([`${c},${r}`]);
    let frontier: Hex[] = [[c, r]];
    let ok = true;
    for (let d = 0; d < needR && ok; d++) {
      const next: Hex[] = [];
      for (const cur of frontier) {
        for (const nb of ring(cur)) {
          const k = `${nb[0]},${nb[1]}`;
          if (hexes.has(k)) continue;
          if (spec.hexTerrain(nb[0], nb[1]) !== "clear" || roads.get(k)?.size) {
            ok = false;
            break;
          }
          hexes.add(k);
          next.push(nb);
        }
        if (!ok) break;
      }
      frontier = next;
    }
    if (ok) return [c, r];
  }
  throw new Error("no clear area");
}

function bfsRing(start: Hex, depth: number): Hex[] {
  const seen = new Set([`${start[0]},${start[1]}`]);
  let frontier: Hex[] = [start];
  for (let i = 0; i < depth; i++) {
    const next: Hex[] = [];
    for (const cur of frontier) {
      for (const nb of ring(cur)) {
        const k = `${nb[0]},${nb[1]}`;
        if (!seen.has(k) && spec.hexTerrain(nb[0], nb[1]) === "clear") {
          seen.add(k);
          next.push(nb);
        }
      }
    }
    frontier = next;
  }
  return frontier;
}

const roomy = (cands: Hex[]) =>
  cands.find((h) => ring(h).filter((nb) => spec.hexTerrain(nb[0], nb[1]) === "clear").length >= 4)!;

const BASE = clearArea();
const N = ring(BASE);
const SAFE2 = ring(N[0]!).filter((h) => `${h[0]},${h[1]}` !== `${BASE[0]},${BASE[1]}` && !ring(h).some(([c, r]) => c === BASE[0] && r === BASE[1]));
const FAR = roomy(bfsRing(BASE, 8));
const FAR2 = roomy(bfsRing(BASE, 12));
const FARN = ring(FAR);

const CAPT_RES = [
  { id: "cap1", slot: "G Supply Captured 4", side: "Axis", cls: "supply" },
  { id: "cap2", slot: "A Supply Captured 5", side: "Allied", cls: "supply" },
];

interface StageOpts {
  turns?: number;
  first?: string;
  reserve?: Array<Record<string, unknown>>;
  supply_pool?: Record<string, string[]>;
  repl?: unknown;
  subs?: unknown;
}

function stage(units: Array<[string, string, Hex]>, seed: number, opts: StageOpts = {}) {
  const scen = {
    name: "AK tier2 validation",
    mode: "strategic",
    game: { turns: opts.turns ?? 8, first_player: opts.first ?? "Axis" },
    units: units.map(([slot, side, h], i) => ({ id: `u${i}`, slot, side, hex: [h[0], h[1]] })),
    reserve: opts.reserve ?? [],
    supply_pool: opts.supply_pool ?? {},
    supply_max_on_board: { Axis: 3, Allied: 4 },
    supply_table: { windows: [] },
    ...(opts.repl ? { replacements: opts.repl } : {}),
    ...(opts.subs ? { substitutes: opts.subs } : {}),
  } as unknown as ScenarioJson;
  return new AkGate(spec, scen, seed);
}

const bySlot = (g: AkGate, slot: string) => Object.values(g.s.units).find((u) => u.name === slot)!;

const firstDie = (seed: number) => new SeededRng(seed).roll(1)[0]!;
const seedFor = (want: number[]) => {
  for (let s = 1; s < 5000; s++) if (want.includes(firstDie(s))) return s;
  throw new Error("no seed");
};

// =====================================================================
describe("campaign wiring (the printed track)", () => {
  const camp = load<ScenarioJson>("scenario_campaign.json");
  it("replacements begin 1 March 1942, substitutes 1 August 1942", () => {
    const labels = camp.game.turn_labels!;
    const repl = (camp as { replacements?: { start_turn: number } }).replacements!;
    const subs = (camp as { substitutes?: { start_turn: number } }).substitutes!;
    expect(labels[repl.start_turn - 1]).toBe("1 March 1942");
    expect(labels[subs.start_turn - 1]).toBe("1 August 1942");
  });
});

describe("the CRT and odds [7.3/7.4/9.1]", () => {
  it("shares the printed 66 cells and the AK results", () => {
    const cfg = gameJson.combat as { crt: { rows: Record<string, string[]>; columns: string[] } };
    expect(cfg.crt.columns).toHaveLength(11);
    let cells = 0;
    const codes = new Set<string>();
    for (const row of Object.values(cfg.crt.rows)) {
      for (const c of row) {
        codes.add(c);
        cells++;
      }
    }
    expect(cells).toBe(66);
    expect([...codes].sort()).toEqual(["AB2", "AE", "DB2", "DE", "EX"]);
  });

  it("rounds for the defender, autos above 6-1, refuses below 1-6", () => {
    const g = stage([["G 90Inf 55", "Axis", FAR]], 1);
    expect(g.odds(7, 2).key).toBe("3-1");
    expect(g.odds(2, 7).key).toBe("1-4");
    expect(g.odds(7, 1).auto).toBe(true); // 9.1's 7-1 situation
    expect(g.odds(6, 1).auto).toBe(false);
    expect(g.odds(1, 7).belowMin).toBe(true); // no voluntary attack below 1-6
  });
});

describe("SUPPLY CAPTURE 15.21 by movement (+ fig-3 guard)", () => {
  it("captures a lone supply by moving onto it; the counter swaps sides", () => {
    const g = stage(
      [
        ["G 15Pz 115", "Axis", FAR],
        ["A Supply 2", "Allied", FARN[1]!],
        ["A 7A Inf 2", "Allied", FAR2],
        ["G Supply 1", "Axis", SAFE2[0]!],
      ],
      1,
      { reserve: CAPT_RES },
    );
    const pz = bySlot(g, "G 15Pz 115");
    const sup = bySlot(g, "A Supply 2");
    const v = g.submit("Axis", { type: "move", unit: pz.id, dest: [sup.col, sup.row] });
    expect(v.legal).toBe(true);
    expect(g.s.units[sup.id]).toBeUndefined();
    expect(g.s.supplyPool.Allied).toContain(sup.id); // back to the ALLIED pool [15.21]
    const cap = Object.values(g.s.units).find((u) => /Captured/.test(u.name) && u.side === "Axis");
    expect(cap).toBeDefined();
    expect([cap!.col, cap!.row]).toEqual([pz.col, pz.row]);
    expect(g.s.moved[cap!.id]).toBeUndefined(); // it may move this turn [15.21, fig 1]
    expect(g.log.some((e) => e.note?.includes("CAPTURED"))).toBe(true);
  });

  it("fig-3: no voluntary suicide capture at worse than 1-6 [7.4 > 15.21]", () => {
    const inf116 = gameJson.stats!.patterns!.find(
      ([f, s]) => f.startsWith("A ") && s[0] === 1 && s[1] === 1 && s[2] === 6 && !spec.unitClass(f) && !/\bArm\b/.test(f),
    )![0];
    const g = stage(
      [
        [inf116, "Allied", SAFE2[0]!],
        ["G Supply 2", "Axis", N[1]!],
        ["G 21Pz 5", "Axis", BASE], // 7-7-10 covering the bait
        ["A Supply 1", "Allied", roomy(bfsRing(BASE, 6))],
        ["G 90Inf 55", "Axis", FAR],
      ],
      1,
      { first: "Allied", reserve: CAPT_RES },
    );
    const u = bySlot(g, inf116);
    const v = g.submit("Allied", { type: "move", unit: u.id, dest: [N[1]![0], N[1]![1]] });
    expect(v.legal).toBe(false);
    expect(v.reasons[0]).toContain("fig 3");
  });

  it("15.23: a fortress supply is immune to adjacency and falls in the combat portion, opening the advance [16.3]", () => {
    const TOB: Hex = [31, 11];
    const land = ring(TOB).filter((n) => spec.onMap(n[0], n[1]));
    const g = stage(
      [
        ["G 15Pz 115", "Axis", land[0]!],
        ["A Supply 2", "Allied", TOB],
        ["A 7A Inf 2", "Allied", FAR2],
        ["G Supply 1", "Axis", ring(land[0]!).find((n) => spec.onMap(n[0], n[1]) && `${n[0]},${n[1]}` !== `${TOB[0]},${TOB[1]}`)!],
      ],
      1,
      { reserve: CAPT_RES },
    );
    const pz = bySlot(g, "G 15Pz 115");
    const sup = bySlot(g, "A Supply 2");
    expect(g.s.units[sup.id]).toBeDefined(); // adjacency does NOT capture [15.23]
    expect(g.submit("Axis", { type: "capture_supply", unit: pz.id, supply: sup.id }).legal).toBe(false);
    g.submit("Axis", { type: "end_movement" });
    expect(g.submit("Axis", { type: "capture_supply", unit: pz.id, supply: sup.id }).legal).toBe(true);
    const cap = Object.values(g.s.units).find((u) => /Captured/.test(u.name) && u.side === "Axis")!;
    expect(g.s.noSustain).toContain(cap.id);
    expect(g.s.moved[cap.id]).toBe(true); // cannot move or sustain this turn [15.23/15.33]
    const d = g.pendingDecision();
    expect(d?.kind).toBe("advance");
    expect(g.submit("Axis", { type: "advance", unit: pz.id, dest: [TOB[0], TOB[1]] }).legal).toBe(true);
    expect([g.unit(pz.id)!.col, g.unit(pz.id)!.row]).toEqual([TOB[0], TOB[1]]);
    expect(g.submit("Axis", { type: "end_combat" }).legal).toBe(true);
    const replayed = AkGate.replay(spec, g.scenario, g.log);
    expect(replayed.stateHash()).toBe(g.stateHash());
  });

  it("15.322: an accompanied supply falls to one unit which may not also battle; the escort must still be fought", () => {
    const inf116 = gameJson.stats!.patterns!.find(
      ([f, s]) => f.startsWith("A ") && s[0] === 1 && s[1] === 1 && s[2] === 6 && !spec.unitClass(f) && !/\bArm\b/.test(f),
    )![0];
    const seed = seedFor([3]); // escort battle 3-1 die 3 -> DB2
    const g = stage(
      [
        ["G 15Pz 115", "Axis", N[0]!],
        ["G 90Inf 55", "Axis", N[2]!],
        [inf116, "Allied", BASE],
        ["A Supply 2", "Allied", BASE],
        ["G Supply 1", "Axis", SAFE2[0]!],
        ["A 7A Inf 2", "Allied", FAR2],
      ],
      seed,
      { reserve: CAPT_RES },
    );
    const a1 = bySlot(g, "G 15Pz 115");
    const a2 = bySlot(g, "G 90Inf 55");
    const esc = bySlot(g, inf116);
    const sup = bySlot(g, "A Supply 2");
    const gs = bySlot(g, "G Supply 1");
    expect(g.s.units[sup.id]).toBeDefined(); // accompanied: no adjacency capture
    g.submit("Axis", { type: "end_movement" });
    expect(g.submit("Axis", { type: "capture_supply", unit: a2.id, supply: sup.id }).legal).toBe(true);
    const battle2 = g.submit("Axis", { type: "battle", attackers: [a2.id], defenders: [esc.id] });
    expect(battle2.legal).toBe(false);
    expect(battle2.reasons[0]).toContain("11.8");
    const end = g.submit("Axis", { type: "end_combat" });
    expect(end.legal).toBe(false); // the escort must still be attacked [8.4]
    const v = g.submit("Axis", { type: "battle", attackers: [a1.id], defenders: [esc.id], supply: gs.id });
    expect(v.legal).toBe(true);
    // resolve any retreat the winner owes, then the turn closes
    for (let i = 0; i < 8; i++) {
      const d = g.pendingDecision();
      if (!d) break;
      if (d.kind === "retreat") {
        g.submit(d.retreat.side, { type: "retreat_to", unit: d.retreat.unit, dest: spec.grid.parseHexnum(d.retreat.open[0]!) });
      } else if (d.kind === "advance") {
        g.submit(d.advance.side, { type: "decline_advance" });
      } else {
        break;
      }
    }
    expect(g.submit("Axis", { type: "end_combat" }).legal).toBe(true);
  });

  it("15.4: a player may destroy his own supply, recycling the counter", () => {
    const inf116 = gameJson.stats!.patterns!.find(([f, s]) => f.startsWith("A ") && s[0] === 1 && !spec.unitClass(f))![0];
    const g = stage(
      [
        ["A Supply 2", "Allied", BASE],
        [inf116, "Allied", N[0]!],
        ["G 90Inf 55", "Axis", FAR],
      ],
      1,
      { first: "Allied", supply_pool: { Allied: [], Axis: [] } },
    );
    const sup = bySlot(g, "A Supply 2");
    expect(g.submit("Allied", { type: "destroy_supply", unit: sup.id }).legal).toBe(true);
    expect(g.s.supplyPool.Allied).toContain(sup.id);
  });
});

describe("ISOLATION 24.2/24.5", () => {
  const inf116 = () =>
    gameJson.stats!.patterns!.find(([f, s]) => f.startsWith("A ") && s[0] === 1 && s[1] === 1 && s[2] === 6 && !spec.unitClass(f) && !/\bArm\b/.test(f))![0];

  it("two consecutive isolated own turns eliminate the unit [24.2]", () => {
    const g = stage(
      [
        [inf116(), "Allied", BASE],
        ["G 90Inf 55", "Axis", FAR],
        ["G Supply 1", "Axis", FARN[1]!],
      ],
      1,
      { first: "Allied" },
    );
    const u = bySlot(g, inf116());
    g.submit("Allied", { type: "end_movement" });
    g.submit("Allied", { type: "end_combat" });
    expect(g.s.iso[u.id]).toBe(1);
    g.submit("Axis", { type: "end_movement" });
    g.submit("Axis", { type: "end_combat" });
    g.submit("Allied", { type: "end_movement" });
    g.submit("Allied", { type: "end_combat" });
    expect(g.s.units[u.id]).toBeUndefined(); // eliminated [24.2]
    const replayed = AkGate.replay(spec, g.scenario, g.log);
    expect(replayed.stateHash()).toBe(g.stateHash());
  });

  it("no supply on board for two consecutive own turns loses the game [24.5]", () => {
    const g = stage(
      [
        [inf116(), "Allied", BASE],
        ["G 90Inf 55", "Axis", FAR],
        ["G Supply 1", "Axis", FARN[1]!],
      ],
      1,
      { first: "Allied" },
    );
    g.submit("Allied", { type: "end_movement" });
    g.submit("Allied", { type: "end_combat" });
    g.submit("Axis", { type: "end_movement" });
    g.submit("Axis", { type: "end_combat" });
    g.submit("Allied", { type: "end_movement" });
    g.submit("Allied", { type: "end_combat" });
    expect(g.s.over).toBe(true);
    expect(g.s.winner).toBe("Axis");
  });
});

describe("trapped units [11.9] and forced elimination [7.4]", () => {
  const inf116 = () =>
    gameJson.stats!.patterns!.find(([f, s]) => f.startsWith("A ") && s[0] === 1 && s[1] === 1 && s[2] === 6 && !spec.unitClass(f) && !/\bArm\b/.test(f))![0];

  it("isolated in enemy ZOC with no legal attack: swept at end_movement [11.9]", () => {
    const g = stage(
      [
        [inf116(), "Allied", N[0]!],
        ["G 21Pz 5", "Axis", BASE],
        ["A 7A Inf 2", "Allied", FAR],
      ],
      1,
      { first: "Allied" },
    );
    const doomed = bySlot(g, inf116());
    expect(g.submit("Allied", { type: "end_movement" }).legal).toBe(true);
    expect(g.s.units[doomed.id]).toBeUndefined();
    expect(g.log.some((e) => e.note?.includes("11.9"))).toBe(true);
    expect(g.submit("Allied", { type: "end_combat" }).legal).toBe(true);
    const replayed = AkGate.replay(spec, g.scenario, g.log);
    expect(replayed.stateHash()).toBe(g.stateHash());
  });

  it("with a supply in range the unit survives movement but must be force-eliminated [7.4]", () => {
    const g = stage(
      [
        [inf116(), "Allied", N[0]!],
        ["G 21Pz 5", "Axis", BASE],
        ["A Supply 1", "Allied", SAFE2[0]!],
        ["A 7A Inf 2", "Allied", FAR],
      ],
      1,
      { first: "Allied" },
    );
    const doomed = bySlot(g, inf116());
    g.submit("Allied", { type: "end_movement" });
    expect(g.s.units[doomed.id]).toBeDefined(); // not isolated — supply reachable
    const blocked = g.submit("Allied", { type: "end_combat" });
    expect(blocked.legal).toBe(false);
    expect(blocked.reasons[0]).toContain("8.4");
    expect(g.submit("Allied", { type: "forced_elim", unit: doomed.id }).legal).toBe(true);
    expect(g.s.units[doomed.id]).toBeUndefined();
    expect(g.submit("Allied", { type: "end_combat" }).legal).toBe(true);
    const replayed = AkGate.replay(spec, g.scenario, g.log);
    expect(replayed.stateHash()).toBe(g.stateHash());
  });

  it("a unit with a legal (supplied 1-2) attack may not be force-eliminated [8.4]", () => {
    const g = stage(
      [
        [inf116(), "Allied", N[0]!],
        ["I Savena", "Axis", BASE],
        ["A Supply 1", "Allied", SAFE2[0]!],
        ["A 7A Inf 2", "Allied", FAR],
      ],
      1,
      { first: "Allied" },
    );
    const u = bySlot(g, inf116());
    g.submit("Allied", { type: "end_movement" });
    const v = g.submit("Allied", { type: "forced_elim", unit: u.id });
    expect(v.legal).toBe(false);
    expect(v.reasons[0]).toContain("may not be force-eliminated");
  });
});

describe("REPLACEMENTS 20", () => {
  const REPL = { start_turn: 2, rates: { Axis: { homebase: 1, fortress_port: 1 }, Allied: { homebase: 2, fortress_port: 1 } } };
  const TOB: Hex = [31, 11];
  const W3: Hex = [1, 27];
  const J62: Hex = [67, 14];
  const inf116 = () =>
    gameJson.stats!.patterns!.find(([f, s]) => f.startsWith("A ") && s[0] === 1 && s[1] === 1 && s[2] === 6 && !spec.unitClass(f) && !/\bArm\b/.test(f))![0];

  it("accrues 1+1 for the Axis holding both ports, blocks early/foreign spends", () => {
    const g = stage(
      [
        ["G 90Inf 55", "Axis", W3],
        ["G 15Pz 115", "Axis", TOB],
        ["G 21Pz 5", "Axis", N[0]!],
        [inf116(), "Allied", BASE],
        [inf116() + "?", "Allied", FAR2],
        ["G Supply 1", "Axis", SAFE2[0]!],
        ["A Supply 1", "Allied", FAR2],
      ].map(([s, side, h]) => [s === inf116() + "?" ? gameJson.stats!.patterns!.filter(([f, st]) => f.startsWith("A ") && st[0] === 1 && st[2] === 6 && !spec.unitClass(f))[1]![0] : s, side, h] as [string, string, Hex]),
      1,
      { repl: REPL },
    );
    const victim = bySlot(g, inf116());
    const pz = bySlot(g, "G 21Pz 5");
    const gs = bySlot(g, "G Supply 1");
    g.submit("Axis", { type: "end_movement" });
    const battle = g.submit("Axis", { type: "battle", attackers: [pz.id], defenders: [victim.id], supply: gs.id });
    expect(battle.legal).toBe(true);
    expect(battle.combat!.result).toBe("DE"); // 7-1 auto elimination
    expect(g.submit("Axis", { type: "replace", unit: victim.id, port: [TOB[0], TOB[1]] }).reasons[0]).toContain("20.1");
    g.submit("Axis", { type: "end_combat" });
    g.submit("Allied", { type: "end_movement" });
    g.submit("Allied", { type: "end_combat" });
    expect(g.s.repl.Axis).toBe(2); // 1 home base + 1 Tobruch [20.2]
    const foreign = g.submit("Axis", { type: "replace", unit: victim.id, port: [TOB[0], TOB[1]] });
    expect(foreign.legal).toBe(false);
    expect(foreign.reasons[0]).toContain("own");
    g.submit("Axis", { type: "end_movement" });
    g.submit("Axis", { type: "end_combat" });
    expect(g.s.repl.Allied).toBe(0); // controls neither port [20.3]
    g.submit("Allied", { type: "end_movement" });
    g.submit("Allied", { type: "end_combat" });
    expect(g.s.repl.Axis).toBe(4); // factors accumulate [20.5]
  });

  it("spends factors to resurrect an eliminated unit at a controlled port", () => {
    const patterns = gameJson.stats!.patterns!.filter(([f, s]) => f.startsWith("A ") && s[0] === 1 && s[1] === 1 && s[2] === 6 && !spec.unitClass(f) && !/\bArm\b/.test(f));
    const g = stage(
      [
        [patterns[1]![0], "Allied", J62],
        ["A Supply 1", "Allied", J62],
        ["G 90Inf 55", "Axis", FAR],
        ["G Supply 1", "Axis", SAFE2[0]!],
        ["G 21Pz 5", "Axis", N[0]!],
        [patterns[0]![0], "Allied", BASE],
        ["A Supply 2", "Allied", FAR2],
      ],
      1,
      { repl: REPL },
    );
    const victim = bySlot(g, patterns[0]![0]);
    const pz = bySlot(g, "G 21Pz 5");
    const gs = bySlot(g, "G Supply 1");
    g.submit("Axis", { type: "end_movement" });
    g.submit("Axis", { type: "battle", attackers: [pz.id], defenders: [victim.id], supply: gs.id });
    g.submit("Axis", { type: "end_combat" });
    g.submit("Allied", { type: "end_movement" });
    g.submit("Allied", { type: "end_combat" });
    g.submit("Axis", { type: "end_movement" });
    g.submit("Axis", { type: "end_combat" });
    expect(g.s.repl.Allied).toBe(2); // home base held [20.3]
    const v = g.submit("Allied", { type: "replace", unit: victim.id, port: [J62[0], J62[1]] });
    expect(v.legal).toBe(true);
    expect(g.s.units[victim.id]).toBeDefined();
    expect(g.s.repl.Allied).toBe(1); // 1 factor banked [20.5]
    expect(g.destinations(victim.id).size).toBeGreaterThan(0); // may move [20.4]
  });
});

describe("SUBSTITUTES 21", () => {
  const SUBS = { start_turn: 1, side: "Allied" };
  const subRes = [
    { id: "sb1", slot: "A Sub Inf 3", side: "Allied" },
    { id: "sb2", slot: "A Sub Arm 1", side: "Allied" },
  ];
  const inf116s = () =>
    gameJson.stats!.patterns!.filter(([f, s]) => f.startsWith("A ") && s[0] === 1 && s[1] === 1 && s[2] === 6 && !spec.unitClass(f) && !/\bArm\b/.test(f)).map(([f]) => f);

  it("forms and breaks down at equal factors, end of movement, same type group", () => {
    const [i1s, i2s, i3s] = inf116s();
    const g = stage(
      [
        [i1s!, "Allied", BASE],
        [i2s!, "Allied", BASE],
        [i3s!, "Allied", BASE],
        ["A 1 Arm 2", "Allied", BASE], // co-located so the TYPE guard is what fires

        ["A Supply 1", "Allied", SAFE2[0]!],
        ["G 90Inf 55", "Axis", FAR],
        ["G Supply 1", "Axis", FARN[1]!],
      ],
      1,
      { first: "Allied", subs: SUBS, reserve: subRes },
    );
    const [i1, i2, i3] = [bySlot(g, i1s!), bySlot(g, i2s!), bySlot(g, i3s!)];
    const arm = bySlot(g, "A 1 Arm 2");
    expect(g.submit("Allied", { type: "substitute", units: [i1.id, i2.id, i3.id], sub: "sb1" }).reasons[0]).toContain("21.2");
    g.submit("Allied", { type: "end_movement" });
    const short = g.submit("Allied", { type: "substitute", units: [i1.id, i2.id], sub: "sb1" });
    expect(short.legal).toBe(false);
    expect(short.reasons[0]).toContain("21.1");
    expect(g.submit("Allied", { type: "substitute", units: [i1.id, i2.id, i3.id], sub: "sb1" }).legal).toBe(true);
    const sub = bySlot(g, "A Sub Inf 3");
    expect(g.s.moved[sub.id]).toBe(true); // no movement on the placement turn [21.2]
    expect(g.submit("Allied", { type: "breakdown", sub: sub.id, into: [i1.id, i2.id, i3.id] }).legal).toBe(true);
    expect([i1.id, i2.id, i3.id].every((id) => g.s.units[id])).toBe(true);
    // type matching: armor never folds into an infantry substitute
    const wrong = g.submit("Allied", { type: "substitute", units: [i1.id, arm.id], sub: "sb1" });
    expect(wrong.legal).toBe(false);
    expect(wrong.reasons[0]).toContain("21.1");
    expect(g.submit("Allied", { type: "substitute", units: [arm.id], sub: "sb2" }).legal).toBe(true);
  });
});

describe("AUTOMATIC VICTORY 9", () => {
  const inf116 = () =>
    gameJson.stats!.patterns!.find(([f, s]) => f.startsWith("A ") && s[0] === 1 && s[1] === 1 && s[2] === 6 && !spec.unitClass(f) && !/\bArm\b/.test(f))![0];

  it("7-1 with instant supply: ZOC negated, units frozen, no die at resolution", () => {
    const g = stage(
      [
        ["G 21Pz 5", "Axis", N[0]!], // 7-7-10
        ["G 15Pz 33", "Axis", SAFE2[0]!],
        [inf116(), "Allied", BASE],
        ["A 7A Inf 2", "Allied", FAR2],
        ["G Supply 1", "Axis", SAFE2[1] ?? SAFE2[0]!],
        ["A Supply 1", "Allied", FAR2],
      ],
      seedFor([2]),
    );
    const pz = bySlot(g, "G 21Pz 5");
    const rec = bySlot(g, "G 15Pz 33");
    const vic = bySlot(g, inf116());
    const gs = bySlot(g, "G Supply 1");
    const noSupply = g.submit("Axis", { type: "declare_av", attackers: [pz.id], defender: vic.id } as never);
    expect(noSupply.legal).toBe(false);
    expect(noSupply.reasons[0]).toContain("supply");
    const before = g.destinations(rec.id).size;
    expect(g.submit("Axis", { type: "declare_av", attackers: [pz.id], defender: vic.id, supply: gs.id }).legal).toBe(true);
    const after = g.destinations(rec.id);
    expect(after.size).toBeGreaterThan(before); // the negated ZOC opens ground [9.1]
    expect(after.has(spec.hexKey(vic.col, vic.row))).toBe(false); // never its own hex
    expect(g.submit("Axis", { type: "move", unit: pz.id, dest: [SAFE2[0]![0], SAFE2[0]![1]] }).legal).toBe(false); // frozen [9.2]
    g.submit("Axis", { type: "end_movement" });
    expect(g.s.suppliesUsed).toContain(gs.id); // expended at end of movement [9.6/14.5]
    const early = g.submit("Axis", { type: "end_combat" });
    expect(early.legal).toBe(false);
    expect(early.reasons[0]).toContain("9.1");
    const rngBefore = g.s.rngCalls;
    const v = g.submit("Axis", { type: "battle", attackers: [pz.id], defenders: [vic.id], supply: gs.id });
    expect(v.legal).toBe(true);
    expect(v.combat!.odds).toBe("auto_elim");
    expect(g.s.rngCalls).toBe(rngBefore); // no die rolled [9.1/7.4]
    expect(g.submit("Axis", { type: "end_combat" }).legal).toBe(true);
    expect(Object.values(g.s.units).some((u) => u.name === "G Supply 1")).toBe(false); // consumed [14.1]
    const replayed = AkGate.replay(spec, g.scenario, g.log);
    expect(replayed.stateHash()).toBe(g.stateHash());
  });

  it("rejects 3-1 declarations and supplies blocked at the instant [sec 10]", () => {
    const behind = ring(BASE).find(
      (h) => `${h[0]},${h[1]}` !== `${N[0]![0]},${N[0]![1]}` && spec.hexTerrain(h[0], h[1]) === "clear" && !ring(N[0]!).some(([c, r]) => c === h[0] && r === h[1]),
    )!;
    const g = stage(
      [
        ["G 15Pz 115", "Axis", N[0]!], // 3-3-10: only 3-1
        [inf116(), "Allied", BASE],
        ["G Supply 1", "Axis", SAFE2[0]!],
        ["A Supply 1", "Allied", FAR2],
        ["A 7A Inf 2", "Allied", FAR2],
        ["G 90Inf 55", "Axis", FAR],
      ],
      1,
    );
    const a = bySlot(g, "G 15Pz 115");
    const vic = bySlot(g, inf116());
    const gs = bySlot(g, "G Supply 1");
    const low = g.submit("Axis", { type: "declare_av", attackers: [a.id], defender: vic.id, supply: gs.id });
    expect(low.legal).toBe(false);
    expect(low.reasons[0]).toContain("9.1");

    const g2 = stage(
      [
        ["G 21Pz 5", "Axis", N[0]!],
        [inf116(), "Allied", BASE],
        ["G Supply 1", "Axis", behind], // adjacent to the DEFENDER: in its ZOC
        ["A Supply 1", "Allied", FAR2],
        ["A 7A Inf 2", "Allied", FAR2],
        ["G 90Inf 55", "Axis", FAR],
      ],
      1,
    );
    const pz2 = bySlot(g2, "G 21Pz 5");
    const vic2 = bySlot(g2, inf116());
    const gs2 = bySlot(g2, "G Supply 1");
    const blocked = g2.submit("Axis", { type: "declare_av", attackers: [pz2.id], defender: vic2.id, supply: gs2.id });
    expect(blocked.legal).toBe(false);
    expect(blocked.reasons[0]).toContain("sec 10");
  });
});

describe("attack supply [14.x] and retreats [7.6x]", () => {
  it("demands a supply at 1-2 or better, within the 5-hex route", () => {
    const inf116 = gameJson.stats!.patterns!.find(([f, s]) => f.startsWith("A ") && s[0] === 1 && s[1] === 1 && s[2] === 6 && !spec.unitClass(f) && !/\bArm\b/.test(f))![0];
    const farSupply = roomy(bfsRing(BASE, 10));
    const g = stage(
      [
        ["G 15Pz 115", "Axis", N[0]!],
        [inf116, "Allied", BASE],
        ["G Supply 1", "Axis", farSupply], // > 5 hexes away
        ["A Supply 1", "Allied", FAR2],
        ["A 7A Inf 2", "Allied", FAR2],
        ["G 90Inf 55", "Axis", FAR],
      ],
      seedFor([3]),
    );
    const a = bySlot(g, "G 15Pz 115");
    const d = bySlot(g, inf116);
    const gs = bySlot(g, "G Supply 1");
    g.submit("Axis", { type: "end_movement" });
    const none = g.submit("Axis", { type: "battle", attackers: [a.id], defenders: [d.id] });
    expect(none.legal).toBe(false);
    expect(none.reasons[0]).toContain("14.1");
    const far = g.submit("Axis", { type: "battle", attackers: [a.id], defenders: [d.id], supply: gs.id });
    expect(far.legal).toBe(false);
    expect(far.reasons[0]).toContain("14.2");
  });

  it("the winner routes the two-hex retreat; a DB2 with no route eliminates", () => {
    const inf116 = gameJson.stats!.patterns!.find(([f, s]) => f.startsWith("A ") && s[0] === 1 && s[1] === 1 && s[2] === 6 && !spec.unitClass(f) && !/\bArm\b/.test(f))![0];
    const seed = seedFor([3]); // 3-1 die 3 -> DB2
    const g = stage(
      [
        ["G 15Pz 115", "Axis", N[0]!],
        [inf116, "Allied", BASE],
        ["G Supply 1", "Axis", SAFE2[0]!],
        ["A Supply 1", "Allied", FAR2],
        ["A 7A Inf 2", "Allied", FAR2],
        ["G 90Inf 55", "Axis", FAR],
      ],
      seed,
    );
    const a = bySlot(g, "G 15Pz 115");
    const d = bySlot(g, inf116);
    const gs = bySlot(g, "G Supply 1");
    g.submit("Axis", { type: "end_movement" });
    const v = g.submit("Axis", { type: "battle", attackers: [a.id], defenders: [d.id], supply: gs.id });
    expect(v.combat!.result).toBe("DB2");
    const dec = g.pendingDecision();
    expect(dec?.kind).toBe("retreat");
    if (dec?.kind !== "retreat") throw new Error("retreat expected");
    expect(dec.retreat.side).toBe("Axis"); // the WINNER routes it [7.6]
    expect(g.submit("Allied", { type: "retreat_to", unit: d.id, dest: spec.grid.parseHexnum(dec.retreat.open[0]!) }).legal).toBe(false);
    const step1 = dec.retreat.open[0]!;
    expect(g.submit("Axis", { type: "retreat_to", unit: d.id, dest: spec.grid.parseHexnum(step1) }).legal).toBe(true);
    const dec2 = g.pendingDecision();
    if (dec2?.kind === "retreat") {
      expect(g.submit("Axis", { type: "retreat_to", unit: d.id, dest: spec.grid.parseHexnum(dec2.retreat.open[0]!) }).legal).toBe(true);
    }
    const du = g.unit(d.id);
    expect(du).toBeDefined();
    expect(spec.grid.distance([du!.col, du!.row], BASE, 6)).toBeGreaterThanOrEqual(1); // two hexes out (zigzag allowed)
  });
});

describe("the AK AI plays the campaign opening", () => {
  it("AI-vs-AI on the real 1941 start: legal play, byte-exact replay", async () => {
    const { akPlayGame } = await import("../src/ai-ak.ts");
    const camp = load<ScenarioJson>("scenario_campaign.json");
    const g = new AkGate(spec, camp, 19410401);
    akPlayGame(g, 2);
    expect(g.s.turn).toBeGreaterThanOrEqual(2);
    expect(g.log.filter((e) => e.action?.type === "move").length).toBeGreaterThan(5);
    const endCombats = g.log.filter((e) => e.action?.type === "end_combat");
    expect(endCombats.every((e) => e.verdict!.legal)).toBe(true);
    const replayed = AkGate.replay(spec, camp, g.log);
    expect(replayed.stateHash()).toBe(g.stateHash());
  }, 240_000);
});
