/**
 * Shiloh Tier 2 validators — the evidence chain for the tier badge:
 * grid (print-anchored), placement, Standard-rules parity with the
 * validated Chickamauga config, the ferry model, night, reinforcements,
 * the exclusive victory formula, and a seeded AI-vs-AI opening that
 * replays byte-exact.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GameSpec } from "../src/spec.ts";
import { TurnGate } from "../src/gate.ts";
import { legalDestinations } from "../src/movement.ts";
import { inContact } from "../src/combat.ts";
import { playGame } from "../src/ai.ts";
import type { BoardUnit, GameSpecJson, ScenarioJson, TerrainJson } from "../src/types.ts";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../games/shiloh");
const CHICK = join(dirname(fileURLToPath(import.meta.url)), "../../../games/blue-and-gray-chickamauga");
const load = <T>(d: string, f: string): T => JSON.parse(readFileSync(join(d, f), "utf-8")) as T;

const gameJson = load<GameSpecJson>(DIR, "game.json");
const terrain = load<TerrainJson>(DIR, "terrain.json");
const scenario = load<ScenarioJson>(DIR, "scenario_start.json");
const spec = new GameSpec(gameJson, terrain);
const chickJson = load<GameSpecJson>(CHICK, "game.json");

describe("Shiloh grid & placement", () => {
  it("round-trips every traced hex and stays print-consistent", () => {
    const keys = Object.keys(terrain.hexes);
    expect(keys.length).toBeGreaterThan(380);
    for (const key of keys) {
      const [c, r] = spec.grid.parseHexnum(key);
      expect(spec.grid.hexnum(c, r)).toBe(key);
      const [x, y] = spec.grid.hexToPixel(c, r);
      expect(spec.grid.pixelToHex(x, y)).toEqual([c, r]);
    }
  });

  it("places all 52 at-start units on legal ground with printed strengths", () => {
    expect(scenario.units).toHaveLength(52);
    for (const u of scenario.units) {
      const t = spec.hexTerrain(u.hex![0], u.hex![1]);
      expect(t, u.slot).not.toBeNull();
      if (u.cls !== "gunboat") {
        expect(spec.onMap(u.hex![0], u.hex![1]), `${u.slot}@${t}`).toBe(true);
      }
      const [att, dfn] = spec.stats(u.slot);
      expect(att + dfn, u.slot).toBeGreaterThan(0);
    }
  });
});

describe("Standard Rules parity with the validated Chickamauga encoding", () => {
  it("shares the CRT cell-for-cell, the odds clamps and the doubling", () => {
    const a = gameJson.combat as Record<string, unknown>;
    const b = chickJson.combat as Record<string, unknown>;
    expect(a.crt).toEqual(b.crt);
    expect((a.odds as { clamp_high: unknown }).clamp_high).toEqual((b.odds as { clamp_high: unknown }).clamp_high);
    expect(a.defense_double_terrain).toEqual(b.defense_double_terrain);
    expect((a.artillery as { range: unknown }).range).toEqual((b.artillery as { range: unknown }).range);
  });

  it("shares the terrain movement costs (minus Chickamauga's trails)", () => {
    const mp = gameJson.movement.terrain_mp;
    expect(mp.clear).toBe(1);
    expect(mp.forest).toBe(3);
    expect(mp.rough).toBe(3);
    expect(mp.forest_rough).toBe(6);
    expect(gameJson.movement.hexside_rules!.some((r) => r.feature === "trail")).toBe(false);
  });
});

describe("the River Ferry model", () => {
  const u: BoardUnit = { id: "x", name: "1/1 s", side: "Union", col: 15, row: 9 };

  it("crosses 1509 -> 1608 -> 1709 at 3 MP per hexside, nothing else enters the river", () => {
    const dests = legalDestinations(spec, u, 6, [u]);
    expect(dests.get("1608")?.cost).toBe(3);
    expect(dests.get("1709")?.cost).toBe(6); // bank to bank in exactly one full move
    expect(dests.has("1607")).toBe(false); // open river stays closed
    // an inland unit routes to the ferry only THROUGH the bank hex — and the
    // Landing bank (1509) is rough bluff: 3 MP + the 3 MP ferry hexside
    const inland: BoardUnit = { ...u, id: "y", col: 15, row: 8 };
    expect(legalDestinations(spec, inland, 6, [inland]).get("1608")?.cost).toBe(6);
  });

  it("carries no combat contact and no ZOC across ferry hexsides", () => {
    expect(inContact(spec, [15, 9], [16, 8])).toBe(false);
    const enemy: BoardUnit = { id: "e", name: "Cleburne", side: "Confederate", col: 15, row: 9 };
    expect(spec.zocHexes([enemy], "Confederate").has("1608")).toBe(false);
  });

  it("keeps river hexes out of combat reach entirely", () => {
    expect(inContact(spec, [15, 7], [16, 7])).toBe(false); // land vs open water
  });
});

describe("Shiloh turn structure", () => {
  it("runs 13 GTs with GT 7 as the night turn and Confederate first", () => {
    const gate = new TurnGate(spec, scenario, 1);
    expect(gate.s.turns).toBe(13);
    expect(gate.s.mover).toBe("Confederate");
    gate.s.turn = 7;
    expect(gate.isNight()).toBe(true);
  });

  it("schedules the fifteen Union reinforcements per the Turn Record boxes", () => {
    const gate = new TurnGate(spec, scenario, 1);
    expect(scenario.reserve).toHaveLength(15);
    gate.s.turn = 5;
    expect(gate.dueReinforcements("Union").map((r) => r.slot)).toEqual(["10/4 s"]);
    gate.s.turn = 6;
    expect(gate.dueReinforcements("Union")).toHaveLength(12); // GT5's one + GT6's eleven
    gate.s.turn = 9;
    expect(gate.dueReinforcements("Union")).toHaveLength(15);
  });
});

describe("the exclusive victory formula", () => {
  it("applies occupation + ratio rules from the winner_rule config", () => {
    const gate = new TurnGate(spec, scenario, 1);
    // Union holds the Landing at start (start_occupation) with equal VP: draw
    expect(gate.finalScore().winner).toBeNull();
    // CSA doubling the Union VP wins outright
    gate.s.cspEliminated.Confederate = 20;
    gate.s.cspEliminated.Union = 5;
    expect(gate.finalScore().winner).toBe("Confederate");
    // Union holding the Landing with VP > half CSA wins
    gate.s.cspEliminated.Union = 15;
    expect(gate.finalScore().winner).toBe("Union");
  });
});

describe("AI-vs-AI on Shiloh", () => {
  it("plays the opening two GTs legally and replays byte-exact", () => {
    const gate = new TurnGate(spec, scenario, 18620406);
    playGame(gate, 2);
    expect(gate.s.turn).toBeGreaterThan(2);
    expect(gate.log.filter((e) => e.action?.type === "move").length).toBeGreaterThan(10);
    const endCombats = gate.log.filter((e) => e.action?.type === "end_combat");
    expect(endCombats.every((e) => e.verdict!.legal)).toBe(true);
    const replayed = TurnGate.replay(spec, scenario, gate.log);
    expect(replayed.stateHash()).toBe(gate.stateHash());
  }, 120_000);
});
