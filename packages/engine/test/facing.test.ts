import { describe, expect, it } from "vitest";
import { facingOfStep, facingToDeg, normalizeFacing, pivotSteps } from "../src/facing.ts";
import { Grid } from "../src/grid.ts";

/** Tobruk's game.json facing shape: pointy-top hexside facings. */
const HEX6 = { count: 6, step_deg: 60, offset_deg: 30 };
/** Flat-top hexside facings: neighbors sit at 0, 60, ..., 300 degrees. */
const HEX6_FLAT = { count: 6, step_deg: 60 };

describe("normalizeFacing", () => {
  it("keeps in-range facings unchanged", () => {
    expect(normalizeFacing(HEX6, 0)).toBe(0);
    expect(normalizeFacing(HEX6, 5)).toBe(5);
  });

  it("wraps past count", () => {
    expect(normalizeFacing(HEX6, 6)).toBe(0);
    expect(normalizeFacing(HEX6, 7)).toBe(1);
    expect(normalizeFacing(HEX6, 13)).toBe(1);
  });

  it("wraps negatives", () => {
    expect(normalizeFacing(HEX6, -1)).toBe(5);
    expect(normalizeFacing(HEX6, -6)).toBe(0);
    expect(normalizeFacing(HEX6, -7)).toBe(5);
  });
});

describe("facingToDeg", () => {
  it("applies offset_deg and step_deg", () => {
    expect(facingToDeg(HEX6, 0)).toBe(30);
    expect(facingToDeg(HEX6, 1)).toBe(90);
    expect(facingToDeg(HEX6, 5)).toBe(330);
  });

  it("wraps out-of-range facings first", () => {
    expect(facingToDeg(HEX6, 6)).toBe(30);
    expect(facingToDeg(HEX6, -1)).toBe(330);
  });

  it("defaults offset_deg to 0", () => {
    expect(facingToDeg(HEX6_FLAT, 0)).toBe(0);
    expect(facingToDeg(HEX6_FLAT, 3)).toBe(180);
  });
});

describe("pivotSteps", () => {
  it("takes the short way around", () => {
    expect(pivotSteps(HEX6, 0, 5)).toBe(-1);
    expect(pivotSteps(HEX6, 5, 0)).toBe(1);
    expect(pivotSteps(HEX6, 0, 2)).toBe(2);
    expect(pivotSteps(HEX6, 2, 0)).toBe(-2);
    expect(pivotSteps(HEX6, 4, 1)).toBe(3);
  });

  it("returns 0 for no pivot and +count/2 for an exact half-turn", () => {
    expect(pivotSteps(HEX6, 2, 2)).toBe(0);
    expect(pivotSteps(HEX6, 0, 3)).toBe(3);
    expect(pivotSteps(HEX6, 5, 2)).toBe(3);
  });

  it("handles unnormalized and negative facings", () => {
    expect(pivotSteps(HEX6, -1, 1)).toBe(2);
    expect(pivotSteps(HEX6, 0, -2)).toBe(-2);
    expect(pivotSteps(HEX6, 7, 6)).toBe(-1);
    expect(pivotSteps(HEX6, -5, 7)).toBe(0);
  });
});

describe("facingOfStep", () => {
  const grid = new Grid({ dx: 96, dy: 119 }); // flat-top
  const center: [number, number] = [4, 4];

  it("maps the six flat-top neighbors to six distinct facings", () => {
    const facings = grid
      .neighbors(center[0], center[1])
      .map((nb) => facingOfStep(grid, HEX6_FLAT, center, nb));
    expect([...facings].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("assigns facings clockwise from north", () => {
    expect(facingOfStep(grid, HEX6_FLAT, center, [4, 3])).toBe(0); // up
    expect(facingOfStep(grid, HEX6_FLAT, center, [5, 4])).toBe(1); // upper right
    expect(facingOfStep(grid, HEX6_FLAT, center, [5, 5])).toBe(2); // lower right
    expect(facingOfStep(grid, HEX6_FLAT, center, [4, 5])).toBe(3); // down
    expect(facingOfStep(grid, HEX6_FLAT, center, [3, 5])).toBe(4); // lower left
    expect(facingOfStep(grid, HEX6_FLAT, center, [3, 4])).toBe(5); // upper left
  });

  it("gives opposite neighbors facings that differ by 3", () => {
    const nbs = grid.neighbors(center[0], center[1]);
    for (const nb of nbs) {
      // the opposite neighbor is the one farthest from nb in pixel space
      const [nx, ny] = grid.hexToPixel(nb[0], nb[1]);
      let opp = nbs[0]!;
      let bestD2 = -1;
      for (const cand of nbs) {
        const [cx, cy] = grid.hexToPixel(cand[0], cand[1]);
        const d2 = (cx - nx) ** 2 + (cy - ny) ** 2;
        if (d2 > bestD2) {
          bestD2 = d2;
          opp = cand;
        }
      }
      const f = facingOfStep(grid, HEX6_FLAT, center, nb);
      const fo = facingOfStep(grid, HEX6_FLAT, center, opp);
      expect((fo - f + 6) % 6).toBe(3);
    }
  });

  it("reverses to the opposite facing when the step is walked backwards", () => {
    for (const nb of grid.neighbors(center[0], center[1])) {
      const out = facingOfStep(grid, HEX6_FLAT, center, nb);
      const back = facingOfStep(grid, HEX6_FLAT, nb, center);
      expect((back - out + 6) % 6).toBe(3);
    }
  });

  it("accounts for offset_deg on pointy-top geometry (Tobruk shape)", () => {
    const pointy = new Grid({ orient: "pointy", dx: 186, dy: 161, offset_parity: 0 });
    const facings = pointy
      .neighbors(center[0], center[1])
      .map((nb) => facingOfStep(pointy, HEX6, center, nb));
    expect([...facings].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(facingOfStep(pointy, HEX6, center, [5, 4])).toBe(1); // due east = 90 deg
    expect(facingOfStep(pointy, HEX6, center, [3, 4])).toBe(4); // due west = 270 deg
  });
});
