/**
 * Terrain auto-draft — samples a scanned map at each hex center and
 * classifies terrain by nearest palette color (minimal squared RGB
 * distance), emitting a DRAFT terrain.json for human proofing.
 *
 * The app's Art/Data toggle overlays this data on the very scan it came
 * from, so every hex can be proofed against the art it was read from.
 * Drafts are marked UNVERIFIED in their provenance and are NEVER used for
 * rules enforcement: a wrong gate is worse than no gate.
 *
 * hexToPixel is ported faithfully from packages/engine/src/grid.ts
 * (Grid#hexToPixel, same defaults) so drafted keys land on exactly the
 * engine's hexes:
 *   flat  : staggered COLUMNS — odd cols shift stagger_sign*dy/2 and
 *           carry odd_row_carry rows
 *   pointy: staggered ROWS — offset_parity rows shift +dx/2
 *
 *   node tools/ingest/src/draftterrain.mjs <map.png> <game.json> <out terrain.json> \
 *     [--cols N --rows N --palette default]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";

// ---------------------------------------------------------------- palette
/**
 * Starter palette for 1970s SPI map scans (Blue & Gray era): buff/cream
 * clear, two greens for forest (screened mid + solid dark), tan/brown
 * rough, pale blue water. terrain -> [r,g,b] swatch or list of swatches.
 * Tune per scan; the draft is proofed by a human either way.
 */
export const CIVIL_WAR_PALETTE = {
  clear: [216, 205, 175],
  forest: [
    [120, 150, 90],
    [80, 110, 60],
  ],
  rough: [190, 160, 110],
  water: [130, 170, 190],
};

const PALETTES = { default: CIVIL_WAR_PALETTE };

// ---------------------------------------------------------------- classify
const sqDist = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** Normalize a palette value ([r,g,b] or [[r,g,b], ...]) to a swatch list. */
const swatches = (v) => (Array.isArray(v[0]) ? v : [v]);

/** Every terrain with its best (minimal) squared distance to rgb, ascending. */
function rankTerrains(rgb, palette) {
  return Object.entries(palette)
    .map(([t, v]) => ({ t, d: Math.min(...swatches(v).map((s) => sqDist(rgb, s))) }))
    .sort((a, b) => a.d - b.d);
}

/** The terrain whose (any) swatch has minimal squared RGB distance to rgb. */
export function classifyColor(rgb, palette) {
  return rankTerrains(rgb, palette)[0].t;
}

// ---------------------------------------------------------------- sampling
/**
 * Mean [r,g,b] over the pixels within `radius` of (x,y), clipped to the
 * image bounds; null when the disc misses the image entirely. png is a
 * pngjs PNG (.width/.height and flat RGBA .data).
 */
export function sampleHex(png, x, y, radius) {
  const { width, height, data } = png;
  const r2 = radius * radius;
  let n = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  const pyMin = Math.max(0, Math.ceil(y - radius));
  const pyMax = Math.min(height - 1, Math.floor(y + radius));
  const pxMin = Math.max(0, Math.ceil(x - radius));
  const pxMax = Math.min(width - 1, Math.floor(x + radius));
  for (let py = pyMin; py <= pyMax; py++) {
    for (let px = pxMin; px <= pxMax; px++) {
      if ((px - x) ** 2 + (py - y) ** 2 > r2) continue;
      const i = (py * width + px) * 4;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n += 1;
    }
  }
  return n ? [r / n, g / n, b / n] : null;
}

// ---------------------------------------------------------------- grid port
const posMod = (n, m) => ((n % m) + m) % m;

/**
 * hexToPixel for a VASSAL-style grid config ({ orient, dx, dy, x0, y0,
 * stagger, stagger_sign, odd_row_carry, offset_parity }), ported exactly —
 * defaults included — from packages/engine/src/grid.ts Grid#hexToPixel.
 */
function makeHexToPixel(grid) {
  const dx = grid.dx;
  const dy = grid.dy;
  const x0 = grid.x0 ?? 0;
  const y0 = grid.y0 ?? 0;
  const stagger = grid.stagger !== false;
  const staggerSign = grid.stagger_sign ?? 1;
  const oddRowCarry = grid.odd_row_carry ?? 1;
  const offsetParity = grid.offset_parity ?? 1;
  if ((grid.orient ?? "flat") === "pointy") {
    return (col, row) => {
      const xoff = stagger && posMod(row, 2) === offsetParity ? dx / 2 : 0;
      return [Math.round(x0 + col * dx + xoff), Math.round(y0 + row * dy)];
    };
  }
  return (col, row) => {
    const odd = posMod(col, 2) === 1;
    const yoff = stagger && odd ? (staggerSign * dy) / 2 : 0;
    const base = row - (odd ? oddRowCarry : 0);
    return [Math.round(x0 + col * dx), Math.round(y0 + base * dy + yoff)];
  };
}

// ---------------------------------------------------------------- draft
/**
 * Draft a terrain.json by sampling the scan at every hex center of a
 * cols x rows grid; cells whose center is off the image are omitted.
 * Returns { hexes, provenance, counts, ambiguous_fraction, confidence }:
 * counts is hexes per terrain, and a hex counts as ambiguous when its best
 * squared distance beats the runner-up terrain's by less than 20%.
 */
export function draftTerrain({ png, grid, palette, cols, rows, sampleRadius = 8 }) {
  const hexToPixel = makeHexToPixel(grid);
  const digits = grid.hexnum_digits ?? 2;
  const pad = (n) => String(n).padStart(digits, "0");
  const hexes = {};
  const counts = {};
  let sampled = 0;
  let ambiguous = 0;
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) {
      const [x, y] = hexToPixel(col, row);
      if (x < 0 || y < 0 || x >= png.width || y >= png.height) continue;
      const mean = sampleHex(png, x, y, sampleRadius);
      if (mean === null) continue;
      const ranked = rankTerrains(mean, palette);
      hexes[pad(col) + pad(row)] = { t: ranked[0].t };
      counts[ranked[0].t] = (counts[ranked[0].t] ?? 0) + 1;
      // margin over the runner-up terrain under 20% (or a dead tie) = ambiguous
      if (ranked.length > 1 && (ranked[1].d === 0 || ranked[0].d / ranked[1].d > 0.8)) {
        ambiguous += 1;
      }
      sampled += 1;
    }
  }
  const confidence = `${ambiguous}/${sampled} hexes ambiguous (best palette match within 20% of the runner-up)`;
  return {
    hexes,
    counts,
    ambiguous_fraction: sampled ? ambiguous / sampled : 0,
    confidence,
    provenance:
      `DRAFT terrain auto-classified from the map scan by palette distance ` +
      `(${sampled} hex centers sampled, disc radius ${sampleRadius}px; ${confidence}). ` +
      `UNVERIFIED — proof every hex with the Art/Data overlay before this earns any rules enforcement.`,
  };
}

// ---------------------------------------------------------------- CLI
/** Scan col/row outward (both stagger parities) until centers leave the image, capped. */
function deriveExtent(hexToPixel, width, height, cap = 99) {
  let cols = 0;
  while (cols < cap && (hexToPixel(cols, 0)[0] < width || hexToPixel(cols, 1)[0] < width)) cols += 1;
  let rows = 0;
  while (rows < cap && (hexToPixel(0, rows)[1] < height || hexToPixel(1, rows)[1] < height)) rows += 1;
  return { cols, rows };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[++i];
    else positional.push(args[i]);
  }
  const [mapPath, gamePath, outPath] = positional;
  if (!mapPath || !gamePath || !outPath) {
    console.error(
      "usage: node tools/ingest/src/draftterrain.mjs <map.png> <game.json> <out terrain.json> [--cols N --rows N --palette default]",
    );
    process.exit(2);
  }
  const palette = PALETTES[flags.palette ?? "default"];
  if (!palette) {
    console.error(`unknown palette '${flags.palette}' — have: ${Object.keys(PALETTES).join(", ")}`);
    process.exit(2);
  }
  const png = PNG.sync.read(readFileSync(mapPath));
  const grid = JSON.parse(readFileSync(gamePath, "utf-8")).grid;
  if (!grid || !grid.dx || !grid.dy) {
    console.error(`no usable grid (dx/dy) in ${gamePath} — calibrate the grid before drafting terrain`);
    process.exit(1);
  }

  let cols = flags.cols ? parseInt(flags.cols, 10) : NaN;
  let rows = flags.rows ? parseInt(flags.rows, 10) : NaN;
  if (!(cols > 0) || !(rows > 0)) {
    const d = deriveExtent(makeHexToPixel(grid), png.width, png.height);
    cols = cols > 0 ? cols : d.cols;
    rows = rows > 0 ? rows : d.rows;
    console.log(`  + derived extent from the ${png.width}x${png.height} scan: cols=${cols} rows=${rows} (cap 99)`);
  }

  const draft = draftTerrain({ png, grid, palette, cols, rows });
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(draft, null, 1));
  const tally = Object.entries(draft.counts)
    .map(([t, c]) => `${t}=${c}`)
    .join(" ");
  console.log(`  + ${Object.keys(draft.hexes).length} hexes classified: ${tally}`);
  console.log(`  + ${draft.confidence}`);
  console.log(`\nDRAFT -> ${outPath} (UNVERIFIED — proof with the Art/Data overlay; never enforce rules from a draft)`);
}
