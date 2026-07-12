/**
 * Staggered hex grid: pixel <-> (col,row) <-> printed hex number.
 *
 * Faithful port of the reference gamespec.Grid (validated there against
 * printed map anchors for both orientations):
 *   orient "flat"  : flat-top hexes, staggered COLUMNS (odd cols shift ±dy/2)
 *   orient "pointy": pointy-top hexes, staggered ROWS (offset rows shift +dx/2)
 *
 * The dx/dy/x0/y0 parameters are VASSAL HexGrid-compatible, so grids
 * calibrated by module authors (or by the ingest tool) drop straight in.
 */
import type { GridConfig, Hex } from "./types.ts";

const posMod = (n: number, m: number) => ((n % m) + m) % m;

export class Grid {
  readonly dx: number;
  readonly dy: number;
  readonly x0: number;
  readonly y0: number;
  readonly orient: "flat" | "pointy";
  readonly stagger: boolean;
  readonly staggerSign: number;
  readonly oddRowCarry: number;
  readonly offsetParity: number;
  readonly digits: number;
  private naming?: { style?: string; row0?: number; num0?: number };
  private nbCache = new Map<string, Hex[]>();

  constructor(cfg: GridConfig) {
    this.dx = cfg.dx;
    this.dy = cfg.dy;
    this.x0 = cfg.x0 ?? 0;
    this.y0 = cfg.y0 ?? 0;
    this.orient = cfg.orient ?? "flat";
    this.stagger = cfg.stagger !== false;
    this.staggerSign = cfg.stagger_sign ?? 1;
    this.oddRowCarry = cfg.odd_row_carry ?? 1;
    this.offsetParity = cfg.offset_parity ?? 1;
    this.digits = cfg.hexnum_digits ?? 2;
    this.naming = cfg.naming;
  }

  hexToPixel(col: number, row: number): [number, number] {
    if (this.orient === "pointy") {
      const xoff =
        this.stagger && posMod(row, 2) === this.offsetParity ? this.dx / 2 : 0;
      return [Math.round(this.x0 + col * this.dx + xoff), Math.round(this.y0 + row * this.dy)];
    }
    const odd = posMod(col, 2) === 1;
    const yoff = this.stagger && odd ? (this.staggerSign * this.dy) / 2 : 0;
    const base = row - (odd ? this.oddRowCarry : 0);
    return [Math.round(this.x0 + col * this.dx), Math.round(this.y0 + base * this.dy + yoff)];
  }

  pixelToHex(x: number, y: number): Hex {
    if (this.orient === "pointy") {
      const row = Math.round((y - this.y0) / this.dy);
      const xoff =
        this.stagger && posMod(row, 2) === this.offsetParity ? this.dx / 2 : 0;
      return [Math.round((x - this.x0 - xoff) / this.dx), row];
    }
    const col = Math.round((x - this.x0) / this.dx);
    const odd = posMod(col, 2) === 1;
    const yoff = this.stagger && odd ? (this.staggerSign * this.dy) / 2 : 0;
    const row = Math.round((y - this.y0 - yoff) / this.dy) + (odd ? this.oddRowCarry : 0);
    return [col, row];
  }

  hexnum(col: number, row: number): string {
    const pad = (n: number) => String(n).padStart(this.digits, "0");
    return pad(col) + pad(row);
  }

  parseHexnum(key: string): Hex {
    const k = key.padStart(this.digits * 2, "0");
    return [parseInt(k.slice(0, this.digits), 10), parseInt(k.slice(this.digits), 10)];
  }

  hexnumToPixel(key: string): [number, number] {
    const [c, r] = this.parseHexnum(key);
    return this.hexToPixel(c, r);
  }

  /** Printed-map display name (display only; engine math stays col/row). */
  displayName(col: number, row: number): string {
    const letters = (i: number) =>
      i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(65 + i - 26).repeat(2);
    const style = this.naming?.style;
    if (style === "letter_diag") {
      // AH Tobruk style: letter ROWS, numbers constant on down-left diagonals
      const li = row - (this.naming?.row0 ?? 1);
      if (li >= 0) {
        return `${letters(li)}${col + Math.floor(li / 2) + (this.naming?.num0 ?? -1) + 1}`;
      }
    }
    if (style === "colletter") {
      // ASL geoboards: letter COLUMNS + row number
      return `${letters(col)}${row}`;
    }
    return this.hexnum(col, row);
  }

  /** The six adjacent hexes, via pixel-space offsets (cached). */
  neighbors(col: number, row: number): Hex[] {
    const key = `${col},${row}`;
    const hit = this.nbCache.get(key);
    if (hit) return hit;
    const [x, y] = this.hexToPixel(col, row);
    const offs: Array<[number, number]> =
      this.orient === "pointy"
        ? [
            [-this.dx, 0],
            [this.dx, 0],
            [-this.dx / 2, -this.dy],
            [this.dx / 2, -this.dy],
            [-this.dx / 2, this.dy],
            [this.dx / 2, this.dy],
          ]
        : [
            [0, -this.dy],
            [0, this.dy],
            [this.dx, -this.dy / 2],
            [this.dx, this.dy / 2],
            [-this.dx, -this.dy / 2],
            [-this.dx, this.dy / 2],
          ];
    const out = offs.map(([ox, oy]) => this.pixelToHex(Math.round(x + ox), Math.round(y + oy)));
    this.nbCache.set(key, out);
    return out;
  }

  /** Hex distance via BFS on adjacency (safe on staggered coords). */
  distance(a: Hex, b: Hex, cap = 60): number | null {
    if (a[0] === b[0] && a[1] === b[1]) return 0;
    const seen = new Set<string>([`${a[0]},${a[1]}`]);
    let frontier: Hex[] = [a];
    for (let d = 1; d <= cap; d++) {
      const next: Hex[] = [];
      for (const cur of frontier) {
        for (const [c, r] of this.neighbors(cur[0], cur[1])) {
          const k = `${c},${r}`;
          if (seen.has(k)) continue;
          if (c === b[0] && r === b[1]) return d;
          seen.add(k);
          next.push([c, r]);
        }
      }
      frontier = next;
    }
    return null;
  }
}
