/**
 * RegionGrid lattice fit — the "Tobruk method", ported faithfully from the
 * MIT-licensed vsav-engine reference (engine/ingest.py fit_region_lattice /
 * _fit_axis).
 *
 * Robust-fits a staggered hex lattice to RegionGrid snap points: both
 * orientations are tried, thresholds scale with the fitted spacing, and fit
 * quality is reported honestly (bad / n / bad_pct) instead of being hidden.
 */

/** statistics.median: sort ascending; middle element, or the mean of the two middles. */
const median = (xs) => {
  const s = [...xs].sort((p, q) => p - q);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Python round(): banker's rounding (ties to even) at ndigits decimals. */
const pyround = (x, ndigits = 0) => {
  const m = 10 ** ndigits;
  const y = x * m;
  const r = Math.abs(y % 1) === 0.5 ? 2 * Math.round(y / 2) : Math.round(y);
  return r / m;
};

/** Python %: result carries the divisor's sign (always in [0, m) for m > 0). */
const pymod = (x, m) => ((x % m) + m) % m;

// ---------------------------------------------------------------- region fit
/**
 * Robust-fit a staggered hex lattice to RegionGrid snap points (the Tobruk
 * method, generalized: both orientations tried, thresholds scaled to the
 * fitted spacing, quality reported honestly). Returns the winning engine
 * GridConfig-shaped object, or null when no orientation fits.
 */
export function fitRegionLattice(points) {
  let best = null;
  for (const orient of ["pointy", "flat"]) {
    const fit = fitAxis(points, orient);
    if (fit && (best === null || fit.bad < best.bad)) best = fit;
  }
  return best;
}

/** One orientation of the fit (exported for tests; ingest calls fitRegionLattice). */
export function fitAxis(points, orient) {
  // pointy: cluster by y (rows), stagger in x. flat: cluster by x (cols), stagger in y.
  const a = orient === "pointy" ? 1 : 0; // clustered axis
  const b = 1 - a; // staggered axis
  const vals = points.map((p) => p[a]).sort((p, q) => p - q);
  if (vals.length < 20) return null;

  const clusters = [[vals[0]]];
  for (let i = 1; i < vals.length; i++) {
    const cur = clusters[clusters.length - 1];
    if (vals[i] - cur[cur.length - 1] > 30) clusters.push([vals[i]]);
    else cur.push(vals[i]);
  }
  const keep = clusters.filter((c) => c.length >= 5).map((c) => [median(c), c.length]);
  if (keep.length < 4) return null;
  const centers = keep.map(([c]) => c);
  const gaps = centers.slice(1).map((q, i) => q - centers[i]);
  const da = median(gaps);
  if (da < 20) return null;

  // bucket points by nearest cluster center (first index wins ties, as in Python's min)
  const byc = new Map();
  for (const p of points) {
    let ci = 0;
    for (let i = 1; i < centers.length; i++) {
      if (Math.abs(centers[i] - p[a]) < Math.abs(centers[ci] - p[a])) ci = i;
    }
    if (Math.abs(centers[ci] - p[a]) < da * 0.25) {
      if (!byc.has(ci)) byc.set(ci, []);
      byc.get(ci).push(p[b]);
    }
  }
  const bgaps = [];
  for (const xs of byc.values()) {
    const s = [...xs].sort((p, q) => p - q);
    for (let i = 1; i < s.length; i++) if (s[i] !== s[i - 1]) bgaps.push(s[i] - s[i - 1]);
  }
  if (!bgaps.length) return null;
  const d0 = median(bgaps);
  const inb = bgaps.filter((g) => 0.7 * d0 < g && g < 1.3 * d0);
  if (inb.length < 10) return null;
  const db = median(inb);

  const even = [];
  const odd = [];
  for (const [ci, xs] of byc) {
    if (!xs.length) continue;
    const phase = median(xs.map((x) => pymod(x, db)));
    (ci % 2 === 0 ? even : odd).push(phase);
  }
  if (!even.length || !odd.length) return null;
  const pe = median(even);
  const po = median(odd);
  const diff = Math.abs(pe - po);
  const stagger = Math.abs(diff - db / 2) < db * 0.15;

  const b0 = pe;
  const a0 = pymod(centers[0], da);
  const tol = 0.2 * Math.min(da, db);
  let bad = 0;
  for (const p of points) {
    const ci = pyround((p[a] - a0) / da);
    if (Math.abs(a0 + ci * da - p[a]) > tol) {
      bad += 1;
      continue;
    }
    const off = stagger && pymod(ci, 2) === 1 ? db / 2 : 0.0;
    const cj = pyround((p[b] - b0 - off) / db);
    if (Math.abs(b0 + cj * db + off - p[b]) > tol) bad += 1;
  }
  const n = points.length;
  const cfg =
    orient === "pointy"
      ? {
          orient: "pointy",
          dx: pyround(db, 2),
          dy: pyround(da, 2),
          x0: pyround(b0, 1),
          y0: pyround(a0, 1),
          stagger,
          offset_parity: 1,
        }
      : {
          orient: "flat",
          dx: pyround(da, 2),
          dy: pyround(db, 2),
          x0: pyround(a0, 1),
          y0: pyround(b0, 1),
          stagger,
          stagger_sign: 1,
        };
  cfg.bad = bad;
  cfg.n = n;
  cfg.bad_pct = pyround((100.0 * bad) / n, 1);
  return cfg;
}
