/**
 * VASSAL .vmod ingest — Tier 0 bootstrap, semantics ported from the
 * MIT-licensed vsav-engine reference (engine/ingest.py).
 *
 * A .vmod is a zip: buildFile (XML), moduledata, images/*, and often chart
 * scans, rulebook PDFs and bundled setup saves. This tool extracts what a
 * module can state MACHINE-READABLY:
 *   - hex/square grid geometry (dx/dy/x0/y0, orientation) -> engine GridConfig
 *   - player sides (PlayerRoster)
 *   - every counter definition (PieceSlot: name, gpid, art)
 *   - bundled setups (PredefinedSetup), decks, chart windows, PDFs
 *
 * It emits a game.ingest.json skeleton plus an INGEST_REPORT.md that says
 * honestly what worked and what still needs human/rulebook encoding
 * (terrain, stats, movement/ZOC rules, CRT tables, scenarios). NO rules are
 * learned here and none are claimed.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { XMLParser } from "fast-xml-parser";
import { fitRegionLattice } from "./latticefit.mjs";

const SLOT_RE =
  /<VASSAL\.build\.widget\.(?:Piece|Card)Slot[^>]*?entryName="([^"]*)"[^>]*?gpid="([^"]*)"[^>]*>([\s\S]*?)<\/VASSAL\.build\.widget\.(?:Piece|Card)Slot>/g;

export const slugify = (name) =>
  (name || "module").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "module";

const localName = (tag) => tag.split(".").pop();
const toArray = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const attrF = (node, ...names) => {
  for (const n of names) {
    const v = node?.[`@_${n}`];
    if (v !== undefined) {
      const f = parseFloat(v);
      if (!Number.isNaN(f)) return f;
    }
  }
  return undefined;
};

const unescapeXml = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, "&");

/** Depth-first walk over a fast-xml-parser tree, yielding [localName, node]. */
function* walk(node) {
  if (!node || typeof node !== "object") return;
  for (const [tag, value] of Object.entries(node)) {
    if (tag.startsWith("@_") || tag === "#text") continue;
    for (const child of toArray(value)) {
      if (child && typeof child === "object") {
        yield [localName(tag), child];
        yield* walk(child);
      } else {
        yield [localName(tag), { "#text": child }];
      }
    }
  }
}

// ---------------------------------------------------------------- buildFile
export function parseBuildFile(xmlText) {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    allowBooleanAttributes: true,
    parseTagValue: false,
    trimValues: true,
  });
  const doc = parser.parse(xmlText);

  const mod = {
    sides: [],
    predefined_setups: [],
    decks: 0,
    cards: 0,
    charts: [],
    prototypes: 0,
    maps: [],
    slots: [],
  };

  for (const [name, node] of walk(doc)) {
    if (name === "PlayerRoster") {
      mod.sides = toArray(node.entry)
        .map((e) => (typeof e === "object" ? e["#text"] : e))
        .filter(Boolean)
        .map(String);
    } else if (name === "PredefinedSetup") {
      if (node["@_useFile"] === "true" && node["@_file"]) {
        mod.predefined_setups.push({ name: node["@_name"] ?? "", file: node["@_file"] });
      }
    } else if (name === "DrawPile") mod.decks += 1;
    else if (name === "CardSlot") mod.cards += 1;
    else if (name === "PrototypeDefinition") mod.prototypes += 1;
    else if (["ChartWindow", "BrowserHelpFile", "PDFHelpFile", "HelpFile"].includes(name)) {
      mod.charts.push(node["@_name"] ?? node["@_title"] ?? node["@_fileName"] ?? name);
    }
  }

  for (const [name, node] of walk(doc)) {
    const isMap =
      name === "Map" || name === "PrivateMap" || (name.endsWith("Map") && node["@_mapName"] !== undefined);
    if (!isMap) continue;
    const m = {
      name: node["@_mapName"] ?? "",
      private: name === "PrivateMap",
      boards: [],
      setup_stacks: 0,
      at_start: [],
    };
    for (const [cn, cnode] of walk(node)) {
      if (cn === "Board") m.boards.push(parseBoard(cnode));
      else if (cn === "SetupStack" || cn === "AtStartStack") {
        m.setup_stacks += 1;
        const x = attrF(cnode, "x") ?? 0;
        const y = attrF(cnode, "y") ?? 0;
        for (const [pn, pnode] of walk(cnode)) {
          if (pn === "PieceSlot" || pn === "CardSlot") {
            m.at_start.push({
              gpid: pnode["@_gpid"] ?? "",
              name: pnode["@_entryName"] ?? "",
              x: Math.round(x),
              y: Math.round(y),
            });
          }
        }
      }
    }
    mod.maps.push(m);
  }

  // piece slots from the raw text (piece-definition bodies are not XML)
  for (const m of xmlText.matchAll(SLOT_RE)) {
    const body = unescapeXml(m[3]);
    mod.slots.push({
      name: unescapeXml(m[1]),
      gpid: m[2],
      has_img: /piece;[^;]*;[^;]*;[^;]+?\.(?:png|gif|svg|jpg);/i.test(body),
      layered: body.includes("emb2;"),
    });
  }
  return mod;
}

function parseBoard(node) {
  const b = {
    name: node["@_name"] ?? "",
    image: node["@_image"],
    width: node["@_width"],
    height: node["@_height"],
    grids: [],
  };
  for (const [name, g] of walk(node)) {
    if (name === "HexGrid") {
      let numbering = null;
      for (const [nn, nnode] of walk(g)) {
        if (nn.endsWith("GridNumbering")) {
          numbering = Object.fromEntries(
            Object.entries(nnode)
              .filter(([k]) => k.startsWith("@_"))
              .map(([k, v]) => [k.slice(2), v]),
          );
        }
      }
      b.grids.push({
        kind: "hex",
        dx: attrF(g, "dx"),
        dy: attrF(g, "dy"),
        x0: attrF(g, "x0") ?? 0,
        y0: attrF(g, "y0") ?? 0,
        sideways: g["@_sideways"] === "true",
        numbering,
      });
    } else if (name === "SquareGrid") {
      b.grids.push({
        kind: "square",
        dx: attrF(g, "dx"),
        dy: attrF(g, "dy"),
        x0: attrF(g, "x0") ?? 0,
        y0: attrF(g, "y0") ?? 0,
      });
    } else if (name === "RegionGrid") {
      const points = [];
      const names = new Set();
      for (const [rn, rnode] of walk(g)) {
        if (rn === "Region") {
          points.push([
            Math.round(attrF(rnode, "originx") ?? 0),
            Math.round(attrF(rnode, "originy") ?? 0),
          ]);
          names.add(rnode["@_name"] ?? "");
        }
      }
      names.delete("");
      names.delete("New Region");
      b.grids.push({ kind: "region", points, named: names.size });
    }
  }
  return b;
}

/**
 * Map a VASSAL HexGrid to the engine GridConfig. sideways=false (flat-top,
 * staggered columns) is the mapping the reference validated on Westwall/
 * Arnhem; sideways=true is the axis-swap mapping, flagged UNVERIFIED.
 */
export function hexgridToEngine(g) {
  let cfg, conf;
  if (!g.sideways) {
    cfg = {
      orient: "flat",
      dx: g.dx,
      dy: g.dy,
      x0: g.x0,
      y0: g.y0,
      stagger: true,
      stagger_sign: 1,
      odd_row_carry: 1,
    };
    conf = "hexgrid-direct (flat-top mapping validated on Westwall/Arnhem in the reference engine)";
  } else {
    cfg = {
      orient: "pointy",
      dx: g.dy,
      dy: g.dx,
      x0: g.y0,
      y0: g.x0,
      stagger: true,
      offset_parity: 1,
    };
    conf =
      "hexgrid-sideways (axis-swap mapping UNVERIFIED — validate against a printed hex before trusting)";
  }
  const num = g.numbering;
  cfg.provenance = num
    ? `${conf}; module numbering: first=${num.first} hType=${num.hType} vType=${num.vType} ` +
      `hOff=${num.hOff} vOff=${num.vOff} stagger=${num.stagger} — hex LABELS unverified, geometry is what matters for Tier 0`
    : `${conf}; no grid numbering in module`;
  cfg.hexnum_digits = 2;
  return cfg;
}

// ---------------------------------------------------------------- ingest
export function ingestVmod(vmodPath, opts = {}) {
  const report = { vmod: vmodPath, steps: [], problems: [], verdict: null };
  const ok = (msg) => report.steps.push(msg);
  const bad = (msg) => report.problems.push(msg);

  let entries;
  try {
    entries = unzipSync(new Uint8Array(readFileSync(vmodPath)));
  } catch (e) {
    bad(`not a readable zip: ${e.message}`);
    report.verdict = "FAIL";
    return report;
  }

  const md = entries["moduledata"] ? strFromU8(entries["moduledata"]) : "";
  const nameMatch = md.match(/<name>([^<]*)<\/name>/);
  const versionMatch = md.match(/<version>([^<]*)<\/version>/);
  const moduleName = nameMatch
    ? unescapeXml(nameMatch[1]).trim()
    : basename(vmodPath).replace(/\.vmod$/i, "");
  const slug = opts.name ?? slugify(moduleName);
  report.module = moduleName;
  report.version = versionMatch ? versionMatch[1].trim() : null;
  report.slug = slug;

  const names = Object.keys(entries);
  const images = names.filter((n) => n.startsWith("images/") && !n.endsWith("/"));
  const pdfs = names.filter((n) => n.toLowerCase().endsWith(".pdf"));
  ok(`read ${names.length} zip entries; ${images.length} images; ${pdfs.length} PDF(s)`);
  report.pdfs = pdfs;

  const bfName = ["buildFile", "buildFile.xml"].find((n) => entries[n]);
  if (!bfName) {
    bad("no buildFile in module");
    report.verdict = "FAIL";
    return report;
  }

  let mod;
  try {
    mod = parseBuildFile(strFromU8(entries[bfName]));
  } catch (e) {
    bad(`buildFile parse failed: ${e.message}`);
    report.verdict = "FAIL";
    return report;
  }
  report.build = mod;
  ok(
    `buildFile: ${mod.maps.length} map(s), ${mod.slots.length} piece slot(s), ` +
      `${mod.predefined_setups.length} bundled setup(s), ${mod.decks} deck(s), ${mod.charts.length} chart/help window(s)`,
  );

  // grid: pick a board (--board <name> or the first with a usable grid);
  // multi-board modules list every candidate in the report
  const boards = mod.maps.flatMap((m) => m.boards);
  const boardSummary = boards
    .map((b) => `'${b.name}' [${b.grids.map((g) => g.kind).join(",") || "no grid"}]`)
    .join(", ");
  if (boards.length > 1) ok(`boards: ${boardSummary} — pick one with --board <name>`);
  let chosen = null;
  if (opts.board) {
    chosen = boards.find((b) => b.name.toLowerCase().includes(String(opts.board).toLowerCase()));
    if (!chosen) bad(`--board '${opts.board}' not among: ${boardSummary}`);
    else ok(`board selected: '${chosen.name}'`);
  }
  const candidates = chosen ? [chosen] : boards;

  let grid = null;
  for (const b of candidates) {
    const hex = b.grids.find((g) => g.kind === "hex" && g.dx && g.dy);
    if (hex) {
      grid = hexgridToEngine(hex);
      ok(`hex grid on board '${b.name}': dx=${hex.dx} dy=${hex.dy} x0=${hex.x0} y0=${hex.y0} sideways=${hex.sideways}`);
      chosen = b;
      break;
    }
  }
  if (!grid) {
    // RegionGrid: robust lattice fit (the Tobruk method, ported)
    for (const b of candidates) {
      const region = b.grids.find((g) => g.kind === "region" && g.points.length >= 20);
      if (!region) continue;
      const fit = fitRegionLattice(region.points);
      if (fit) {
        const { bad: badN, n, bad_pct, ...cfg } = fit;
        grid = {
          ...cfg,
          hexnum_digits: 2,
          provenance: `lattice-fitted from ${n} RegionGrid snap points on board '${b.name}' (${badN} outliers, ${bad_pct}%) — the Tobruk method; validate against a printed hex before trusting`,
        };
        ok(`region lattice fit on board '${b.name}': ${cfg.orient} dx=${cfg.dx} dy=${cfg.dy} (${bad_pct}% outliers)`);
        chosen = b;
        break;
      }
    }
  }
  if (!grid) {
    let gridNote;
    const region = candidates.flatMap((b) => b.grids).find((g) => g.kind === "region");
    const square = candidates.flatMap((b) => b.grids).find((g) => g.kind === "square");
    if (region) {
      gridNote = `RegionGrid with ${region.points.length} snap points (${region.named} named) — too few/irregular for a lattice fit: likely a point-to-point board (author a GraphBoard config)`;
    } else if (square) {
      grid = {
        kind: "square",
        dx: square.dx,
        dy: square.dy,
        x0: square.x0,
        y0: square.y0,
        provenance: "SquareGrid from the buildFile — use the engine's SquareGrid topology",
      };
      ok(`square grid: dx=${square.dx} dy=${square.dy}`);
    } else {
      gridNote = "no grid found in buildFile — pieces still pushable, no hex snapping";
    }
    if (!grid) {
      bad(gridNote);
      grid = { orient: "flat", dx: 100, dy: 100, x0: 0, y0: 0, hexnum_digits: 2, provenance: `PLACEHOLDER — ${gridNote}` };
    }
  }

  const mapImage = (chosen ?? boards[0])?.image ?? boards.map((b) => b.image).find(Boolean) ?? null;
  const sides = mod.sides.length >= 2 ? mod.sides.slice(0, 2) : ["Side A", "Side B"];
  if (mod.sides.length >= 2) ok(`sides from PlayerRoster: ${mod.sides.join(", ")}`);
  else bad("no PlayerRoster sides found — using placeholders");

  const skeleton = {
    name: moduleName,
    ingested_from: basename(vmodPath),
    grid,
    assets: {
      map: mapImage ? `../../ingest-staging/${slug}/extracted/images/${mapImage}` : null,
      counters_dir: `../../ingest-staging/${slug}/extracted/images`,
    },
    sides: {
      order: sides,
      default: sides[1],
      detect_tokens: {},
      provenance: "order/default UNVERIFIED — set detect_tokens from counter naming",
    },
    stats: {
      patterns: [],
      default: [0, 0, 4],
      provenance: "UNVERIFIED placeholder — transcribe attack/defense/MA from the counters and rulebook",
    },
    movement: {
      impassable_terrain: ["offmap"],
      terrain_mp: {},
      default_mp: 1,
      hexside_rules: [],
      zoc: { exerts: false },
      provenance:
        "Tier 0 free play only: no terrain, no ZOC, no enforcement. Author terrain.json and rules from the rulebook to earn Tier 1.",
    },
    counters: mod.slots,
    bundled_setups: mod.predefined_setups,
    charts: mod.charts,
  };

  // ---- write outputs
  if (opts.write !== false) {
    const outDir = opts.out ?? join(opts.root ?? process.cwd(), "games", slug);
    const staging = opts.staging ?? join(opts.root ?? process.cwd(), "ingest-staging", slug);
    const extractedDir = join(staging, "extracted");
    for (const [name, data] of Object.entries(entries)) {
      if (name.endsWith("/")) continue;
      const p = join(extractedDir, name);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, data);
    }
    ok(`extracted module -> ${extractedDir}`);

    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "game.ingest.json"), JSON.stringify(skeleton, null, 1));
    writeFileSync(
      join(outDir, "ingest_summary.json"),
      JSON.stringify({ module: moduleName, version: report.version, slug, steps: report.steps, problems: report.problems }, null, 1),
    );
    if (!existsSync(join(outDir, "game.json"))) {
      writeFileSync(join(outDir, "game.json"), JSON.stringify(skeleton, null, 1));
      ok("wrote game.json (bootstrap copy — edit freely; re-ingest never overwrites it)");
    } else {
      ok("game.json already exists — left untouched (skeleton refreshed in game.ingest.json)");
    }
    writeFileSync(join(outDir, "INGEST_REPORT.md"), renderReport(report, skeleton));
    report.out = outDir;
    report.staging = staging;
  }

  report.skeleton = skeleton;
  report.verdict = report.problems.length === 0 ? "OK" : "PARTIAL";
  return report;
}

function renderReport(report, skeleton) {
  const li = (xs) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "- (none)");
  return `# Ingest report — ${report.module} v${report.version ?? "?"}

Verdict: **${report.verdict ?? "?"}** (Tier 0 bootstrap only — no rules learned, none enforced)

## What the module provided (machine-readable)
${li(report.steps)}

## Problems
${li(report.problems)}

## What a module CANNOT provide — author these from the rulebook
- [ ] terrain.json — per-hex terrain + hexside features (trace the map art)
- [ ] stats patterns — attack/defense/MA transcribed from the counters
- [ ] movement rules — terrain MP costs, hexside rules, ZOC, stacking (game.json)
- [ ] combat tables — CRT transcribed cell by cell, validated against worked examples
- [ ] scenario_*.json — starting forces, reinforcements, turns, victory conditions
- [ ] validation — grid/movement/combat checks before ANY enforcement is claimed

Tier ladder: 0 free play -> 1 movement enforced -> 2 combat enforced -> 3 AI.
A wrong gate is worse than no gate: enforce nothing you have not validated.

## Counters found: ${skeleton.counters.length}
## Bundled setups: ${skeleton.bundled_setups.map((s) => `${s.name} (${s.file})`).join(", ") || "(none)"}
## Charts/help: ${skeleton.charts.join(", ") || "(none)"}
`;
}
