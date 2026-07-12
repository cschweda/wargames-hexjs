import { describe, expect, it } from "vitest";
import { Grid } from "../src/grid.ts";

const FLAT = {
  orient: "flat" as const,
  dx: 95.1,
  dy: 120,
  x0: 7,
  y0: 48,
  stagger: true,
  stagger_sign: -1,
  odd_row_carry: 0,
  hexnum_digits: 2,
};

const POINTY = {
  orient: "pointy" as const,
  dx: 186,
  dy: 161,
  x0: 7,
  y0: 36,
  stagger: true,
  offset_parity: 0,
  hexnum_digits: 2,
};

describe("Grid", () => {
  it("round-trips hex -> pixel -> hex (flat, B&G parameters)", () => {
    const g = new Grid(FLAT);
    for (let c = 0; c <= 30; c++) {
      for (let r = 0; r <= 30; r++) {
        const [x, y] = g.hexToPixel(c, r);
        expect(g.pixelToHex(x, y)).toEqual([c, r]);
      }
    }
  });

  it("round-trips hex -> pixel -> hex (pointy, Tobruk parameters)", () => {
    const g = new Grid(POINTY);
    for (let c = 0; c <= 30; c++) {
      for (let r = 0; r <= 30; r++) {
        const [x, y] = g.hexToPixel(c, r);
        expect(g.pixelToHex(x, y)).toEqual([c, r]);
      }
    }
  });

  it("produces six distinct, symmetric neighbors", () => {
    for (const cfg of [FLAT, POINTY]) {
      const g = new Grid(cfg);
      for (let c = 2; c <= 6; c++) {
        for (let r = 2; r <= 6; r++) {
          const nbs = g.neighbors(c, r);
          expect(new Set(nbs.map(([a, b]) => `${a},${b}`)).size).toBe(6);
          for (const [nc, nr] of nbs) {
            const back = g.neighbors(nc, nr).map(([a, b]) => `${a},${b}`);
            expect(back).toContain(`${c},${r}`);
          }
        }
      }
    }
  });

  it("formats and parses printed hex numbers", () => {
    const g = new Grid(FLAT);
    expect(g.hexnum(10, 1)).toBe("1001");
    expect(g.parseHexnum("1001")).toEqual([10, 1]);
    expect(g.hexnum(3, 12)).toBe("0312");
  });

  it("computes hex distance by adjacency", () => {
    const g = new Grid(FLAT);
    expect(g.distance([2, 2], [2, 2])).toBe(0);
    for (const [nc, nr] of g.neighbors(2, 2)) {
      expect(g.distance([2, 2], [nc, nr])).toBe(1);
    }
    expect(g.distance([2, 2], [2, 4])).toBe(2);
  });

  it("supports display-name styles", () => {
    const diag = new Grid({ ...POINTY, naming: { style: "letter_diag", row0: 1, num0: -1 } });
    expect(diag.displayName(2, 1)).toBe("A2");
    const colletter = new Grid({ ...FLAT, naming: { style: "colletter" } });
    expect(colletter.displayName(0, 5)).toBe("A5");
    expect(colletter.displayName(27, 3)).toBe("BB3");
    const plain = new Grid(FLAT);
    expect(plain.displayName(10, 1)).toBe("1001");
  });
});
