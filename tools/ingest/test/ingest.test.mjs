import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { hexgridToEngine, ingestVmod, parseBuildFile, slugify } from "../src/ingest.mjs";

// Synthetic module in the documented VASSAL buildFile format (the shapes
// engine/ingest.py parses): PlayerRoster, Map/Board/HexGrid + numbering,
// SetupStack, PredefinedSetup, ChartWindow, PieceSlots with art references.
const BUILDFILE = `<?xml version="1.0" encoding="UTF-8"?>
<VASSAL.build.GameModule ModuleOther="" VassalVersion="3.6.7" name="Test Battle" version="1.2">
  <VASSAL.build.module.PlayerRoster buttonKeyStroke="" buttonText="Retire">
    <entry>Blue</entry>
    <entry>Gray</entry>
  </VASSAL.build.module.PlayerRoster>
  <VASSAL.build.module.Map mapName="Main Map">
    <VASSAL.build.module.map.boardPicker.Board image="map.png" name="Board 1" reversible="false" width="1200" height="900">
      <VASSAL.build.module.map.boardPicker.board.HexGrid cornersLegal="false" dotsVisible="false" dx="96.0" dy="119.0" edgesLegal="false" sideways="false" snapTo="true" visible="false" x0="60" y0="60">
        <VASSAL.build.module.map.boardPicker.board.mapgrid.HexGridNumbering first="H" hDescend="false" hDrawOff="0" hLeading="1" hOff="1" hType="N" stagger="true" vDescend="false" vDrawOff="32" vLeading="1" vOff="1" vType="N" visible="false"/>
      </VASSAL.build.module.map.boardPicker.board.HexGrid>
    </VASSAL.build.module.map.boardPicker.Board>
    <VASSAL.build.module.map.SetupStack name="start" owningBoard="Board 1" useGridLocation="false" x="288" y="416">
      <VASSAL.build.widget.PieceSlot entryName="B Inf 1" gpid="11" height="56" width="56">+/null/prototype;Basic Piece\tpiece;;;b_inf_1.png;B Inf 1/\t\\\tnull;0;0;11;0</VASSAL.build.widget.PieceSlot>
    </VASSAL.build.module.map.SetupStack>
  </VASSAL.build.module.Map>
  <VASSAL.build.module.PredefinedSetup file="setup_campaign.vsav" isMenu="false" name="Campaign Game" useFile="true"/>
  <VASSAL.build.module.ChartWindow name="CRT &amp; TEC">
    <VASSAL.build.widget.Chart chartName="CRT" fileName="crt.png"/>
  </VASSAL.build.module.ChartWindow>
  <VASSAL.build.widget.PieceSlot entryName="G Inf 1" gpid="12" height="56" width="56">+/null/prototype;Basic Piece\tpiece;;;g_inf_1.png;G Inf 1/\t\\\tnull;0;0;12;0</VASSAL.build.widget.PieceSlot>
</VASSAL.build.GameModule>`;

const MODULEDATA = `<?xml version="1.0" encoding="UTF-8"?>
<data version="1">
  <version>1.2</version>
  <VassalVersion>3.6.7</VassalVersion>
  <name>Test Battle</name>
  <description>Fixture module</description>
</data>`;

// 1x1 transparent PNG
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

function makeVmod(dir) {
  const zip = zipSync({
    buildFile: strToU8(BUILDFILE),
    moduledata: strToU8(MODULEDATA),
    "images/map.png": PNG,
    "images/b_inf_1.png": PNG,
    "images/g_inf_1.png": PNG,
    "rules.pdf": strToU8("%PDF-1.4 fixture"),
  });
  const p = join(dir, "TestBattle_v1.2.vmod");
  writeFileSync(p, zip);
  return p;
}

describe("parseBuildFile", () => {
  const mod = parseBuildFile(BUILDFILE);

  it("reads sides, setups, charts and maps", () => {
    expect(mod.sides).toEqual(["Blue", "Gray"]);
    expect(mod.predefined_setups).toEqual([{ name: "Campaign Game", file: "setup_campaign.vsav" }]);
    expect(mod.charts).toContain("CRT & TEC");
    expect(mod.maps).toHaveLength(1);
    expect(mod.maps[0].setup_stacks).toBe(1);
    expect(mod.maps[0].at_start[0]).toMatchObject({ name: "B Inf 1", gpid: "11", x: 288, y: 416 });
  });

  it("reads the hex grid with numbering", () => {
    const grid = mod.maps[0].boards[0].grids[0];
    expect(grid).toMatchObject({ kind: "hex", dx: 96, dy: 119, x0: 60, y0: 60, sideways: false });
    expect(grid.numbering.first).toBe("H");
  });

  it("enumerates piece slots with art detection", () => {
    expect(mod.slots).toHaveLength(2);
    expect(mod.slots.map((s) => s.name)).toEqual(["B Inf 1", "G Inf 1"]);
    expect(mod.slots.every((s) => s.has_img)).toBe(true);
  });
});

describe("hexgridToEngine", () => {
  it("maps sideways=false to the validated flat-top config", () => {
    const cfg = hexgridToEngine({ dx: 96, dy: 119, x0: 60, y0: 60, sideways: false, numbering: null });
    expect(cfg).toMatchObject({
      orient: "flat",
      dx: 96,
      dy: 119,
      x0: 60,
      y0: 60,
      stagger: true,
      stagger_sign: 1,
      odd_row_carry: 1,
    });
  });
  it("maps sideways=true to the axis-swapped pointy config, flagged unverified", () => {
    const cfg = hexgridToEngine({ dx: 161, dy: 186, x0: 36, y0: 7, sideways: true, numbering: null });
    expect(cfg).toMatchObject({ orient: "pointy", dx: 186, dy: 161, x0: 7, y0: 36 });
    expect(cfg.provenance).toContain("UNVERIFIED");
  });
});

describe("ingestVmod end-to-end", () => {
  it("bootstraps a game directory from a synthetic module", () => {
    const dir = mkdtempSync(join(tmpdir(), "wargame-ingest-"));
    const vmod = makeVmod(dir);
    const report = ingestVmod(vmod, { root: dir });

    expect(report.verdict).toBe("OK");
    expect(report.module).toBe("Test Battle");
    expect(report.slug).toBe("test-battle");
    expect(report.skeleton.grid.orient).toBe("flat");
    expect(report.skeleton.sides.order).toEqual(["Blue", "Gray"]);
    expect(report.skeleton.counters).toHaveLength(2);
    expect(report.pdfs).toEqual(["rules.pdf"]);

    const out = join(dir, "games", "test-battle");
    const game = JSON.parse(readFileSync(join(out, "game.json"), "utf-8"));
    expect(game.grid.dx).toBe(96);
    expect(existsSync(join(out, "INGEST_REPORT.md"))).toBe(true);
    expect(existsSync(join(dir, "ingest-staging", "test-battle", "extracted", "images", "map.png"))).toBe(true);

    const reportMd = readFileSync(join(out, "INGEST_REPORT.md"), "utf-8");
    expect(reportMd).toContain("What a module CANNOT provide");

    // re-ingest never clobbers an authored game.json
    writeFileSync(join(out, "game.json"), JSON.stringify({ authored: true }));
    ingestVmod(vmod, { root: dir });
    expect(JSON.parse(readFileSync(join(out, "game.json"), "utf-8"))).toEqual({ authored: true });
  });

  it("fails honestly on a non-module", () => {
    const dir = mkdtempSync(join(tmpdir(), "wargame-ingest-"));
    const bad = join(dir, "not-a-module.vmod");
    writeFileSync(bad, "hello");
    const report = ingestVmod(bad, { root: dir });
    expect(report.verdict).toBe("FAIL");
  });
});

describe("slugify", () => {
  it("normalizes module names", () => {
    expect(slugify("Blue & Gray: Chickamauga!")).toBe("blue-gray-chickamauga");
    expect(slugify("")).toBe("module");
  });
});
