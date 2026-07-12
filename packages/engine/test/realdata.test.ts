/**
 * Smoke tests against the real Blue & Gray: Chickamauga data extracted from
 * the reference dump — proves the JSON formats load unchanged.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GameSpec } from "../src/spec.ts";
import { MovementGate } from "../src/gate.ts";
import { legalDestinations } from "../src/movement.ts";
import type { GameSpecJson, ScenarioJson, TerrainJson } from "../src/types.ts";

const GAME_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../games/blue-and-gray-chickamauga",
);
const load = <T>(f: string): T => JSON.parse(readFileSync(join(GAME_DIR, f), "utf-8")) as T;

const gameJson = load<GameSpecJson>("game.json");
const terrain = load<TerrainJson>("terrain.json");
const scenario = load<ScenarioJson>("scenario_chickamauga.json");
const spec = new GameSpec(gameJson, terrain);

describe("Blue & Gray real data", () => {
  it("round-trips every printed hex on the map through the grid math", () => {
    const keys = Object.keys(terrain.hexes);
    expect(keys.length).toBeGreaterThan(700);
    for (const key of keys) {
      const [c, r] = spec.grid.parseHexnum(key);
      const [x, y] = spec.grid.hexToPixel(c, r);
      expect(spec.grid.pixelToHex(x, y)).toEqual([c, r]);
      expect(spec.grid.hexnum(c, r)).toBe(key);
    }
  });

  it("looks up printed stats and classes", () => {
    expect(spec.stats("Union Supply Train c")).toEqual([0, 1, 6]);
    expect(spec.unitClass("Union Supply Train c")).toBe("train");
    const [att, dfn, ma] = spec.stats(scenario.units[0]!.slot);
    expect(ma).toBeGreaterThan(0);
    expect(att + dfn).toBeGreaterThanOrEqual(0);
  });

  it("boots the full 46-unit at-start scenario through the gate", () => {
    const gate = new MovementGate(spec, scenario, 20260712);
    expect(Object.keys(gate.s.units)).toHaveLength(scenario.units.length);
    expect(gate.s.turn).toBe(1);
    expect(gate.s.mover).toBe("Union");
    // every at-start unit stands on a real, passable map hex
    for (const u of Object.values(gate.s.units)) {
      expect(spec.onMap(u.col, u.row), `${u.name} at ${u.col},${u.row}`).toBe(true);
    }
  });

  it("computes legal destinations for an at-start Union division", () => {
    const gate = new MovementGate(spec, scenario, 1);
    const board = gate.board();
    const u = board.find((b) => b.side === "Union")!;
    const gu = gate.unit(u.id)!;
    const dests = legalDestinations(spec, u, gu.ma, board);
    expect(dests.size).toBeGreaterThan(0);
    for (const [key, d] of dests) {
      expect(d.cost).toBeLessThanOrEqual(gu.ma + 1e-9);
      expect(spec.onMap(d.col, d.row)).toBe(true);
      expect(terrain.hexes[key]?.t).not.toBe("offmap");
    }
  });

  it("exerts Confederate zones of control", () => {
    const gate = new MovementGate(spec, scenario, 1);
    const z = spec.zocHexes(gate.board(), "Confederate");
    expect(z.size).toBeGreaterThan(0);
  });

  it("enforces creek prohibition on the real map", () => {
    // find a creek hexside without a crossing and confirm it is impassable
    const entry = Object.entries(terrain.sides!).find(
      ([, f]) => (f as Record<string, unknown>).creek === true && !(f as Record<string, unknown>).crossing,
    );
    expect(entry).toBeDefined();
    const [key] = entry!;
    const [aKey, bKey] = key.split("|") as [string, string];
    const a = spec.grid.parseHexnum(aKey);
    const b = spec.grid.parseHexnum(bKey);
    expect(spec.moveCost(a, b)).toBeNull();
  });
});
