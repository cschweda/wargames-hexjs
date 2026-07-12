import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { decodeSaved, encodeSaved, parseSavePieces, readVsav } from "../src/vsav.mjs";

const ESC = "\x1b";

// Synthetic save stream in the exact command grammar engine/make_save.py
// writes and engine/board.py / inspect_save parse:
//   piece:  +/<id>/<kind>;...\tpiece;<clone>;<del>;<img>;<name>/<state...>
//   stack:  +/<id>/stack/<map>;<x>;<y>;<memberId>[;<memberId>...]\
// "/" inside piece-type fields (image paths) is escaped as "\/".
const PIECE_CMDS = [
  // 3.2-era BasicPiece state "false;<map>;1;<x>,<y>", map id present
  "+/70001/mark;g1\tpiece;;;wf\\/ge_346.png;3-4-6 Inf/\tfalse;Map0;1;1425,2010",
  // 3.2-era singleton form: EMPTY map field (and a latin-1 name)
  "+/70002/mark;g2\tpiece;;;wf\\/ge_468.png;4-6-8 Pz Grün/\tfalse;;1;1425,2010",
  // slot-style BasicPiece state "<map>;<x>;<y>;<gpid>", emb2 layer trait outermost
  "+/1000000000001/emb2;Activate;128;A;;128;;;128;;;;1;false;0;0;ge\\/pz3.png,ge\\/pz3x.png;3,3x;true;;;;false;;1;1;true;;;;;;\tpiece;;;ge\\/pz3.png;Panzer III H/1\t\\\tMap0;5320;1980;580",
  // unplaced (make_save's "null;0;0;" marker) with a BLANK BasicPiece image
  // (VASL squads ship no BasicPiece art — it all comes from layers)
  "+/1000000000002/emb2;Activate;128;A;;128;;;128;;;;1;false;0;0;ru\\/r467.png,ru\\/r467x.png;467,467x;true;;;;false;;1;1;true;;;;;;\tpiece;;;;4-6-7 1sq/-1\t1\tnull;0;0;",
  // own state unplaced, but a stack member: position backfills from the stack
  "+/70005/mark;g5\tpiece;;;wf\\/hq_7a.png;HQ 7A/\tnull;0;0;",
];
const STACK_CMD = "+/900001/stack/Map0;1425;2010;70001;70002;70005\\";
const SAVE_PLAIN = [
  "begin_save",
  ...PIECE_CMDS,
  STACK_CMD,
  "Map0BoardPicker\tWestwall\t0\t0",
  "end_save",
].join(ESC);

// ---------------------------------------------------------------- codec
describe("decodeSaved / encodeSaved", () => {
  it("encodes the documented format: !VCSK + 2-hex key + lowercase hex body", () => {
    // 'A' (0x41) ^ 0xa3 = 0xe2, 'B' (0x42) ^ 0xa3 = 0xe1
    expect(encodeSaved("AB", 0xa3)).toBe("!VCSKa3e2e1");
  });

  it("round-trips latin-1 text, non-ASCII bytes included, across keys", () => {
    const plain = `begin_save${ESC}+/1/mark;x\tpiece;;;a.png;Élite ÿ/\x00${ESC}end_save`;
    for (const key of [0xa3, 0x5e, 0x07]) {
      const enc = encodeSaved(plain, key);
      expect(enc.startsWith("!VCSK" + key.toString(16).padStart(2, "0"))).toBe(true);
      expect(enc.slice(5)).toMatch(/^[0-9a-f]+$/);
      expect(decodeSaved(enc)).toBe(plain);
    }
  });

  it("decodes uppercase hex too", () => {
    expect(decodeSaved("!VCSKA3E2E1")).toBe("AB");
  });

  it("rejects streams without the !VCSK header", () => {
    expect(() => decodeSaved("PK\x03\x04whatever")).toThrow(/!VCSK/);
  });

  it("rejects non-latin-1 plaintext and out-of-range keys on encode", () => {
    expect(() => encodeSaved("€", 0xa3)).toThrow(RangeError);
    expect(() => encodeSaved("ok", 0x1a3)).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------- readVsav
describe("readVsav", () => {
  it("reads a modern 3-entry zip and reports the key", () => {
    const zip = zipSync({
      moduledata: strToU8("<data version=\"1\"/>"),
      savedata: strToU8("<data version=\"1\"/>"),
      savedGame: strToU8(encodeSaved(SAVE_PLAIN, 0xa3)),
    });
    const { plain, key } = readVsav(zip);
    expect(key).toBe(0xa3);
    expect(plain).toBe(SAVE_PLAIN);
    expect(parseSavePieces(plain)).toHaveLength(5); // codec + parser compose
  });

  it("reads a zip missing moduledata/savedata", () => {
    const zip = zipSync({ savedGame: strToU8(encodeSaved(SAVE_PLAIN, 0x2b)) });
    const { plain, key } = readVsav(zip);
    expect(key).toBe(0x2b);
    expect(plain).toBe(SAVE_PLAIN);
  });

  it("falls back to a bare pre-3.x !VCSK stream (not a zip)", () => {
    const bytes = strToU8(encodeSaved(SAVE_PLAIN, 0xa3)); // ASCII-only, so utf-8 == latin-1
    const { plain, key } = readVsav(bytes);
    expect(key).toBe(0xa3);
    expect(plain).toBe(SAVE_PLAIN);
  });

  it("throws on a real zip that has no savedGame entry", () => {
    const zip = zipSync({ moduledata: strToU8("<data/>") });
    expect(() => readVsav(zip)).toThrow(/savedGame/);
  });

  it("throws on bytes that are neither a zip nor a !VCSK stream", () => {
    expect(() => readVsav(strToU8("just some text"))).toThrow(/!VCSK/);
  });
});

// ---------------------------------------------------------------- parser
describe("parseSavePieces", () => {
  const pieces = parseSavePieces(SAVE_PLAIN);

  it("finds every piece command, in stream order, and nothing else", () => {
    expect(pieces.map((p) => p.id)).toEqual([
      "70001",
      "70002",
      "1000000000001",
      "1000000000002",
      "70005",
    ]);
  });

  it("extracts id/kind, unescaped image + name, and 3.2-era positions", () => {
    expect(pieces[0]).toEqual({
      id: "70001",
      kind: "mark",
      name: "3-4-6 Inf",
      img: "wf/ge_346.png",
      x: 1425,
      y: 2010,
      map: "Map0",
      inStack: true,
    });
    // singleton form: empty map field stays null, position still parses
    expect(pieces[1]).toEqual({
      id: "70002",
      kind: "mark",
      name: "4-6-8 Pz Grün",
      img: "wf/ge_468.png",
      x: 1425,
      y: 2010,
      map: null,
      inStack: true,
    });
  });

  it("extracts slot-style positions ('<map>;<x>;<y>;<gpid>')", () => {
    expect(pieces[2]).toEqual({
      id: "1000000000001",
      kind: "emb2",
      name: "Panzer III H",
      img: "ge/pz3.png",
      x: 5320,
      y: 1980,
      map: "Map0",
      inStack: false,
    });
  });

  it("leaves unparsed fields null ('null;0;0;' unplaced state, blank image)", () => {
    expect(pieces[3]).toEqual({
      id: "1000000000002",
      kind: "emb2",
      name: "4-6-7 1sq",
      img: null,
      x: null,
      y: null,
      map: null,
      inStack: false,
    });
  });

  it("backfills a stack member's position from its stack command", () => {
    expect(pieces[4]).toEqual({
      id: "70005",
      kind: "mark",
      name: "HQ 7A",
      img: "wf/hq_7a.png",
      x: 1425,
      y: 2010,
      map: "Map0",
      inStack: true,
    });
  });

  it("flags stack membership exactly per the stack command's member list", () => {
    expect(pieces.map((p) => p.inStack)).toEqual([true, true, false, false, true]);
  });
});
