import { describe, expect, it } from "vitest";
import { GameSpec } from "../src/spec.ts";
import { losClear, losCrossesFeatureOrImpassable, traceLos } from "../src/los.ts";
import { miniSpec, miniTerrain } from "./fixture.ts";
import type { TerrainJson } from "../src/types.ts";

const specWith = (terrain: TerrainJson) => new GameSpec(miniSpec(), terrain);

describe("traceLos / losClear", () => {
  it("collects intervening hexes and excludes the endpoints", () => {
    const s = specWith(miniTerrain());
    const t = traceLos(s, [2, 4], [2, 0]);
    expect(t.through).toContain("0203");
    expect(t.through).toContain("0201");
    expect(t.through).not.toContain("0204");
    expect(t.through).not.toContain("0200");
  });

  it("blocks LOS through forest, endpoints never block", () => {
    const s = specWith(miniTerrain());
    // (2,3) is forest: vertical LOS (2,4)->(2,2) passes it
    expect(losClear(s, [2, 4], [2, 2], ["forest"])).toBe(false);
    // firing FROM the forest hex over clear ground is fine [8.34]
    expect(losClear(s, [2, 3], [2, 1], ["forest"])).toBe(true);
  });

  it("hexside-congruent LOS is blocked only when BOTH adjacent hexes block [8.32]", () => {
    // the horizontal line (0,2)->(2,2) runs along the (1,2)|(1,3) hexside
    const both = miniTerrain();
    both.hexes["0102"] = { t: "forest" };
    both.hexes["0103"] = { t: "forest" };
    expect(losClear(specWith(both), [0, 2], [2, 2], ["forest"])).toBe(false);

    const one = miniTerrain();
    one.hexes["0102"] = { t: "forest" }; // the other side (0103) is water
    expect(losClear(specWith(one), [0, 2], [2, 2], ["forest"])).toBe(true);
  });
});

describe("losCrossesFeatureOrImpassable", () => {
  it("detects creek hexsides crossed transversally", () => {
    const t = miniTerrain();
    // creek between (2,1) and (2,2) — LOS (2,0)->(2,3)? crosses it transversally
    t.sides!["0201|0202"] = { creek: true };
    const s = specWith(t);
    expect(losCrossesFeatureOrImpassable(s, [2, 0], [2, 3], ["creek"])).toBe(true);
    // column 4 carries no hexside features at all
    expect(losCrossesFeatureOrImpassable(s, [4, 0], [4, 4], ["creek"])).toBe(false);
  });

  it("detects impassable hexes on the line", () => {
    const s = specWith(miniTerrain());
    // (1,3) is water (impassable): the vertical LOS down column 1 passes it
    expect(losCrossesFeatureOrImpassable(s, [1, 1], [1, 4], [])).toBe(true);
  });
});
