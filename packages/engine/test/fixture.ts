/**
 * Synthetic 5x5 mini-game exercising every hexside-rule effect and ZOC flag.
 * Grid is B&G-shaped: flat-top, staggered columns, odd cols shifted UP.
 */
import type { GameSpecJson, ScenarioJson, TerrainJson } from "../src/types.ts";
import type { CombatConfig } from "../src/combat.ts";

/** The real Blue & Gray 1d6 CRT shape (same columns/cells), fixture-inlined. */
export function miniCombat(): CombatConfig {
  return {
    crt: {
      columns: ["1-5", "1-4", "1-3", "1-2", "1-1", "2-1", "3-1", "4-1", "5-1", "6-1"],
      rows: {
        "1": ["Ar", "Ar", "Dr", "Dr", "Dr", "Dr", "De", "De", "De", "De"],
        "2": ["Ar", "Ar", "Ar", "Dr", "Dr", "Dr", "Dr", "Dr", "De", "De"],
        "3": ["Ar", "Ar", "Ar", "Ar", "Dr", "Dr", "Dr", "Dr", "Dr", "De"],
        "4": ["Ae", "Ar", "Ar", "Ar", "Ar", "Dr", "Dr", "Dr", "Dr", "Dr"],
        "5": ["Ae", "Ae", "Ar", "Ar", "Ar", "Ar", "Dr", "Ex", "Ex", "Dr"],
        "6": ["Ae", "Ae", "Ae", "Ae", "Ar", "Ar", "Ex", "Ex", "Ex", "Ex"],
      },
      results: {
        Ae: "Attacker Eliminated [7.6]",
        De: "Defender Eliminated [7.6]",
        Ex: "Exchange [7.6]",
        Ar: "Attacker Retreats one hex [7.7]",
        Dr: "Defender Retreats one hex [7.7]",
      },
    },
    odds: { rounding: "defender", clamp_high: [6, 1], clamp_low: [1, 5] },
    defense_double_terrain: ["forest"],
    defense_double_hexside: { features: ["bridge", "ford"] },
    artillery: { range: [2, 3], los_blocking_terrain: ["forest"] },
    retreat: { distance: 1 },
  };
}

export function miniSpec(overrides: Partial<GameSpecJson["movement"]> = {}): GameSpecJson {
  return {
    name: "Mini Fixture",
    grid: {
      orient: "flat",
      dx: 100,
      dy: 100,
      x0: 0,
      y0: 0,
      stagger: true,
      stagger_sign: -1,
      odd_row_carry: 0,
      hexnum_digits: 2,
    },
    sides: {
      order: ["Blue", "Gray"],
      default: "Gray",
      detect_tokens: { Blue: ["B "] },
    },
    stats: {
      patterns: [
        ["B Inf", [4, 4, 2]],
        ["G Inf", [3, 3, 2]],
        ["B Arty", [3, 3, 2]],
        ["G Arty", [2, 2, 2]],
        ["B Train", [0, 1, 6]],
      ],
      default: [1, 1, 2],
    },
    classes: {
      train: ["B Train"],
      artillery: ["B Arty 1", "B Arty 2", "G Arty 1"],
    },
    exit: { hexes: [[0, 0]], mp: 1, cite: "[16.1] fixture exit" },
    movement: {
      impassable_terrain: ["water"],
      terrain_mp: { clear: 1, forest: 3 },
      default_mp: 1,
      hexside_rules: [
        {
          feature: "creek",
          value: true,
          effect: "prohibit",
          unless: "crossing",
          cite: "[5.25] units may never cross Creek hexsides",
        },
        { feature: "road", value: true, effect: "override", mp: 1, cite: "[5.22]" },
        { feature: "trail", value: true, effect: "cap", mp: 2, cite: "[5.23]" },
        { feature: "ford", value: true, effect: "add", mp: 1, cite: "[5.25]" },
      ],
      zoc: {
        exerts: true,
        stop_on_enter: true,
        locked_at_start: true,
        exempt_classes: ["train"],
        cite: "[6.0] cease movement on entering an Enemy-Controlled hex",
      },
      class_rules: {
        train: { road_bound: true, blocks_through: true, no_stack: true, cite: "[18.2x]" },
      },
      ...overrides,
    },
  };
}

export function miniTerrain(): TerrainJson {
  const hexes: TerrainJson["hexes"] = {};
  for (let c = 0; c <= 4; c++) {
    for (let r = 0; r <= 4; r++) {
      hexes[`${String(c).padStart(2, "0")}${String(r).padStart(2, "0")}`] = { t: "clear" };
    }
  }
  hexes["0201"] = { t: "forest" }; // trail-capped destination
  hexes["0203"] = { t: "forest" }; // road-overridden destination
  hexes["0103"] = { t: "water" }; // impassable
  return {
    hexes,
    sides: {
      "0202|0201": { trail: true },
      "0202|0203": { road: true },
      "0202|0302": { ford: true },
      "0202|0102": { creek: true },
      "0202|0303": { creek: true, crossing: true },
      "0302|0303": { creek: true, crossing: true, bridge: true },
    },
  };
}

export function miniScenario(units: ScenarioJson["units"]): ScenarioJson {
  return {
    name: "Mini Scenario",
    game: { turns: 2, first_player: "Blue" },
    units,
  };
}
