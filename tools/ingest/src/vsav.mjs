/**
 * VASSAL .vsav codec + save-stream piece parser — semantics ported from the
 * MIT-licensed vsav-engine reference: engine/vsav.py (the !VCSK codec),
 * ingest.py read_any_save/inspect_save (decode fallbacks and the
 * PIECE/STACK/POS32 regexes), engine/board.py (the full-fidelity piece
 * parse, including stack-position backfill) and engine/make_save.py (the
 * writer grammar the parse mirrors). Read-only: no save write-back.
 *
 * A .vsav is a zip of three entries — moduledata, savedata, savedGame —
 * where savedGame is obfuscated as "!VCSK" + 2-hex-digit XOR key +
 * hex-encoded body (latin-1 semantics: byte values map 1:1 to char codes).
 * Some modules strip moduledata/savedata; pre-3.x saves are the bare
 * "!VCSK" stream with no zip around it.
 *
 * The decoded plaintext is a stream of ESC (\x1b)-separated commands:
 *
 *   piece  +/<id>/<kind>;...\tpiece;<clone>;<del>;<img>;<name>/<state...>
 *          The BasicPiece segment "piece;;;<img>;<name>/" is the LAST such
 *          segment in the command (innermost trait); "/" inside its fields
 *          is escaped as "\/". The BasicPiece state — the LAST state
 *          token — carries the position, in one of two layouts:
 *            3.2-era     "false;<map>;1;<x>,<y>"  (map empty for singletons)
 *            slot-style  "<map>;<x>;<y>;<gpid>"   ("null;0;0;" = unplaced)
 *   stack  +/<id>/stack/<map>;<x>;<y>;<memberId>[;<memberId>...]\
 */
import { unzipSync } from "fflate";

const ESC = "\x1b";

// Reference regexes (ingest.py PIECE_RE / STACK_RE / POS32_RE). POS32_RE
// additionally captures the map field here — it accepts exactly the same
// strings as the reference form "false;[^;]*;1;(-?\d+),(-?\d+)".
const PIECE_RE = /^\+\/(\d+)\/(\w+);/;
const STACK_RE = /^\+\/(\d+)\/stack\/([^;]+);(-?\d+);(-?\d+)((?:;\d+)*)\\*$/;
// the reference wrote "false;<map>;1;<x>,<y>"; VASSAL 3.6-era saves write
// "true;..." for on-map pieces — accept both booleans
const POS32_RE = /(?:true|false);([^;]*);1;(-?\d+),(-?\d+)/;
// inspect_save's generic slot-style state "[;\t]<map>;<x>;<y>;<gpid>", with
// the map captured. make_save writes "null;0;0;<gpid>" for unplaced pieces,
// so a map of "null" means "no position".
const SLOT_POS_RE = /[;\t]([^;\t]+);(-?\d+);(-?\d+);\d*(?:[\t\\]|$)/g;
// make_save set_basic_piece: BasicPiece type "piece;<clone>;<del>;<img>;<name>/".
// The LAST match in a command is the BasicPiece (innermost trait) — earlier
// traits may contain lookalikes.
const BASIC_RE = /piece;([^;]*);([^;]*);((?:\\.|[^;\/])*);((?:\\.|[^\/;])*)\//g;

// ---------------------------------------------------------------- latin-1
/** Bytes -> string, one char per byte (Python bytes.decode("latin-1")). */
function latin1FromBytes(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return s;
}

// ---------------------------------------------------------------- codec
/**
 * Decode an obfuscated savedGame stream: "!VCSK" + 2-hex-digit XOR key +
 * hex body. Returns the plaintext command stream (engine/vsav.py
 * decode_saved).
 * @param {string} raw
 * @returns {string}
 */
export function decodeSaved(raw) {
  if (!raw.startsWith("!VCSK")) {
    throw new Error("not an obfuscated VASSAL save (no !VCSK header)");
  }
  if (!/^[0-9a-fA-F]{2}$/.test(raw.slice(5, 7))) {
    throw new Error(`bad !VCSK key: ${JSON.stringify(raw.slice(5, 7))}`);
  }
  const key = parseInt(raw.slice(5, 7), 16);
  const body = raw.slice(7);
  if (!/^[0-9a-fA-F]*$/.test(body)) {
    throw new Error("savedGame body is not hex");
  }
  const out = new Uint8Array(Math.ceil(body.length / 2));
  for (let i = 0; i < body.length; i += 2) {
    out[i >> 1] = parseInt(body.slice(i, i + 2), 16) ^ key;
  }
  return latin1FromBytes(out);
}

/**
 * Inverse of decodeSaved (engine/vsav.py encode_saved) — each module writes
 * saves with its own key (Westwall uses 0xA3). Exists for round-trip tests.
 * @param {string} plain latin-1 text (char codes must be <= 0xff)
 * @param {number} key XOR key, integer 0..255
 * @returns {string}
 */
export function encodeSaved(plain, key) {
  if (!Number.isInteger(key) || key < 0 || key > 0xff) {
    throw new RangeError(`XOR key must be an integer in 0..255, got ${key}`);
  }
  const hex = new Array(plain.length);
  for (let i = 0; i < plain.length; i++) {
    const b = plain.charCodeAt(i);
    if (b > 0xff) {
      throw new RangeError(`non-latin-1 char U+${b.toString(16)} at index ${i}`);
    }
    hex[i] = ((b ^ key) & 0xff).toString(16).padStart(2, "0");
  }
  return "!VCSK" + key.toString(16).padStart(2, "0") + hex.join("");
}

/**
 * Decode any VASSAL save generation (ingest.py read_any_save): modern
 * 3-entry zip, zip missing moduledata/savedata (some modules strip them),
 * or the pre-3.x form — a bare obfuscated "!VCSK" stream, no zip at all.
 * @param {Uint8Array} bytes raw .vsav file contents
 * @returns {{ plain: string, key: number }}
 */
export function readVsav(bytes) {
  let entries = null;
  try {
    entries = unzipSync(bytes);
  } catch {
    // not a zip — treat the whole buffer as a bare latin-1 stream below
  }
  let raw;
  if (entries) {
    if (!entries.savedGame) throw new Error("zip save has no savedGame entry");
    raw = latin1FromBytes(entries.savedGame);
  } else {
    raw = latin1FromBytes(bytes);
  }
  if (!raw.startsWith("!VCSK")) {
    throw new Error("not an obfuscated VASSAL save (no !VCSK header)");
  }
  return { plain: decodeSaved(raw), key: parseInt(raw.slice(5, 7), 16) };
}

// ---------------------------------------------------------------- parsing
/** Last match of a /g regex in s, or null (matchAll never mutates re). */
function lastMatch(s, re) {
  let last = null;
  for (const m of s.matchAll(re)) last = m;
  return last;
}

/** board.py: fields are '\'-escaped inside piece types ('\/' for '/');
 * strip escapes and whitespace, empty -> null. */
function cleanField(field) {
  const v = field.trim().replace(/\\/g, "");
  return v === "" ? null : v;
}

/** Position from the piece's OWN state: the 3.2-era POS32 form first, else
 * the LAST slot-style state token (make_save: the BasicPiece state is the
 * last state token; "null;0;0;" is its unplaced marker). */
function ownPosition(c) {
  const p32 = POS32_RE.exec(c);
  if (p32) {
    let map = p32[1] || null;
    const x = parseInt(p32[2], 10);
    const y = parseInt(p32[3], 10);
    // trait states often carry the human map name alongside the same
    // coordinates ("Main Map;1243;2028;..."): upgrade internal ids like
    // "Map0" to it when present
    const named = new RegExp(`[;\\t\\\\]([A-Za-z][^;\\t\\\\]*);${x};${y}[;\\t\\\\]`).exec(c);
    if (named) map = named[1];
    return { map, x, y };
  }
  const slot = lastMatch(c, SLOT_POS_RE);
  // guard: a real map name starts with a letter — numeric "maps" are trait
  // fields the generic pattern happens to match
  if (slot && slot[1] !== "null" && /^[A-Za-z]/.test(slot[1])) {
    return { map: slot[1], x: parseInt(slot[2], 10), y: parseInt(slot[3], 10) };
  }
  return { map: null, x: null, y: null };
}

/**
 * Parse every piece command out of a decoded save stream (the parsing side
 * of board.py's Board constructor + inspect_save's counting loop). Fields
 * that don't parse are null — never guessed. Pieces whose own state has no
 * position inherit their stack's position (board.py: "position pieces whose
 * own state didn't parse from their stack"), but unlike board.py,
 * positionless pieces are kept, not dropped.
 * @param {string} plain decoded ESC-separated command stream
 * @returns {Array<{ id: string, kind: string, name: string|null,
 *   img: string|null, x: number|null, y: number|null, map: string|null,
 *   inStack: boolean }>}
 */
export function parseSavePieces(plain) {
  const cmds = plain.split(ESC);

  // Pass 1: stack commands — member piece id -> containing stack's position.
  const stackOf = new Map();
  for (const c of cmds) {
    const m = STACK_RE.exec(c.trimEnd());
    if (!m) continue;
    const stack = { map: m[2], x: parseInt(m[3], 10), y: parseInt(m[4], 10) };
    for (const pid of m[5].split(";")) {
      if (pid) stackOf.set(pid, stack);
    }
  }

  // Pass 2: piece commands, in stream order.
  const pieces = [];
  for (const c of cmds) {
    if (STACK_RE.test(c.trimEnd())) continue;
    const m = PIECE_RE.exec(c);
    if (!m) continue;
    const [, id, kind] = m;
    const basic = lastMatch(c, BASIC_RE);
    let { map, x, y } = ownPosition(c);
    const stack = stackOf.get(id);
    if (x === null && stack !== undefined) ({ map, x, y } = stack);
    pieces.push({
      id,
      kind,
      name: basic ? cleanField(basic[4]) : null,
      img: basic ? cleanField(basic[3]) : null,
      x,
      y,
      map,
      inStack: stackOf.has(id),
    });
  }
  return pieces;
}
