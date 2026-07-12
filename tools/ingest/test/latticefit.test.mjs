import { describe, expect, it } from "vitest";
import { fitAxis, fitRegionLattice } from "../src/latticefit.mjs";

// Synthetic staggered lattices with deterministic per-point jitter (no
// Math.random). The clustered axis jitters on a 5-cycle, ((i*7)%5)-2; the
// staggered axis jitters on a 3-cycle, signed by lane parity so phases stay
// clear of the 0/db wrap (real snap points are hand-placed and just as
// systematically imperfect).

/** Flat-top: columns clustered in x, odd columns shifted +dy/2 in y. */
function flatLattice({ cols = 12, rows = 12, dx = 96, dy = 119, x0 = 60, y0 = 60 } = {}) {
  const points = [];
  let i = 0;
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const jx = ((i * 7) % 5) - 2;
      const jy = (c % 2 ? 1 : -1) * ((i * 7) % 3);
      const x = x0 + c * dx + jx;
      const y = y0 + r * dy + (c % 2 ? dy / 2 : 0) + jy;
      points.push([Math.round(x), Math.round(y)]);
      i += 1;
    }
  }
  return points;
}

/** Pointy-top: rows clustered in y, odd rows shifted +dx/2 in x. */
function pointyLattice({ cols = 12, rows = 12, dx = 186, dy = 161, x0 = 60, y0 = 60 } = {}) {
  const points = [];
  let i = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const jy = ((i * 7) % 5) - 2;
      const jx = (r % 2 ? 1 : -1) * ((i * 7) % 3);
      const x = x0 + c * dx + (r % 2 ? dx / 2 : 0) + jx;
      const y = y0 + r * dy + jy;
      points.push([Math.round(x), Math.round(y)]);
      i += 1;
    }
  }
  return points;
}

describe("fitRegionLattice", () => {
  it("recovers a flat-top staggered lattice from jittered snap points", () => {
    const fit = fitRegionLattice(flatLattice());
    expect(fit).not.toBeNull();
    expect(fit.orient).toBe("flat");
    expect(Math.abs(fit.dx - 96)).toBeLessThanOrEqual(1);
    expect(Math.abs(fit.dy - 119)).toBeLessThanOrEqual(1);
    expect(fit.stagger).toBe(true);
    expect(fit.stagger_sign).toBe(1);
    expect(fit.n).toBe(144);
    expect(fit.bad_pct).toBeLessThan(5);
  });

  it("recovers a pointy-top staggered lattice from jittered snap points", () => {
    const fit = fitRegionLattice(pointyLattice());
    expect(fit).not.toBeNull();
    expect(fit.orient).toBe("pointy");
    expect(Math.abs(fit.dx - 186)).toBeLessThanOrEqual(1);
    expect(Math.abs(fit.dy - 161)).toBeLessThanOrEqual(1);
    expect(fit.stagger).toBe(true);
    expect(fit.offset_parity).toBe(1);
    expect(fit.n).toBe(144);
    expect(fit.bad_pct).toBeLessThan(5);
  });

  it("returns null for fewer than 20 points", () => {
    expect(fitRegionLattice([])).toBeNull();
    expect(fitRegionLattice(flatLattice().slice(0, 19))).toBeNull();
  });

  it("returns null for collinear points", () => {
    const line = Array.from({ length: 40 }, (_, k) => [60 + 50 * k, 200]);
    expect(fitRegionLattice(line)).toBeNull();
  });
});

describe("fitAxis", () => {
  it("scores the mismatched orientation worse, so the true one wins", () => {
    const points = flatLattice();
    const flat = fitAxis(points, "flat");
    const pointy = fitAxis(points, "pointy");
    expect(flat).not.toBeNull();
    expect(flat.bad).toBeLessThan(pointy ? pointy.bad : Infinity);
  });

  it("rejects an orientation with too few clusters", () => {
    const line = Array.from({ length: 40 }, (_, k) => [60 + 50 * k, 200]);
    expect(fitAxis(line, "pointy")).toBeNull();
    expect(fitAxis(line, "flat")).toBeNull();
  });
});
