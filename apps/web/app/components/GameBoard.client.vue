<script setup lang="ts">
/**
 * The map table. Client-only canvas, two views (module art / terrain-data
 * inks), imperative rendering off a version counter. Click routing follows
 * the gate's state machine: pending decisions first (retreat hexes),
 * then reinforcement placement, then phase interactions (movement dests,
 * exits; combat targeting, bombardment).
 */
import { INK, mixHex } from "~/utils/mapInk";
import type { GateUnit, TurnGate } from "@wargame/engine";

const G = useGame();
const {
  spec,
  gate,
  ready,
  version,
  viewMode,
  selectedId,
  destinations,
  defenderIds,
  attackerIds,
  bombardingIds,
  pendingEntry,
  replayGate,
} = G;
const toast = useToast();

const wrap = ref<HTMLDivElement>();
const cv = ref<HTMLCanvasElement>();

let panX = 0;
let panY = 0;
let scale = 0.5;
let raf = 0;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface HexCell {
  key: string;
  col: number;
  row: number;
  x: number;
  y: number;
  t: string;
}
let cells: HexCell[] = [];
let cellByKey = new Map<string, HexCell>();
let segments: Array<{ a: HexCell; b: HexCell; f: Record<string, unknown> }> = [];
let world = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
let rx = 40;

let mapImg: HTMLImageElement | null = null;
const counterImgs = new Map<string, HTMLImageElement | null>();
let assetBase = "";

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function counterImg(u: GateUnit): HTMLImageElement | null {
  if (!u.img) return null;
  if (!counterImgs.has(u.img)) {
    counterImgs.set(u.img, null);
    loadImage(`${assetBase}/counters_dir/${encodeURIComponent(u.img)}`).then((img) => {
      counterImgs.set(u.img!, img);
      requestDraw();
    });
  }
  return counterImgs.get(u.img) ?? null;
}

function buildWorld() {
  const s = spec.value!;
  cells = [];
  cellByKey = new Map();
  for (const [key, v] of Object.entries(s.terrain?.hexes ?? {})) {
    if (v.t === "offmap") continue;
    const [col, row] = s.grid.parseHexnum(key);
    const [x, y] = s.grid.hexToPixel(col, row);
    const cell = { key, col, row, x, y, t: v.t };
    cells.push(cell);
    cellByKey.set(key, cell);
  }
  rx = (2 * s.grid.dx) / 3;
  const ry = s.grid.dy / Math.sqrt(3);
  if (cells.length) {
    world = {
      minX: Math.min(...cells.map((c) => c.x)) - rx * 1.6,
      minY: Math.min(...cells.map((c) => c.y)) - ry * 1.9,
      maxX: Math.max(...cells.map((c) => c.x)) + rx * 1.6,
      maxY: Math.max(...cells.map((c) => c.y)) + ry * 1.9,
    };
  }
  if (mapImg) world = { minX: 0, minY: 0, maxX: mapImg.width, maxY: mapImg.height };
  segments = [];
  for (const [k, f] of Object.entries(s.terrain?.sides ?? {})) {
    const [ka, kb] = k.split("|") as [string, string];
    const a = cellByKey.get(ka);
    const b = cellByKey.get(kb);
    if (a && b) segments.push({ a, b, f });
  }
}

// ------------------------------------------------------------------ drawing
function hexPath(ctx: CanvasRenderingContext2D, x: number, y: number, shrink = 1) {
  const s = spec.value!;
  const r = rx * shrink;
  const ry = (s.grid.dy / Math.sqrt(3)) * shrink;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i);
    if (i === 0) ctx.moveTo(x + r, y);
    else ctx.lineTo(x + r * Math.cos(a), y + ry * Math.sin(a));
  }
  ctx.closePath();
}

function ringHex(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, width = 3.2, shrink = 0.98, dash?: number[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  if (dash) ctx.setLineDash(dash);
  hexPath(ctx, x, y, shrink);
  ctx.stroke();
  if (dash) ctx.setLineDash([]);
}

function washHex(ctx: CanvasRenderingContext2D, x: number, y: number, fill: string, shrink = 0.86) {
  ctx.fillStyle = fill;
  hexPath(ctx, x, y, shrink);
  ctx.fill();
}

function chip(ctx: CanvasRenderingContext2D, x: number, y: number, label: string, ink = INK.legalInk, plate = "rgba(255,248,220,0.92)") {
  const s = spec.value!;
  ctx.font = `700 ${s.grid.dy * 0.2}px ui-monospace, Menlo, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const w = ctx.measureText(label).width + 10;
  ctx.fillStyle = plate;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - s.grid.dy * 0.14, w, s.grid.dy * 0.28, 5);
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.fillText(label, x, y);
}

function drawCounterShape(ctx: CanvasRenderingContext2D, u: GateUnit, x: number, y: number, dim: boolean) {
  const s = spec.value!;
  const size = Math.min(s.grid.dx, s.grid.dy) * 0.66;
  const h = size / 2;
  const side = INK.side[u.side] ?? INK.sideFallback;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = "rgba(30,24,16,0.35)";
  ctx.fillRect(-h + 2.5, -h + 3.5, size, size);
  ctx.fillStyle = side.fill;
  ctx.strokeStyle = "rgba(20,16,10,0.75)";
  ctx.lineWidth = 1.4;
  ctx.fillRect(-h, -h, size, size);
  ctx.strokeRect(-h, -h, size, size);
  if (dim) ctx.globalAlpha = 0.62;
  const bw = size * 0.52;
  const bh = size * 0.34;
  const by = -size * 0.16;
  ctx.strokeStyle = side.text;
  ctx.lineWidth = 1.3;
  ctx.strokeRect(-bw / 2, by - bh / 2, bw, bh);
  ctx.beginPath();
  const cls = u.cls ?? "inf";
  if (cls === "cavalry") {
    ctx.moveTo(-bw / 2, by + bh / 2);
    ctx.lineTo(bw / 2, by - bh / 2);
  } else if (cls === "artillery") {
    ctx.arc(0, by, bh * 0.22, 0, Math.PI * 2);
    ctx.fillStyle = side.text;
    ctx.fill();
  } else if (cls === "train") {
    ctx.moveTo(-bw * 0.25, by);
    ctx.arc(-bw * 0.25, by, 1.6, 0, Math.PI * 2);
    ctx.moveTo(bw * 0.25, by);
    ctx.arc(bw * 0.25, by, 1.6, 0, Math.PI * 2);
    ctx.fillStyle = side.text;
    ctx.fill();
  } else {
    ctx.moveTo(-bw / 2, by - bh / 2);
    ctx.lineTo(bw / 2, by + bh / 2);
    ctx.moveTo(-bw / 2, by + bh / 2);
    ctx.lineTo(bw / 2, by - bh / 2);
  }
  ctx.stroke();
  ctx.fillStyle = side.text;
  ctx.font = `600 ${size * 0.24}px "Avenir Next Condensed", "Helvetica Neue", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const stats = u.att || u.dfn ? `${u.att}-${u.dfn}-${u.ma}` : `${u.str ?? ""}-${u.ma}`;
  ctx.fillText(stats, 0, size * 0.3);
  ctx.restore();
}

function drawCounter(ctx: CanvasRenderingContext2D, u: GateUnit, x: number, y: number, dim: boolean) {
  const art = viewMode.value === "art" ? counterImg(u) : null;
  if (art) {
    ctx.save();
    if (dim) ctx.globalAlpha = 0.55;
    ctx.drawImage(art, x - art.width / 2, y - art.height / 2);
    ctx.restore();
    return;
  }
  drawCounterShape(ctx, u, x, y, dim);
}

function draw() {
  const canvas = cv.value;
  const s = spec.value;
  const g = G.activeGate();
  if (!canvas || !s || !g) return;
  const live = gate.value!;
  const inReplay = !!replayGate.value;
  const ctx = canvas.getContext("2d")!;
  const dpr = window.devicePixelRatio || 1;
  const art = viewMode.value === "art" && mapImg;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#2a241d";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * panX, dpr * panY);

  if (art) {
    ctx.drawImage(mapImg!, 0, 0);
  } else {
    ctx.fillStyle = INK.paper;
    ctx.strokeStyle = "rgba(0,0,0,0.45)";
    ctx.lineWidth = 3 / scale;
    const pad = 14;
    ctx.beginPath();
    ctx.roundRect(world.minX - pad, world.minY - pad, world.maxX - world.minX + pad * 2, world.maxY - world.minY + pad * 2, 6);
    ctx.fill();
    ctx.stroke();
    for (const c of cells) {
      const fill = INK.terrain[c.t];
      if (fill && fill !== INK.paper) {
        ctx.fillStyle = fill;
        hexPath(ctx, c.x, c.y);
        ctx.fill();
      }
      ctx.strokeStyle = INK.gridLine;
      ctx.lineWidth = 1;
      hexPath(ctx, c.x, c.y);
      ctx.stroke();
    }
    for (const { a, b, f } of segments) {
      if (!f.creek) continue;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ex = (-dy / len) * rx * 0.62;
      const ey = (dx / len) * rx * 0.62;
      ctx.strokeStyle = INK.creek;
      ctx.lineWidth = f.crossing ? 3 : 4.5;
      ctx.beginPath();
      ctx.moveTo(mx - ex, my - ey);
      ctx.lineTo(mx + ex, my + ey);
      ctx.stroke();
      if (f.bridge) {
        ctx.strokeStyle = INK.bridge;
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.moveTo(mx - dx * 0.09, my - dy * 0.09);
        ctx.lineTo(mx + dx * 0.09, my + dy * 0.09);
        ctx.stroke();
      } else if (f.ford) {
        ctx.strokeStyle = INK.ford;
        ctx.lineWidth = 2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(mx - dx * 0.12, my - dy * 0.12);
        ctx.lineTo(mx + dx * 0.12, my + dy * 0.12);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    for (const { a, b, f } of segments) {
      // barrier hexsides (AK): water = solid, qattara edge = dotted
      if (!f.water && !f.qattara) continue;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ex = (-dy / len) * rx * 0.62;
      const ey = (dx / len) * rx * 0.62;
      ctx.strokeStyle = f.water ? INK.waterSide : INK.qattaraSide;
      ctx.lineWidth = f.water ? 4.5 : 3;
      if (f.qattara && !f.water) ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(mx - ex, my - ey);
      ctx.lineTo(mx + ex, my + ey);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const { a, b, f } of segments) {
      if (!f.road && !f.trail) continue;
      ctx.strokeStyle = INK.road;
      ctx.lineWidth = f.road ? 4 : 2.2;
      if (f.trail && !f.road) ctx.setLineDash([7, 6]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (scale > 0.45) {
      ctx.fillStyle = "rgba(60,50,30,0.42)";
      ctx.font = `500 ${s.grid.dy * 0.14}px ui-monospace, Menlo, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const c of cells) ctx.fillText(c.key, c.x, c.y - s.grid.dy * 0.36);
    }
  }

  // ------------------------------------------------- interactive overlays
  if (!inReplay) {
    const decision = live.pendingDecision();

    // movement destinations (tier 0 skips the wash: every hex is legal)
    if (live.tier > 0) {
      for (const [key, d] of destinations.value) {
        const cell = cellByKey.get(key);
        if (!cell) continue;
        washHex(ctx, cell.x, cell.y, INK.legalWash);
        chip(ctx, cell.x, cell.y, String(Math.round(d.cost * 10) / 10));
      }
    }
    // exit options for the selected unit
    if (selectedId.value && live.s.phase === "movement") {
      for (const [key, cost] of live.exitOptions(selectedId.value)) {
        const [c, r] = s.grid.parseHexnum(key);
        const [x, y] = s.grid.hexToPixel(c, r);
        ringHex(ctx, x, y, INK.overprint, 3, 0.94, [8, 5]);
        chip(ctx, x, y + s.grid.dy * 0.28, `EXIT ${cost} MP`, "#fff", "rgba(160,40,30,0.92)");
      }
    }
    // reinforcement placement
    const pe = pendingEntry.value;
    if (pe && !pe.via) {
      for (const [key, d] of live.entryOptions(pe.unit)) {
        const cell = s.grid.parseHexnum(key);
        const [x, y] = s.grid.hexToPixel(cell[0], cell[1]);
        ringHex(ctx, x, y, "#3fa7d6", 3.4, 0.94);
        chip(ctx, x, y, `${d.cost} MP`, "#0b3a4d", "rgba(178,224,242,0.95)");
      }
    } else if (pe && pe.via) {
      const [x, y] = s.grid.hexToPixel(pe.via[0], pe.via[1]);
      ringHex(ctx, x, y, "#3fa7d6", 3.4, 0.94);
      for (const [key, d] of live.entryDestinations(pe.unit, pe.via)) {
        const cell = cellByKey.get(key);
        if (!cell) continue;
        washHex(ctx, cell.x, cell.y, "rgba(63,167,214,0.35)");
        chip(ctx, cell.x, cell.y, String(d.cost));
      }
    }
    // retreat decision: light the options
    if (decision?.kind === "retreat") {
      const u = live.unit(decision.retreat.unit);
      if (u) {
        const [x, y] = s.grid.hexToPixel(u.col, u.row);
        ringHex(ctx, x, y, INK.overprint, 4);
      }
      for (const key of decision.retreat.open) {
        const cell = cellByKey.get(key);
        if (!cell) continue;
        washHex(ctx, cell.x, cell.y, "rgba(120, 200, 120, 0.4)");
        chip(ctx, cell.x, cell.y, "R", "#1d4d1d", "rgba(200,240,200,0.9)");
      }
      for (const key of decision.retreat.displace) {
        const cell = cellByKey.get(key);
        if (!cell) continue;
        ringHex(ctx, cell.x, cell.y, "#d98e32", 3, 0.9, [6, 4]);
      }
    }
    // advance offer: pulse the vacated hexes
    if (decision?.kind === "advance") {
      for (const [c, r] of decision.advance.hexes) {
        const [x, y] = s.grid.hexToPixel(c, r);
        washHex(ctx, x, y, "rgba(232,176,75,0.25)", 0.9);
        ringHex(ctx, x, y, "#e8b04b", 3, 0.9);
      }
    }
    // bombardment targets for a selected lone artillery unit
    if (live.s.phase === "combat" && selectedId.value && defenderIds.value.length === 0) {
      for (const key of G.bombardTargets(selectedId.value)) {
        const cell = cellByKey.get(key);
        if (!cell) continue;
        ringHex(ctx, cell.x, cell.y, INK.overprint, 2.6, 0.9, [4, 4]);
      }
    }
    // the suggested move, in teal: every hex the proposal touches
    const sugg = G.suggestion.value;
    if (sugg) {
      const a = sugg.action as Record<string, unknown>;
      const hexes: Array<[number, number]> = [];
      if (Array.isArray(a.dest)) hexes.push(a.dest as [number, number]);
      if (Array.isArray(a.via)) hexes.push(a.via as [number, number]);
      for (const idKey of ["unit"] as const) {
        const u = typeof a[idKey] === "string" ? live.unit(a[idKey] as string) : null;
        if (u) hexes.push([u.col, u.row]);
      }
      for (const listKey of ["attackers", "defenders", "bombarding"] as const) {
        for (const id of (a[listKey] as string[] | undefined) ?? []) {
          const u = live.unit(id);
          if (u) hexes.push([u.col, u.row]);
        }
      }
      for (const [c, r] of hexes) {
        const [x, y] = s.grid.hexToPixel(c, r);
        ringHex(ctx, x, y, "#38c0b7", 3.4, 1.02, [7, 5]);
      }
    }
  }

  // counters
  const byHex = new Map<string, GateUnit[]>();
  for (const u of Object.values(g.s.units)) {
    const k = s.hexKey(u.col, u.row);
    if (!byHex.has(k)) byHex.set(k, []);
    byHex.get(k)!.push(u);
  }
  const isMovement = g.s.phase === "movement";
  for (const [, us] of byHex) {
    us.forEach((u, i) => {
      const [x, y] = s.grid.hexToPixel(u.col, u.row);
      const dim = isMovement
        ? !!g.s.moved[u.id]
        : g.s.unitsAttacked.includes(u.id) || g.s.advancedUnits.includes(u.id);
      drawCounter(ctx, u, x + i * 8, y - i * 8, dim && u.side === g.s.mover);
    });
  }

  // movement trails: sweep the last player turn(s) onto the map so a
  // spectator can see what changed without having watched it happen
  if (!inReplay && G.trailWindow.value > 0) {
    const minSeg = G.trailSeg.value - G.trailWindow.value + 1;
    const entries = G.trails.value.filter((t) => t.seg >= minSeg);
    // screen-constant stroke sizes (capped so high zoom doesn't dwarf hexes)
    const lw = Math.min(3.5 / scale, rx * 0.18);
    const ah = Math.min(13 / scale, rx * 0.6);
    const dot = Math.min(5 / scale, rx * 0.24);
    const dash: [number, number] = [Math.min(9 / scale, rx * 0.5), Math.min(6 / scale, rx * 0.33)];
    for (const t of entries) {
      // older player turns wash toward the paper tone and thin out, so up to
      // three turns of history stay tellable apart at a glance
      const age = Math.min(G.trailSeg.value - t.seg, 2);
      const color = mixHex(INK.side[t.side]?.fill ?? INK.sideFallback.fill, INK.paper, [0, 0.45, 0.68][age]!);
      ctx.save();
      ctx.globalAlpha = [0.95, 0.65, 0.45][age]!;
      if (t.kind === "moved" && t.from && t.to) {
        const [x1, y1] = s.grid.hexToPixel(t.from[0], t.from[1]);
        const [x2, y2] = s.grid.hexToPixel(t.to[0], t.to[1]);
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        // stop the arrow short of the counter so it stays readable
        const ex = x2 - ux * rx * 0.55;
        const ey = y2 - uy * rx * 0.55;
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.setLineDash([]);
        // origin dot + arrowhead
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x1, y1, dot, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - ux * ah - uy * ah * 0.55, ey - uy * ah + ux * ah * 0.55);
        ctx.lineTo(ex - ux * ah + uy * ah * 0.55, ey - uy * ah - ux * ah * 0.55);
        ctx.closePath();
        ctx.fill();
      } else if (t.kind === "eliminated" && t.from) {
        const [x, y] = s.grid.hexToPixel(t.from[0], t.from[1]);
        const r = Math.max(rx * 0.42, Math.min(12 / scale, rx * 0.8));
        ctx.strokeStyle = color;
        ctx.lineWidth = lw * 1.15;
        ctx.beginPath();
        ctx.moveTo(x - r, y - r);
        ctx.lineTo(x + r, y + r);
        ctx.moveTo(x + r, y - r);
        ctx.lineTo(x - r, y + r);
        ctx.stroke();
      } else if (t.kind === "arrived" && t.to) {
        const [x, y] = s.grid.hexToPixel(t.to[0], t.to[1]);
        ctx.strokeStyle = color;
        ctx.lineWidth = lw * 0.8;
        ctx.setLineDash([dash[0] * 0.5, dash[1] * 0.6]);
        ctx.beginPath();
        ctx.arc(x, y, Math.max(rx * 0.72, Math.min(14 / scale, rx * 1.1)), 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }
  }

  if (!inReplay) {
    const sel = selectedId.value ? live.unit(selectedId.value) : null;
    if (sel) {
      const [x, y] = s.grid.hexToPixel(sel.col, sel.row);
      ringHex(ctx, x, y, INK.overprint);
    }
    for (const id of defenderIds.value) {
      const d = live.unit(id);
      if (!d) continue;
      const [x, y] = s.grid.hexToPixel(d.col, d.row);
      ringHex(ctx, x, y, INK.overprint, 4);
    }
    for (const id of attackerIds.value) {
      const a = live.unit(id);
      if (!a) continue;
      const [x, y] = s.grid.hexToPixel(a.col, a.row);
      ringHex(ctx, x, y, "#e8b04b", 3.4);
    }
    for (const id of bombardingIds.value) {
      const b = live.unit(id);
      if (!b) continue;
      const [x, y] = s.grid.hexToPixel(b.col, b.row);
      ringHex(ctx, x, y, "#e8b04b", 3, 0.96, [5, 4]);
    }
  }
}

function requestDraw() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    draw();
  });
}

// ------------------------------------------------------------------ camera
function fit() {
  const el = wrap.value;
  if (!el) return;
  const w = world.maxX - world.minX;
  const h = world.maxY - world.minY;
  if (w <= 0 || h <= 0) return;
  scale = Math.min(el.clientWidth / w, el.clientHeight / h) * 0.94;
  panX = (el.clientWidth - w * scale) / 2 - world.minX * scale;
  panY = (el.clientHeight - h * scale) / 2 - world.minY * scale;
  requestDraw();
}

function zoomAt(cx: number, cy: number, factor: number) {
  const ns = Math.min(3, Math.max(0.12, scale * factor));
  panX = cx - (cx - panX) * (ns / scale);
  panY = cy - (cy - panY) * (ns / scale);
  scale = ns;
  requestDraw();
}

function centerOn(wx: number, wy: number) {
  const el = wrap.value!;
  const tx = el.clientWidth / 2 - wx * scale;
  const ty = el.clientHeight / 2 - wy * scale;
  if (reducedMotion()) {
    panX = tx;
    panY = ty;
    requestDraw();
    return;
  }
  const sx = panX;
  const sy = panY;
  const t0 = performance.now();
  const step = (t: number) => {
    const k = Math.min(1, (t - t0) / 260);
    const e = 1 - (1 - k) * (1 - k);
    panX = sx + (tx - sx) * e;
    panY = sy + (ty - sy) * e;
    draw();
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function zoomCentered(f: number) {
  const el = wrap.value!;
  zoomAt(el.clientWidth / 2, el.clientHeight / 2, f);
}

defineExpose({ fit, zoomIn: () => zoomCentered(1.3), zoomOut: () => zoomCentered(1 / 1.3), centerOn });

// ------------------------------------------------------------------ input
let dragging = false;
let moved2 = 0;
let lx = 0;
let ly = 0;

function onPointerDown(e: PointerEvent) {
  dragging = true;
  moved2 = 0;
  lx = e.clientX;
  ly = e.clientY;
  try {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  } catch {
    // synthetic events (tests) have no active pointer to capture
  }
}
function onPointerMove(e: PointerEvent) {
  if (!dragging) return;
  const dx = e.clientX - lx;
  const dy = e.clientY - ly;
  moved2 += Math.abs(dx) + Math.abs(dy);
  panX += dx;
  panY += dy;
  lx = e.clientX;
  ly = e.clientY;
  requestDraw();
}
function onPointerUp(e: PointerEvent) {
  dragging = false;
  if (moved2 > 6 || replayGate.value) return;
  const rect = cv.value!.getBoundingClientRect();
  const wx = (e.clientX - rect.left - panX) / scale;
  const wy = (e.clientY - rect.top - panY) / scale;
  handleClick(wx, wy);
}

function rejectToast(reasons: string[]) {
  toast.add({ title: "Proposal rejected", description: reasons.join(" "), color: "error", icon: "i-lucide-shield-x" });
}

function handleClick(wx: number, wy: number) {
  const s = spec.value!;
  const g = gate.value!;
  const [col, row] = s.grid.pixelToHex(wx, wy);
  const key = s.hexKey(col, row);
  const here = Object.values(g.s.units).filter((u) => u.col === col && u.row === row);

  // the rail's stack panel follows every click on an occupied hex
  G.inspectedHex.value = here.length ? [col, row] : null;
  version.value++;

  // spectator clicks (AI paused, or watching AI vs AI) study the board —
  // they never select for movement or light destinations. A pending decision
  // the HUMAN owns still takes clicks normally.
  const d0 = g.pendingDecision();
  const d0Owner = d0
    ? d0.kind === "retreat"
      ? d0.retreat.side
      : d0.kind === "advance"
        ? d0.advance.side
        : d0.exchange.side
    : null;
  const humanOwesDecision = !!d0Owner && !G.aiSides.value.has(d0Owner);
  if ((G.aiPaused.value || G.aiSides.value.size === 2) && !humanOwesDecision) {
    G.clearSelection();
    G.inspectedHex.value = here.length ? [col, row] : null;
    version.value++;
    return;
  }

  // 1. pending decisions own the board
  const decision = g.pendingDecision();
  if (decision?.kind === "retreat") {
    const p = decision.retreat;
    if (p.open.includes(key) || p.displace.includes(key)) {
      const v = G.retreatTo(p.unit, [col, row]);
      if (!v.legal) rejectToast(v.reasons);
    }
    return;
  }
  if (decision?.kind === "advance") {
    const p = decision.advance;
    if (p.hexes.some(([c, r]) => c === col && r === row) && p.candidates.length === 1) {
      const v = G.advance(p.candidates[0]!, [col, row]);
      if (!v.legal) rejectToast(v.reasons);
    }
    return; // multi-candidate advances resolve in the panel
  }
  if (decision?.kind === "exchange") return; // panel-only

  // 2. reinforcement placement
  const pe = pendingEntry.value;
  if (pe) {
    if (!pe.via) {
      if (g.entryOptions(pe.unit).has(key)) {
        if (g.entryDestinations(pe.unit, [col, row]).size > 0) {
          pendingEntry.value = { unit: pe.unit, via: [col, row] };
          version.value++;
        } else {
          const v = G.enterReinforcement(pe.unit, [col, row]);
          if (!v.legal) rejectToast(v.reasons);
        }
        return;
      }
      G.selectReserve(null);
      return;
    }
    if (key === s.hexKey(pe.via[0], pe.via[1])) {
      const v = G.enterReinforcement(pe.unit, pe.via);
      if (!v.legal) rejectToast(v.reasons);
      return;
    }
    if (g.entryDestinations(pe.unit, pe.via).has(key)) {
      const v = G.enterReinforcement(pe.unit, pe.via, [col, row]);
      if (!v.legal) rejectToast(v.reasons);
      return;
    }
    G.selectReserve(null);
    return;
  }

  // 3. combat phase
  if (g.s.phase === "combat") {
    // bombard: lone selected artillery + a lit target hex
    if (selectedId.value && defenderIds.value.length === 0 && G.bombardTargets(selectedId.value).has(key)) {
      G.targetDefenders(here.map((u) => u.id));
      G.toggleBombardier(selectedId.value);
      return;
    }
    if (here.length && here[0]!.side !== g.s.mover) {
      G.targetDefenders(here.map((u) => u.id));
      G.select(here[0]!.id);
      return;
    }
    if (here.length && here[0]!.side === g.s.mover) {
      const u = here[0]!;
      if (defenderIds.value.length) {
        if (G.eligibleBombardiers().some((b) => b.id === u.id) && !G.eligibleAttackers().some((a) => a.id === u.id)) {
          G.toggleBombardier(u.id);
        } else {
          G.toggleAttacker(u.id);
        }
      } else {
        G.select(u.id === selectedId.value ? null : u.id);
      }
      return;
    }
    G.clearSelection();
    return;
  }

  // 4. movement phase
  if (selectedId.value) {
    const exits = g.exitOptions(selectedId.value);
    if (exits.has(key)) {
      const u = g.unit(selectedId.value)!;
      const dests = destinations.value;
      // clicking the exit hex: if it's also a normal destination prefer the
      // move; a second click (from the hex) exits. Direct exit when unreachable.
      if (!(dests.has(key) && !(u.col === col && u.row === row))) {
        const v = G.exitMap(selectedId.value, [col, row]);
        if (!v.legal) rejectToast(v.reasons);
        return;
      }
    }
  }
  if (selectedId.value && destinations.value.has(key)) {
    const v = G.tryMove(selectedId.value, [col, row]);
    if (!v.legal) rejectToast(v.reasons);
    return;
  }
  if (here.length > 0) {
    const u = here[0]!;
    G.select(u.id === selectedId.value ? null : u.id);
    return;
  }
  if (selectedId.value) {
    const v = G.tryMove(selectedId.value, [col, row]);
    if (!v.legal) rejectToast(v.reasons);
    return;
  }
  G.select(null);
}

function onWheel(e: WheelEvent) {
  e.preventDefault();
  const rect = cv.value!.getBoundingClientRect();
  zoomAt(e.clientX - rect.left, e.clientY - rect.top, e.deltaY < 0 ? 1.15 : 1 / 1.15);
}

function onKey(e: KeyboardEvent) {
  const tag = (e.target as HTMLElement).tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
  const g = gate.value;
  if (!g || replayGate.value) return;
  // Space pauses/resumes the AI (skip buttons: space is their activation key)
  if (e.code === "Space" && tag !== "BUTTON" && G.aiSides.value.size > 0) {
    e.preventDefault();
    G.toggleAiPause();
    return;
  }
  if (e.code === "Escape") G.clearSelection();
  if (e.code === "KeyN" || e.code === "KeyB") {
    const dir = e.code === "KeyN" ? 1 : -1;
    const actable = Object.values(g.s.units)
      .filter(
        (u) =>
          u.side === g.s.mover &&
          (g.s.phase === "movement" ? !g.s.moved[u.id] : !g.s.unitsAttacked.includes(u.id)),
      )
      .sort((a, b) => a.id.localeCompare(b.id));
    if (actable.length === 0) return;
    const i = actable.findIndex((u) => u.id === selectedId.value);
    const next = actable[(i + dir + actable.length) % actable.length]!;
    G.select(next.id);
    const [x, y] = spec.value!.grid.hexToPixel(next.col, next.row);
    centerOn(x, y);
  }
}

// ------------------------------------------------------------------ lifecycle
let ro: ResizeObserver | null = null;

function resize() {
  const el = wrap.value;
  const canvas = cv.value;
  if (!el || !canvas) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = el.clientWidth * dpr;
  canvas.height = el.clientHeight * dpr;
  canvas.style.width = `${el.clientWidth}px`;
  canvas.style.height = `${el.clientHeight}px`;
  requestDraw();
}

const props = defineProps<{ slug?: string }>();

onMounted(async () => {
  const slug = props.slug ?? "blue-and-gray-chickamauga";
  await G.load(slug);
  assetBase = `/games/${slug}/assets`;
  const mapRel = (spec.value!.json.assets as { map?: string } | undefined)?.map;
  if (mapRel) {
    mapImg = await loadImage(`/games/${slug}/${mapRel}`);
    if (mapImg) viewMode.value = "art";
  }
  buildWorld();
  resize();
  fit();
  ro = new ResizeObserver(resize);
  ro.observe(wrap.value!);
  window.addEventListener("keydown", onKey);
  if (import.meta.dev) {
    (window as unknown as Record<string, unknown>).__wargame = {
      get gate() {
        return gate.value; // live getter: newGame/undo/resume replace the gate
      },
      get spec() {
        return spec.value;
      },
      G,
      select: G.select,
      destCount: () => destinations.value.size,
      destKeys: () => [...destinations.value.keys()],
      worldToScreen: (wx: number, wy: number) => {
        const r = cv.value!.getBoundingClientRect();
        return { x: r.left + panX + wx * scale, y: r.top + panY + wy * scale };
      },
    };
  }
});

onBeforeUnmount(() => {
  ro?.disconnect();
  window.removeEventListener("keydown", onKey);
  if (raf) cancelAnimationFrame(raf);
});

watch([version, viewMode], requestDraw);
</script>

<template>
  <div ref="wrap" class="relative h-full w-full overflow-hidden touch-none select-none">
    <canvas
      ref="cv"
      class="block cursor-grab active:cursor-grabbing"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @wheel="onWheel"
    />
    <div v-if="!ready" class="absolute inset-0 grid place-items-center text-stone-300 masthead text-sm">
      Setting up the map…
    </div>
  </div>
</template>
