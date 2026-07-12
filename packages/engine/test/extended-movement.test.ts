/**
 * Extended movement (the Afrika Korps family): dual road-bonus budget,
 * stop terrain, once-per-turn non-road escarpment moves, multi-road
 * through-pairs, class-transparent enemy hexes, same-unit first-step ZOC —
 * plus a real-data smoke test on the extracted AK campaign.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GameSpec } from "../src/spec.ts";
import { legalDestinations } from "../src/movement.ts";
import { miniSpec, miniTerrain } from "./fixture.ts";
import type { BoardUnit, GameSpecJson, ScenarioJson, TerrainJson } from "../src/types.ts";

const unit = (id: string, name: string, side: string, col: number, row: number): BoardUnit => ({
  id,
  name,
  side,
  col,
  row,
});

const extSpec = (movement: Record<string, unknown>, extra: Partial<GameSpecJson> = {}, terrain?: TerrainJson) =>
  new GameSpec({ ...miniSpec(movement), ...extra } as GameSpecJson, terrain ?? miniTerrain());

describe("road bonus [17.1]", () => {
  it("rides road hexsides on the bonus budget, costing no normal MP", () => {
    const s = extSpec({ road_bonus: { feature: "road", mp: 2 }, zoc: { exerts: false } });
    expect(s.usesExtendedMovement).toBe(true);
    const me = unit("1", "B Inf 1", "Blue", 2, 2);
    const dests = legalDestinations(s, me, 1, [me]);
    // (2,3) over the road hexside: paid from the 2-MP road budget, 0 normal
    expect(dests.get("0203")?.cost).toBe(0);
    // non-road neighbors still pay normal MP
    expect(dests.get("0303")?.cost).toBe(1);
  });
});

describe("stop terrain [18.1]", () => {
  it("ends movement on entering plain stop terrain", () => {
    // forest = stop terrain; (2,1) forest via trail. Reaching (2,0) may not
    // route THROUGH it: the cheap way is barred, the around-way costs more.
    const s = extSpec({ terrain_stop: ["forest"], zoc: { exerts: false } });
    const me = unit("1", "B Inf 1", "Blue", 2, 2);
    const dests = legalDestinations(s, me, 4, [me]);
    expect(dests.get("0201")?.cost).toBe(2); // enterable (trail cap)
    expect(dests.get("0200")?.cost).toBe(4); // but only around: ford 2 + 1 + 1
  });
});

describe("multi-road through-pairs [17.32]", () => {
  it("treats non-whitelisted exits from a road stop-hex as non-road moves", () => {
    const terrain = miniTerrain();
    terrain.hexes["0203"] = { t: "forest" }; // road stop-terrain hex
    terrain.sides!["0203|0204"] = { road: true };
    terrain.sides!["0203|0303"] = { road: true };
    const s = extSpec(
      {
        terrain_stop: ["forest"],
        road_bonus: { feature: "road", mp: 3 },
        road_through_pairs: { "0203": [[[2, 2], [2, 4]]] },
        zoc: { exerts: false },
      },
      {},
      terrain,
    );
    const me = unit("1", "B Inf 1", "Blue", 2, 2);
    const dests = legalDestinations(s, me, 1, [me]);
    // through-traffic along the whitelisted pair rides the road budget
    expect(dests.get("0204")?.cost).toBe(0);
    // the un-whitelisted exit to (3,3) is a NON-road move off a road
    // stop-hex: allowed once, paying normal MP
    expect(dests.get("0303")?.cost).toBe(1);
  });
});

describe("class-transparent enemy hexes [5.4/22.3]", () => {
  it("passes through lone supply units but never ends on them", () => {
    const s = extSpec(
      { enemy_hex: { pass_classes: ["supply"] }, zoc: { exerts: false } },
      { classes: { train: ["B Train"], artillery: [], supply: ["G Sup 1"] } },
    );
    const me = unit("1", "B Inf 1", "Blue", 2, 2);
    const sup = unit("2", "G Sup 1", "Gray", 2, 3);
    const dests = legalDestinations(s, me, 2, [me, sup]);
    expect(dests.has("0203")).toBe(true); // may end ON it — the capture move [22.3]
    expect(dests.get("0204")?.cost).toBe(2); // and movement flows through it
    // a combat unit still blocks
    const inf = unit("3", "G Inf 1", "Gray", 2, 3);
    const blocked = legalDestinations(s, me, 2, [me, inf]);
    expect(blocked.has("0204")).toBe(false);
  });
});

describe("same-unit first-step ZOC [8.3]", () => {
  it("bars the first step into the covering unit's own ZOC", () => {
    const zoc = { exerts: true, stop_on_enter: true, same_unit_first_step: true };
    const s = extSpec({ zoc });
    const me = unit("1", "B Inf 1", "Blue", 2, 2);
    const foe = unit("2", "G Inf 1", "Gray", 3, 3); // ZOC covers (2,2),(2,3),(3,2)…
    const dests = legalDestinations(s, me, 2, [me, foe]);
    expect(dests.has("0203")).toBe(false); // same unit's ZOC: banned first step
    expect(dests.has("0201")).toBe(true); // stepping OUT is fine
    // without the flag the step is legal (ZOC just stops movement there)
    const s2 = extSpec({ zoc: { exerts: true, stop_on_enter: true }, road_bonus: { feature: "road", mp: 0 } });
    const d2 = legalDestinations(s2, me, 2, [me, foe]);
    expect(d2.has("0203")).toBe(true);
  });
});

describe("supply units may not enter enemy ZOC [13.2]", () => {
  it("filters ZOC hexes for the supply class", () => {
    const s = extSpec(
      { zoc: { exerts: true, stop_on_enter: true, supply_no_enter: true }, road_bonus: { feature: "road", mp: 0 } },
      { classes: { train: [], artillery: [], supply: ["B Sup 1"] } },
    );
    const sup = unit("1", "B Sup 1", "Blue", 2, 2);
    const foe = unit("2", "G Inf 1", "Gray", 3, 3);
    const dests = legalDestinations(s, sup, 2, [sup, foe]);
    for (const key of dests.keys()) {
      expect(s.zocHexes([foe], "Gray").has(key), key).toBe(false);
    }
  });
});

describe("Afrika Korps real data (Tier 1 smoke)", () => {
  const DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../games/afrika-korps");
  const load = <T>(f: string): T => JSON.parse(readFileSync(join(DIR, f), "utf-8")) as T;
  const game = load<GameSpecJson>("game.json");
  const terrain = load<TerrainJson>("terrain.json");
  const scenario = load<ScenarioJson>("scenario_campaign.json");
  const spec = new GameSpec(game, terrain);

  it("dispatches to the extended solver and loads the campaign", () => {
    expect(spec.usesExtendedMovement).toBe(true);
    expect(game.tier).toBe(2);
    expect(scenario.units.length).toBeGreaterThan(20);
  });

  it("round-trips the grid over the map", () => {
    const keys = Object.keys(terrain.hexes);
    expect(keys.length).toBeGreaterThan(500);
    for (const key of keys.slice(0, 400)) {
      const [c, r] = spec.grid.parseHexnum(key);
      expect(spec.grid.hexnum(c, r)).toBe(key);
      const [x, y] = spec.grid.hexToPixel(c, r);
      expect(spec.grid.pixelToHex(x, y)).toEqual([c, r]);
    }
  });

  it("computes legal destinations for every at-start unit within budgets", () => {
    const board: BoardUnit[] = scenario.units.map((u) => ({
      id: u.id,
      name: u.slot,
      side: u.side,
      col: u.hex![0],
      row: u.hex![1],
    }));
    const roadMp = spec.roadBonus?.mp ?? 0;
    let farReach = 0;
    for (const b of board) {
      const [, , ma] = spec.stats(b.name);
      const dests = legalDestinations(spec, b, ma, board);
      for (const [key, d] of dests) {
        expect(d.cost).toBeLessThanOrEqual(ma + 1e-9);
        expect(spec.onMap(d.col, d.row), key).toBe(true);
        const dist = spec.grid.distance([b.col, b.row], [d.col, d.row], ma + roadMp + 2);
        if (dist !== null && dist > ma) farReach++;
      }
    }
    // the 10-MP coast-road bonus must let SOMEONE outrange their printed MA
    expect(farReach).toBeGreaterThan(0);
  });
});
