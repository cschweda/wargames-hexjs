#!/usr/bin/env node
/**
 * build-shiloh.mjs — assembles the Shiloh Tier 2 encoding.
 *
 * Sources, all cited in the output:
 *  - Standard Rules config: shared with the Chickamauga encoding; the TEC
 *    and CRT printed on the Shiloh map sheet were read and matched the
 *    Chickamauga transcription cell-for-cell (columns, clamps, results).
 *  - Combat strengths: read from the module's own counter art (all units
 *    print STR only; MA is 6 across the Standard game, per the shared
 *    Chickamauga stats).
 *  - Turn structure: the map's Turn Record Track (13 GTs, GT 7 tinted
 *    NIGHT, "Union Reinf" printed at GTs 5/6/9).
 *  - Reinforcement schedule: the module setup places the reinforcement
 *    counters ON the Turn Record boxes 5/6/9 — read off their pixel
 *    positions in 'Shiloh Start.vsav'.
 *  - Victory: the 1975 folio's exclusive victory conditions per the
 *    secondary source (Wikipedia's article on the folio) — occupation of
 *    Pittsburg Landing (printed in hex 1408) + VP ratio formulas.
 *  - Everything uncertain is in source_defects with its authority.
 */
import { readFileSync, writeFileSync } from "node:fs";

const DIR = "games/shiloh";
const chick = JSON.parse(readFileSync("games/blue-and-gray-chickamauga/game.json", "utf-8"));
const scen = JSON.parse(readFileSync(`${DIR}/scenario_start.json`, "utf-8"));

// ---------------------------------------------------------------- stats
// [slot -> printed strength]; read from counter art (see docs/… montages).
// B&G Standard: attack = defense = printed strength, MA 6 for every unit.
const STR = {
  // CSA at-start (gray counters; save names spell out what the art abbreviates)
  "Anderson s": 6, "Bowen s": 6, "Chalmers s": 7, "Cleburne": 9, "Gibson s": 6,
  "Gladden s": 7, "Hindman s": 6, "Jackson s": 6, "Johnson s": 6, "Pond s": 6,
  "Russell s": 6, "Statham s": 9, "Stephens s": 5, "Stewart s": 6, "Trabue s": 9,
  "Wood s": 9,
  "1/I Artillery s": 2, "1/II Artillery s": 1, "2/I Artillery s": 2, "2/II Artillery s": 3,
  "III Artillery s": 4, "Army Artillery s": 2, "Reserve Artillery s": 4,
  "Army Cavalry s": 3, "I Corps Cavalry s": 2,
  // Union at-start ('s ' image prefix; slots like '1/1 s')
  "1/1 s": 6, "1/2 s": 6, "1/3 s": 5, "1/4 s": 6, "1/5 s": 5, "1/6 s": 6,
  "2/1 s": 6, "2/2 s": 8, "2/4 s": 6, "2/5 s": 5, "2/6 s": 5,
  "3/1 s": 6, "3/2 s": 8, "3/4 s": 6, "3/5 s": 5,
  "4/5 s": 5, "5/2 s": 6, "6 s": 5,
  "1A s": 4, "2A s": 4, "4A s": 3, "5A s": 3, "6A s": 2, "Army A s": 5,
  "Army s": 3,
  "3C s": 1, "4C s": 1, "5C s": 1, "6C s": 1,
  Tyler: 2,
  // Union reinforcements (module pool on the Turn Record boxes)
  "10/4 s": 5, "19/4 s": 5, "22/4 s": 5, "11/5 s": 6, "14/5 s": 5,
  "4/2 s": 6, "6/2 s": 6, "2/3 s": 5, "3/3 s": 5,
  "5A r s": 3, "3A s": 2, "2bA s": 1,
};

// class by slot-name shape (verified against the counter art symbols)
const clsOf = (slot) => {
  if (slot === "Tyler") return "gunboat";
  if (/art|(^|[ /])\d?b?A( |$)/i.test(slot)) return "artillery";
  if (/cav|(^|[ ])\dC( |$)/i.test(slot)) return "cavalry";
  return "inf";
};

// ---------------------------------------------------------------- scenario
const drop = new Set(["GT", "gt"]);
// three pool pieces sit ON Turn Record boxes with main-window coordinates
// (col 21 = the track column; row 7 ≈ box 6, row 10 ≈ box 9): reinforcements
const poolBySlot = { "3C s": 6, "1/3 s": 6, "5/2 s": 9 };
const units = scen.units
  .filter((u) => !drop.has(u.slot) && !/^gt\b/i.test(u.slot) && u.img !== "gt.png")
  .filter((u) => !(u.slot in poolBySlot))
  .map((u) => {
    const str = STR[u.slot] ?? null;
    const out = {
      ...u,
      str: str ?? u.str,
      cls: clsOf(u.slot),
      side: u.slot === "Tyler" ? "Union" : u.side,
    };
    if (u.slot === "Tyler") {
      // the module parks the gunboat at the sheet margin; placed on the river
      // beside Pittsburg Landing (inference, registered in source_defects)
      out.hex = [16, 7];
    }
    return out;
  });
const unknownStr = units.filter((u) => u.str == null).map((u) => u.slot);

// reinforcements: module pool positions -> Turn Record boxes 5 / 6 / 9
const NW_ROAD = [[9, 1]]; // 'UNION' printed at the top-edge Savannah road
const VIA_RIVER = [
  [14, 8], // Pittsburg Landing (steamer arrival)
  [19, 4], // 'UNION' printed on the east-bank road (then the 1509-1709 ferry)
];
const R = (id, slot, due, entry, img) => ({
  id, slot, side: "Union", img, str: STR[slot], cls: clsOf(slot), due, entry,
});
const reserve = [
  R("r501", "10/4 s", 5, VIA_RIVER, "s 10-4.png"),
  R("r601", "4/2 s", 6, VIA_RIVER, "s 4-2.png"),
  R("r602", "3/3 s", 6, NW_ROAD, "s 3-3.png"),
  R("r603", "22/4 s", 6, VIA_RIVER, "s 22-4.png"),
  R("r604", "11/5 s", 6, VIA_RIVER, "s 11-5.png"),
  R("r605", "14/5 s", 6, VIA_RIVER, "s 14-5.png"),
  R("r606", "5A r s", 6, VIA_RIVER, "s 5a.png"),
  R("r607", "19/4 s", 6, VIA_RIVER, "s 19-4.png"),
  R("r608", "3A s", 6, NW_ROAD, "s 3a.png"),
  R("r609", "2/3 s", 6, NW_ROAD, "s 2-3.png"),
  R("r901", "6/2 s", 9, VIA_RIVER, "s 6-2.png"),
  R("r902", "2bA s", 9, VIA_RIVER, "s 2aa.png"),
  // pool pieces parked on track boxes with main-window coordinates
  R("r610", "3C s", 6, NW_ROAD, "s 3c.png"),
  R("r611", "1/3 s", 6, NW_ROAD, "s 1-3.png"),
  R("r903", "5/2 s", 9, VIA_RIVER, "s 5-2.png"),
];

const scenario = {
  name: "Shiloh — The Battle for Tennessee, 6-7 April 1862 (historical start)",
  mode: "encoded",
  game: {
    turns: 13,
    first_player: "Confederate",
    turn_labels: Array.from({ length: 13 }, (_, i) => (i === 6 ? "GT 7 (Night)" : `GT ${i + 1}`)),
  },
  units,
  reserve,
  vp: {
    per_enemy_csp_eliminated: 1,
    start_occupation: { union: ["1408"] },
    winner_rule: {
      kind: "shiloh_1975",
      landing: "1408",
      csa_ratio: 2,
      union_frac: 0.5,
      cite: "1975 folio exclusive victory: CSA wins with VP >= 2x Union, or holding Pittsburg Landing (1408) with VP >= Union; Union wins holding the Landing with VP > half CSA; otherwise a draw [secondary source]",
    },
  },
  rules_scope:
    "Blue & Gray Standard Rules (movement, ZOC, stacking, mandatory combat, CRT, artillery bombardment, retreats/advances) fully enforced; Shiloh exclusives per the register in game.json.",
  provenance:
    "At-start positions from the module's own 'Shiloh Start.vsav' (print-verified grid); strengths read from the counter art; reinforcement turns from the module's Turn-Record-box placements matching the printed track labels; entry hexes from the 'UNION' labels printed on the map edge.",
};

// ---------------------------------------------------------------- game.json
const shilohHexsideRules = [
  {
    feature: "creek",
    value: true,
    effect: "prohibit",
    unless: "crossing",
    cite: "[TEC on the map] Creek Hexside: may only cross at bridges (or fords); may only attack across bridges (or fords)",
  },
  {
    feature: "road",
    value: true,
    effect: "override",
    mp: 1,
    cite: "[TEC] Road Hex: 1 MP; negates effect of other terrain in hex if entered through road hexside",
  },
  {
    feature: "ford",
    value: true,
    effect: "add",
    mp: 1,
    cite: "[TEC] Ford Hexside: 1 MP additional to cross",
  },
  {
    feature: "ferry",
    value: true,
    effect: "override",
    mp: 3,
    cite: "[TEC] River Ferry Hexside (Shiloh, Antietam only): 3 MP (see 5.24); attack not allowed",
  },
];

const game = {
  name: "Blue & Gray — Shiloh: The Battle for Tennessee (SPI 1975)",
  tier: 2,
  tier_note:
    "Tier 2: Standard Rules movement + combat fully enforced. Shiloh exclusives NOT enforced (see source_defects): the Union first-two-turn withdrawal compulsion, gunboat fire, leader counters, Attack Effectiveness [11.0, optional].",
  grid: {
    ...JSON.parse(readFileSync(`${DIR}/game.json`, "utf-8")).grid,
    provenance:
      "module buildFile HexGrid (dx=95.1 dy=120 x0=14 y0=42, board 'Shiloh'); print-validated: 6 hex-number anchors read off the scan match, and all 54 at-start positions from the module setup resolve to labeled hexes",
  },
  assets: { map: "assets/Shiloh map.png", counters_dir: "assets/counters_dir" },
  ui: { counter_px: 75 },
  terrain_file: "terrain.json",
  scenario: "scenario_start.json",
  sides: {
    order: ["Union", "Confederate"],
    default: "Union",
    labels: { Union: "Union", Confederate: "Confederate" },
    detect_tokens: {},
  },
  stats: {
    patterns: Object.entries(STR)
      .sort((a, b) => b[0].length - a[0].length)
      .map(([slot, s]) => [slot, slot === "Tyler" ? [0, s, 0] : [s, s, 6]]),
    default: [0, 0, 6],
    provenance:
      "strengths read from the module's counter art (montage-verified, every counter); B&G Standard: att = def = printed strength, MA 6 universally (matches the validated Chickamauga stats); Tyler the gunboat is encoded inert [0,2,0] pending its exclusive rules",
  },
  classes: {
    artillery: Object.keys(STR).filter((s) => clsOf(s) === "artillery"),
    cavalry: Object.keys(STR).filter((s) => clsOf(s) === "cavalry"),
    gunboat: ["Tyler"],
  },
  movement: {
    impassable_terrain: ["offmap", "water"],
    terrain_mp: { clear: 1, forest: 3, rough: 3, forest_rough: 6, ferry_water: 99 },
    default_mp: 1,
    hexside_rules: shilohHexsideRules,
    zoc: {
      exerts: true,
      stop_on_enter: true,
      locked_at_start: true,
      blocked_by_prohibited_hexsides: true,
      blocked_by_side_features: [{ feature: "ferry", value: true }],
      exempt_classes: ["gunboat"],
      cite: chick.movement.zoc.cite + " — shared Standard Rules; ferry hexsides never carry ZOC (attack not allowed across them per the TEC)",
    },
    stacking: { max: 2, exempt_classes: [], cite: chick.movement.stacking.cite },
    class_rules: {
      gunboat: { no_stack: true, cite: "gunboat encoded inert pending exclusive rules (see source_defects)" },
    },
    contact_blocked_features: ["ferry"],
    pass_through_friendly: true,
    night: {
      turns: [7],
      cite: "[10.x Standard + the map's Turn Record Track: GT 7 tinted NIGHT] no combat of any kind; may not enter an enemy ZOC",
    },
  },
  combat: {
    ...chick.combat,
    provenance:
      "shared Standard Rules: the CRT and TEC printed on the Shiloh map sheet were read and matched the Chickamauga transcription exactly (same 10 columns, same 60 cells, same 6-1/1-5 clamps, same doubling); artillery/mandatory/retreat/advance sections carry over verbatim",
  },
  credits: {
    game: {
      title: "Shiloh: The Battle for Tennessee, 6-7 April 1862",
      publisher: "Simulations Publications, Inc. (SPI), 1975 — Blue & Gray quad",
    },
    module:
      "'Blue and Gray Complete' VASSAL module v1.0 (William Hay archive; 2.x modules by Stephen Oliver), hosted at vassalengine.org",
  },
  source_defects: {
    note: "Register of gaps and inferences in THIS encoding (not defects in the printed game). Authority ladder: printed-on-map > module data > secondary source > inference — anything below 'printed' stays unenforced or is marked here.",
    list: [
      {
        id: "union-withdrawal-compulsion-unenforced",
        kind: "unenforced_exclusive",
        defect: "The exclusive rules compel all Union units not adjacent to an enemy to move one hex north/northeast during GTs 1-2 (the surprise).",
        resolution: "NOT enforced — umpire it yourself; the AI ignores it. Enforcement needs the rules folder for the exact wording.",
        authority: "secondary source (Wikipedia)",
      },
      {
        id: "gunboat-rules-unencoded",
        kind: "unenforced_exclusive",
        defect: "USS Tyler is on the map (the module places it in the river) but its exclusive fire rules are unavailable.",
        resolution: "Encoded inert: MA 0, defense 2, exerts no ZOC, never attacked (river adjacency is not contact); it scores nothing.",
        authority: "declared umpired",
      },
      {
        id: "reinforcement-schedule-inference",
        kind: "inference",
        defect: "Per-unit arrival turns are not machine-readable.",
        resolution: "Module setup places the 12 reinforcement counters ON Turn Record boxes 5/6/9, matching the track's printed 'Union Reinf' labels — encoded accordingly. Entry hexes from the 'UNION' labels printed at the map edges (0901 road; 1904 east road; 1408 Pittsburg Landing for steamer arrivals).",
        authority: "module data + printed track",
      },
      {
        id: "ferry-crossing-model",
        kind: "inference",
        defect: "[5.24]'s exact ferry procedure is in the unavailable rules folder; the TEC prints 'River Ferry Hexside: 3 MP; attack not allowed'.",
        resolution: "Hex 1608 is enterable ONLY via the two ferry hexsides at 3 MP each (bank-to-bank = 6 MP); units may end mid-crossing; no ZOC and no combat contact across ferry hexsides.",
        authority: "printed TEC + inference",
      },
      {
        id: "first-player-inference",
        kind: "inference",
        defect: "The rules folder naming the first player is unavailable.",
        resolution: "Confederate moves first: the CSA is the dawn attacker, the Union withdrawal compulsion presumes it, and the Chickamauga precedent names the historical attacker first.",
        authority: "inference (history + series precedent)",
      },
      {
        id: "victory-secondary-source",
        kind: "inference",
        defect: "The exclusive victory text is in the unavailable folder.",
        resolution: "Encoded from the secondary source: CSA VP>=2x Union, or Landing+VP>=Union; Union: Landing + VP > half CSA; else draw. Landing = hex 1408 (printed on the map).",
        authority: "secondary source (Wikipedia) + printed map label",
      },
      {
        id: "attack-effectiveness-optional",
        kind: "unenforced_optional",
        defect: "[11.0] Attack Effectiveness (Ar bars further attacks that day) is an optional Standard rule.",
        resolution: "Not enforced, same as the Chickamauga encoding.",
        authority: "shared Standard precedent",
      },
      {
        id: "leaders-unencoded",
        kind: "unenforced_exclusive",
        defect: "Five CSA leader counters (Johnston, Beauregard-side commands) ship with the module but have no Standard rules.",
        resolution: "Excluded from the scenario.",
        authority: "declared umpired",
      },
      {
        id: "terrain-machine-traced",
        kind: "provenance",
        defect: "Hex terrain and hexside features are machine-traced from the scan (tools/ingest/src/tracesides.mjs) with manual overrides for the bridge, two fords and the ferry.",
        resolution: "Proofed via the rendered overlay (creek chains continuous, road network connected, crossings verified at zoom); residual risk: individual forest/clear edges. The Art/Data toggle shows the data over the very scan it came from.",
        authority: "traced + spot-proofed",
      },
    ],
  },
};

writeFileSync(`${DIR}/game.json`, JSON.stringify(game, null, 1));
writeFileSync(`${DIR}/scenario_start.json`, JSON.stringify(scenario, null, 1));
console.log(`units: ${units.length} (dropped ${scen.units.length - units.length})`);
console.log(`unknown strengths: ${unknownStr.length ? unknownStr.join(", ") : "none"}`);
console.log(`reserve: ${reserve.length} | stats patterns: ${game.stats.patterns.length}`);
