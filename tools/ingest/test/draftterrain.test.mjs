import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { CIVIL_WAR_PALETTE, classifyColor, draftTerrain, sampleHex } from "../src/draftterrain.mjs";

// Synthetic 800x800 "scan" for a dx=100/dy=100 flat-top grid (x0=50, y0=50,
// stagger_sign=1, odd_row_carry=1 — the validated VASSAL flat-top mapping).
// Centers land at x=50+100*col; even cols at y=50+100*row, odd cols at
// y=100*row (the carry pulls odd columns up half a hex). The canvas is
// painted clear, then 40x40 patches of other palette colors are centered on
// chosen hexes, so every 8px sampling disc sees exactly one pure color.

const GRID = {
  orient: "flat",
  dx: 100,
  dy: 100,
  x0: 50,
  y0: 50,
  stagger: true,
  stagger_sign: 1,
  odd_row_carry: 1,
  hexnum_digits: 2,
};

function paint(png, x, y, w, h, [r, g, b]) {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      const i = (py * png.width + px) * 4;
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = 255;
    }
  }
}

/** 40x40 patch centered on a pixel — ample cover for an 8px sampling disc. */
const patch = (png, cx, cy, rgb) => paint(png, cx - 20, cy - 20, 40, 40, rgb);

function syntheticMap() {
  const png = new PNG({ width: 800, height: 800 });
  paint(png, 0, 0, 800, 800, CIVIL_WAR_PALETTE.clear);
  patch(png, 250, 350, CIVIL_WAR_PALETTE.forest[0]); // hex 0203 (even col)
  patch(png, 650, 550, CIVIL_WAR_PALETTE.forest[1]); // hex 0605 (dark swatch)
  patch(png, 550, 200, CIVIL_WAR_PALETTE.rough); // hex 0502 (odd col, carried up)
  patch(png, 350, 400, CIVIL_WAR_PALETTE.water); // hex 0304 (odd col)
  return png;
}

describe("classifyColor", () => {
  it("picks each palette entry for its own swatch color", () => {
    for (const [terrain, entry] of Object.entries(CIVIL_WAR_PALETTE)) {
      const list = Array.isArray(entry[0]) ? entry : [entry];
      for (const rgb of list) expect(classifyColor(rgb, CIVIL_WAR_PALETTE)).toBe(terrain);
    }
  });

  it("classifies near-misses to the nearest swatch of any terrain", () => {
    expect(classifyColor([210, 200, 170], CIVIL_WAR_PALETTE)).toBe("clear");
    expect(classifyColor([90, 120, 65], CIVIL_WAR_PALETTE)).toBe("forest"); // near the dark swatch
  });
});

describe("sampleHex", () => {
  it("returns the exact color over a uniform disc", () => {
    expect(sampleHex(syntheticMap(), 250, 350, 8)).toEqual(CIVIL_WAR_PALETTE.forest[0]);
  });

  it("clips the disc to the image bounds", () => {
    const png = syntheticMap();
    expect(sampleHex(png, 0, 0, 8)).toEqual(CIVIL_WAR_PALETTE.clear); // quarter disc
    expect(sampleHex(png, 799, 799, 8)).toEqual(CIVIL_WAR_PALETTE.clear);
  });

  it("averages across a color boundary", () => {
    const png = new PNG({ width: 20, height: 20 });
    paint(png, 0, 0, 10, 20, [0, 0, 0]);
    paint(png, 10, 0, 10, 20, [200, 100, 50]);
    // centered on the seam: the disc covers both colors symmetrically
    expect(sampleHex(png, 9.5, 10, 5)).toEqual([100, 50, 25]);
  });
});

describe("draftTerrain", () => {
  const res = draftTerrain({
    png: syntheticMap(),
    grid: GRID,
    palette: CIVIL_WAR_PALETTE,
    cols: 10,
    rows: 10,
  });

  it("classifies painted hexes by their palette color", () => {
    expect(res.hexes["0203"]).toEqual({ t: "forest" });
    expect(res.hexes["0605"]).toEqual({ t: "forest" }); // dark swatch, same terrain
    expect(res.hexes["0502"]).toEqual({ t: "rough" });
    expect(res.hexes["0304"]).toEqual({ t: "water" });
    expect(res.hexes["0000"]).toEqual({ t: "clear" });
  });

  it("omits cells whose center is off the image", () => {
    // 10x10 requested, but only cols 0-7 x rows 0-7 have on-image centers
    expect(Object.keys(res.hexes)).toHaveLength(64);
    expect(res.hexes["0800"]).toBeUndefined(); // x=850 >= 800
    expect(res.hexes["0008"]).toBeUndefined(); // even col: y=850 >= 800
    expect(res.hexes["0108"]).toBeUndefined(); // odd col carried up: y=800, still off
    expect(res.hexes["0100"]).toEqual({ t: "clear" }); // odd col row 0 clips at y=0, still on
  });

  it("tallies per-terrain counts", () => {
    expect(res.counts).toEqual({ clear: 60, forest: 2, rough: 1, water: 1 });
  });

  it("reports zero ambiguity for pure palette colors", () => {
    expect(res.ambiguous_fraction).toBe(0);
  });

  it("stamps the draft UNVERIFIED", () => {
    expect(res.provenance).toMatch(/^DRAFT/);
    expect(res.provenance).toContain("UNVERIFIED");
  });

  it("flags hexes whose best match barely beats the runner-up", () => {
    const png = new PNG({ width: 300, height: 300 });
    paint(png, 0, 0, 300, 300, [110, 110, 110]); // dead between the two swatches
    const twin = { a: [100, 100, 100], b: [120, 120, 120] };
    const out = draftTerrain({ png, grid: GRID, palette: twin, cols: 3, rows: 3 });
    expect(Object.keys(out.hexes)).toHaveLength(9);
    expect(out.ambiguous_fraction).toBe(1);
  });

  it("shifts offset_parity rows by dx/2 on pointy grids", () => {
    const png = new PNG({ width: 400, height: 400 });
    paint(png, 0, 0, 400, 400, CIVIL_WAR_PALETTE.clear);
    patch(png, 200, 150, CIVIL_WAR_PALETTE.water); // hex 0101: x=50+100+50 (offset row)
    const pointy = {
      orient: "pointy",
      dx: 100,
      dy: 100,
      x0: 50,
      y0: 50,
      stagger: true,
      offset_parity: 1,
      hexnum_digits: 2,
    };
    const out = draftTerrain({ png, grid: pointy, palette: CIVIL_WAR_PALETTE, cols: 5, rows: 4 });
    expect(out.hexes["0101"]).toEqual({ t: "water" });
    expect(out.hexes["0301"]).toBeUndefined(); // offset row pushes x to 400 — off image
    expect(out.hexes["0300"]).toEqual({ t: "clear" }); // unshifted row keeps col 3 on
    expect(Object.keys(out.hexes)).toHaveLength(14); // 4+3 per row pair, twice
  });
});
