#!/usr/bin/env node
/**
 * tracesides.mjs — hexside-feature tracer for scanned SPI maps.
 *
 * For every adjacent in-play hex pair, samples the center-to-center segment:
 * a clustered run of road-ink pixels means the printed road crosses that
 * hexside; a clustered run of stream-ink pixels means a creek separates the
 * pair; both together mean a bridge (road crossing water). This matches the
 * rules model (features live on HEXSIDES) regardless of how the art wiggles.
 *
 * Also re-drafts hex terrain BOUNDED to the play area (margin ink and
 * chart panels become offmap) and emits a review report: isolated creek
 * edges, one-edge road components, ambiguous crossings — the human proofs
 * those with the Art/Data overlay. DRAFT output; enforcement only after
 * validation.
 *
 *   node tools/ingest/src/tracesides.mjs <map.png> <game.json> <out terrain.json>
 *        [--max-col N] [--max-row N] [--overrides file.json]
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import pkg from "pngjs";
const { PNG } = pkg;

const [mapFile, gameFile, outFile] = process.argv.slice(2);
if (!mapFile || !gameFile || !outFile) {
  console.error("usage: tracesides.mjs <map.png> <game.json> <out.json> [--max-col N] [--max-row N] [--overrides f]");
  process.exit(2);
}
const argv = process.argv.slice(2);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : d;
};

const png = PNG.sync.read(readFileSync(mapFile));
const game = JSON.parse(readFileSync(gameFile, "utf-8"));
const g = game.grid;
const digits = g.hexnum_digits ?? 2;
const posMod = (n, m) => ((n % m) + m) % m;

function hexToPixel(col, row) {
  if (g.orient === "pointy") {
    const xoff = g.stagger !== false && posMod(row, 2) === (g.offset_parity ?? 1) ? g.dx / 2 : 0;
    return [Math.round((g.x0 ?? 0) + col * g.dx + xoff), Math.round((g.y0 ?? 0) + row * g.dy)];
  }
  const odd = posMod(col, 2) === 1;
  const yoff = g.stagger !== false && odd ? ((g.stagger_sign ?? 1) * g.dy) / 2 : 0;
  const base = row - (odd ? (g.odd_row_carry ?? 1) : 0);
  return [Math.round((g.x0 ?? 0) + col * g.dx), Math.round((g.y0 ?? 0) + base * g.dy + yoff)];
}
const key = (c, r) => String(c).padStart(digits, "0") + String(r).padStart(digits, "0");

const px = (x, y) => {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return null;
  const i = (y * png.width + x) << 2;
  return [png.data[i], png.data[i + 1], png.data[i + 2]];
};

// ---------------------------------------------------------------- inks
// sampled from the scan: play-area terrains + line inks + margin
// calibrated against the actual scan (samples at print-verified hexes)
const INKS = {
  clear: [[216, 205, 175]],
  forest: [[91, 148, 10], [28, 110, 0], [140, 185, 80]],
  rough: [[228, 157, 43]],
  water: [[29, 130, 150], [134, 178, 170]], // river ink + pale creek ink
  road: [[71, 43, 31]], // same ink as the margin — location separates them
  margin: [[71, 43, 31]],
};
const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
function nearestInk(rgb) {
  let best = null;
  let bestD = Infinity;
  for (const [name, swatches] of Object.entries(INKS)) {
    for (const s of swatches) {
      const dd = d2(rgb, s);
      if (dd < bestD) {
        bestD = dd;
        best = name;
      }
    }
  }
  return { name: best, d: bestD };
}
const isRoadInk = (rgb) => {
  const { name, d } = nearestInk(rgb);
  return (name === "road" || name === "margin") && d < 2400;
};
const isWaterInk = (rgb) => nearestInk(rgb).name === "water" && nearestInk(rgb).d < 3800;

// ---------------------------------------------------------------- bounds
const maxColOpt = Number(opt("--max-col", 19));
const maxRowOpt = Number(opt("--max-row", 0)); // 0 = auto

function meanDisc(x, y, r = 7) {
  let n = 0;
  const acc = [0, 0, 0];
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r) continue;
      const p = px(x + dx, y + dy);
      if (!p) continue;
      acc[0] += p[0];
      acc[1] += p[1];
      acc[2] += p[2];
      n++;
    }
  }
  return n ? [acc[0] / n, acc[1] / n, acc[2] / n] : null;
}

function autoMaxRow() {
  // walk down a central column until the center lands on margin ink
  for (let r = 1; r < 99; r++) {
    const [x, y] = hexToPixel(10, r);
    const m = meanDisc(x, y, 6);
    if (!m || y > png.height - 20) return r - 1;
    if (nearestInk(m).name === "margin" && d2(m, INKS.margin[0]) < 3000) return r - 1;
  }
  return 30;
}
const maxRow = maxRowOpt || autoMaxRow();
const inPlay = (c, r) => c >= 1 && c <= maxColOpt && r >= 1 && r <= maxRow;

// ---------------------------------------------------------------- hex terrain
function classifyHex(c, r) {
  // multi-point sample: center + small offsets (dodges the printed hex number)
  const [x, y] = hexToPixel(c, r);
  const votes = {};
  for (const [ox, oy] of [[0, 14], [0, -20], [-18, 6], [18, 6], [-14, -12], [14, -12], [0, 30]]) {
    const m = meanDisc(x + ox, y + oy, 6);
    if (!m) continue;
    const { name } = nearestInk(m);
    const t = name === "road" || name === "margin" ? "clear" : name; // roads sit on clear
    votes[t] = (votes[t] ?? 0) + 1;
  }
  delete votes.margin;
  let best = "clear";
  let bestV = 0;
  for (const [t, v] of Object.entries(votes)) {
    if (v > bestV) {
      bestV = v;
      best = t;
    }
  }
  // forest+rough mixes: if both got >=2 votes, it's the 6-MP mixed hex
  if ((votes.forest ?? 0) >= 2 && (votes.rough ?? 0) >= 2) return "forest_rough";
  return best;
}

const hexes = {};
for (let c = 1; c <= maxColOpt; c++) {
  for (let r = 1; r <= maxRow; r++) {
    const [x, y] = hexToPixel(c, r);
    if (x < 8 || y < 8 || x > png.width - 8 || y > png.height - 8) continue;
    hexes[key(c, r)] = { t: classifyHex(c, r) };
  }
}

// ---------------------------------------------------------------- hexsides
function neighborsOf(c, r) {
  const [x, y] = hexToPixel(c, r);
  const offs =
    g.orient === "pointy"
      ? [[-g.dx, 0], [g.dx, 0], [-g.dx / 2, -g.dy], [g.dx / 2, -g.dy], [-g.dx / 2, g.dy], [g.dx / 2, g.dy]]
      : [[0, -g.dy], [0, g.dy], [g.dx, -g.dy / 2], [g.dx, g.dy / 2], [-g.dx, -g.dy / 2], [-g.dx, g.dy / 2]];
  return offs.map(([ox, oy]) => {
    // invert via rounding (mirrors pixelToHex on exact lattice points)
    const nx = x + ox;
    const ny = y + oy;
    if (g.orient === "pointy") {
      const row = Math.round((ny - (g.y0 ?? 0)) / g.dy);
      const xoff = g.stagger !== false && posMod(row, 2) === (g.offset_parity ?? 1) ? g.dx / 2 : 0;
      return [Math.round((nx - (g.x0 ?? 0) - xoff) / g.dx), row];
    }
    const col = Math.round((nx - (g.x0 ?? 0)) / g.dx);
    const odd = posMod(col, 2) === 1;
    const yoff = g.stagger !== false && odd ? ((g.stagger_sign ?? 1) * g.dy) / 2 : 0;
    const row = Math.round((ny - (g.y0 ?? 0) - yoff) / g.dy) + (odd ? (g.odd_row_carry ?? 1) : 0);
    return [col, row];
  });
}

/** longest consecutive run of `pred` hits sampling the a->b segment's middle
 *  half, optionally offset perpendicular by `off` pixels */
function crossingRun(a, b, pred, off = 0) {
  const [ax, ay] = hexToPixel(a[0], a[1]);
  const [bx, by] = hexToPixel(b[0], b[1]);
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const ox = (-(by - ay) / len) * off;
  const oy = ((bx - ax) / len) * off;
  let run = 0;
  let best = 0;
  const N = 40;
  for (let i = 0; i <= N; i++) {
    const t = 0.25 + (0.5 * i) / N; // middle half of the segment
    const x = Math.round(ax + (bx - ax) * t + ox);
    const y = Math.round(ay + (by - ay) * t + oy);
    const p = px(x, y);
    const hit = p ? pred(p) : false;
    run = hit ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best; // in samples; segment middle half ≈ dy/2 px ≈ 60px -> 1 sample ≈ 1.5px
}

const sides = {};
const seen = new Set();
let roadN = 0;
let creekN = 0;
let bridgeN = 0;
for (const k of Object.keys(hexes)) {
  const c = parseInt(k.slice(0, digits), 10);
  const r = parseInt(k.slice(digits), 10);
  for (const [nc, nr] of neighborsOf(c, r)) {
    const nk = key(nc, nr);
    if (!hexes[nk]) continue;
    const sideKey = k < nk ? `${k}|${nk}` : `${nk}|${k}`;
    if (seen.has(sideKey)) continue;
    seen.add(sideKey);
    const tA = hexes[k].t;
    const tB = hexes[nk].t;
    if (tA === "water" && tB === "water") continue; // open river: impassable anyway
    const road = crossingRun([c, r], [nc, nr], isRoadInk);
    const water = crossingRun([c, r], [nc, nr], isWaterInk);
    const f = {};
    // the map's printed border frame reads as road ink: ignore road hits on
    // hexside pairs lying ALONG an outer edge (real roads cross edges inward)
    const onBorder =
      (c === 1 && nc === 1) ||
      (c === maxColOpt && nc === maxColOpt) ||
      (r === 1 && nr === 1) ||
      (r === maxRow && nr === maxRow);
    // thresholds: a printed road is ~8-12px, a creek ~6-14px; 3 samples ≈ 4.5px
    const roadHit = road >= 4 && !onBorder;
    let creekHit = water >= 3 && tA !== "water" && tB !== "water";
    if (roadHit && !creekHit && tA !== "water" && tB !== "water") {
      // a bridge hides the stream under the road ink: look for water in the
      // bands flanking the crossing line
      const left = crossingRun([c, r], [nc, nr], isWaterInk, -13);
      const right = crossingRun([c, r], [nc, nr], isWaterInk, 13);
      if (left >= 3 && right >= 3) creekHit = true;
    }
    if (roadHit && creekHit) {
      f.creek = true;
      f.bridge = true;
      f.crossing = true;
      bridgeN++;
    } else if (roadHit) {
      f.road = true;
      roadN++;
    } else if (creekHit) {
      f.creek = true;
      creekN++;
    }
    if (Object.keys(f).length) sides[sideKey] = f;
  }
}

// ---------------------------------------------------------------- overrides
const overridesFile = opt("--overrides", null);
let overrides = { hexes: {}, sides: {}, note: "" };
if (overridesFile && existsSync(overridesFile)) {
  overrides = JSON.parse(readFileSync(overridesFile, "utf-8"));
  for (const [k, v] of Object.entries(overrides.hexes ?? {})) {
    if (v === null) delete hexes[k];
    else hexes[k] = v;
  }
  for (const [k, v] of Object.entries(overrides.sides ?? {})) {
    if (v === null) delete sides[k];
    else sides[k] = v;
  }
}

// ---------------------------------------------------------------- review report
// creeks should chain; roads should network. Isolated edges are suspects.
function componentSizes(featureName) {
  const adj = new Map();
  for (const [sk, f] of Object.entries(sides)) {
    if (!f[featureName]) continue;
    const [a, b] = sk.split("|");
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a).add(b);
    adj.get(b).add(a);
  }
  const seenN = new Set();
  const comps = [];
  for (const start of adj.keys()) {
    if (seenN.has(start)) continue;
    let size = 0;
    const stack = [start];
    seenN.add(start);
    while (stack.length) {
      const cur = stack.pop();
      size++;
      for (const nb of adj.get(cur) ?? []) {
        if (!seenN.has(nb)) {
          seenN.add(nb);
          stack.push(nb);
        }
      }
    }
    comps.push(size);
  }
  return comps.sort((x, y) => y - x);
}

const counts = {};
for (const v of Object.values(hexes)) counts[v.t] = (counts[v.t] ?? 0) + 1;
const report = {
  bounds: { cols: [1, maxColOpt], rows: [1, maxRow] },
  hex_counts: counts,
  sides: { road: roadN, creek: creekN, bridge: bridgeN },
  road_components: componentSizes("road").slice(0, 10),
  creek_components: componentSizes("creek").slice(0, 10),
  isolated_creeks: Object.entries(sides)
    .filter(([, f]) => f.creek && !f.bridge)
    .filter(([sk]) => {
      const [a, b] = sk.split("|");
      const n = Object.keys(sides).filter((k2) => k2 !== sk && sides[k2].creek && (k2.includes(a) || k2.includes(b))).length;
      return n === 0;
    })
    .map(([sk]) => sk),
};

const out = {
  provenance:
    `DRAFT+TRACED (UNVERIFIED) — hex terrain and hexside features sampled from '${mapFile.split("/").pop()}' by tools/ingest/src/tracesides.mjs; ` +
    `play area cols 1-${maxColOpt} rows 1-${maxRow}; proof with the Art/Data overlay before enforcement claims. ` +
    (overridesFile ? `Manual overrides applied from ${overridesFile}. ` : "") +
    `Review report embedded under _review.`,
  hexes,
  sides,
  _review: report,
};
writeFileSync(outFile, JSON.stringify(out, null, 1));
console.log(`bounds cols 1-${maxColOpt} rows 1-${maxRow}; hexes ${Object.keys(hexes).length} ${JSON.stringify(counts)}`);
console.log(`sides: ${roadN} road, ${creekN} creek, ${bridgeN} bridge | road comps ${report.road_components.join(",")} | creek comps ${report.creek_components.join(",")}`);
console.log(`isolated creek edges: ${report.isolated_creeks.length}`);
