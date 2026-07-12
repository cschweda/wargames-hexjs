/**
 * Alternate board topologies beyond the staggered hex Grid. The wargame
 * census puts hex boards at 46% of the VASSAL library, square grids at 15%,
 * and point-to-point maps at 13% — these two classes cover the other families.
 *
 * SquareGrid mirrors the hex Grid API surface (pixel <-> cell <-> zero-padded
 * key, neighbors, distance) so spec-driven callers can swap topologies; its
 * dx/dy/x0/y0 parameters are VASSAL SquareGrid-compatible. GraphBoard models
 * point-to-point maps: named nodes at pixel coordinates joined by undirected,
 * optionally costed/typed edges, with a Dijkstra legal-destination solver.
 */

export type Cell = [number, number];

const EPS = 1e-9;

export interface SquareGridConfig {
  dx: number;
  dy: number;
  x0?: number;
  y0?: number;
  /** true: 8-way adjacency (Chebyshev distance); false/absent: 4-way (Manhattan) */
  diagonals?: boolean;
  num_digits?: number;
}

/** Orthogonal offsets, ordered like Grid's flat neighbors: vertical, right, left. */
const ORTHO: readonly Cell[] = [
  [0, -1],
  [0, 1],
  [1, 0],
  [-1, 0],
];
const DIAG: readonly Cell[] = [
  [1, -1],
  [1, 1],
  [-1, -1],
  [-1, 1],
];

export class SquareGrid {
  readonly dx: number;
  readonly dy: number;
  readonly x0: number;
  readonly y0: number;
  readonly diagonals: boolean;
  readonly digits: number;

  constructor(cfg: SquareGridConfig) {
    this.dx = cfg.dx;
    this.dy = cfg.dy;
    this.x0 = cfg.x0 ?? 0;
    this.y0 = cfg.y0 ?? 0;
    this.diagonals = cfg.diagonals ?? false;
    this.digits = cfg.num_digits ?? 2;
  }

  cellToPixel(col: number, row: number): [number, number] {
    return [Math.round(this.x0 + col * this.dx), Math.round(this.y0 + row * this.dy)];
  }

  pixelToCell(x: number, y: number): Cell {
    return [Math.round((x - this.x0) / this.dx), Math.round((y - this.y0) / this.dy)];
  }

  /** Zero-padded cell key, formatted like Grid.hexnum. */
  key(col: number, row: number): string {
    const pad = (n: number) => String(n).padStart(this.digits, "0");
    return pad(col) + pad(row);
  }

  parseKey(key: string): Cell {
    const k = key.padStart(this.digits * 2, "0");
    return [parseInt(k.slice(0, this.digits), 10), parseInt(k.slice(this.digits), 10)];
  }

  /** The 4 orthogonally adjacent cells, or all 8 when diagonals are on. */
  neighbors(col: number, row: number): Cell[] {
    const offs = this.diagonals ? [...ORTHO, ...DIAG] : ORTHO;
    return offs.map(([dc, dr]): Cell => [col + dc, row + dr]);
  }

  /** Chebyshev distance with diagonals, Manhattan without. */
  distance(a: Cell, b: Cell): number {
    const dc = Math.abs(a[0] - b[0]);
    const dr = Math.abs(a[1] - b[1]);
    return this.diagonals ? Math.max(dc, dr) : dc + dr;
  }
}

// --------------------------------------------------------------- point-to-point

export interface GraphBoardConfig {
  nodes: Record<string, { x: number; y: number; name?: string }>;
  edges: Array<[string, string] | { a: string; b: string; cost?: number; type?: string }>;
}

/** An edge normalized from either config shape (cost defaults to 1). */
export interface GraphEdge {
  a: string;
  b: string;
  cost: number;
  type?: string;
}

export interface GraphNeighbor {
  id: string;
  cost: number;
  type?: string;
}

const normalizeEdge = (e: GraphBoardConfig["edges"][number]): GraphEdge => {
  if (Array.isArray(e)) return { a: e[0], b: e[1], cost: 1 };
  const out: GraphEdge = { a: e.a, b: e.b, cost: e.cost ?? 1 };
  if (e.type !== undefined) out.type = e.type;
  return out;
};

export class GraphBoard {
  readonly nodes: GraphBoardConfig["nodes"];
  readonly edges: GraphEdge[] = [];
  private adj = new Map<string, GraphNeighbor[]>();
  private edgeByKey = new Map<string, GraphEdge>();

  constructor(cfg: GraphBoardConfig) {
    this.nodes = cfg.nodes;
    for (const id of Object.keys(cfg.nodes)) this.adj.set(id, []);
    for (const raw of cfg.edges) {
      const e = normalizeEdge(raw);
      if (!this.adj.has(e.a) || !this.adj.has(e.b)) {
        throw new Error(`GraphBoard: edge ${e.a}|${e.b} references an unknown node`);
      }
      this.edges.push(e);
      this.edgeByKey.set(`${e.a}|${e.b}`, e);
      const nb = (id: string): GraphNeighbor => {
        const n: GraphNeighbor = { id, cost: e.cost };
        if (e.type !== undefined) n.type = e.type;
        return n;
      };
      this.adj.get(e.a)!.push(nb(e.b));
      this.adj.get(e.b)!.push(nb(e.a));
    }
  }

  /** Nearest node within `radius` pixels (inclusive) of (x,y), or null. */
  nodeAt(x: number, y: number, radius: number): string | null {
    let bestId: string | null = null;
    let bestD2 = Infinity;
    for (const [id, n] of Object.entries(this.nodes)) {
      const d2 = (n.x - x) ** 2 + (n.y - y) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestId = id;
      }
    }
    return bestD2 <= radius * radius ? bestId : null;
  }

  neighbors(nodeId: string): GraphNeighbor[] {
    return this.adj.get(nodeId) ?? [];
  }

  /** The normalized edge joining a and b in either orientation, or null. */
  edgeBetween(a: string, b: string): GraphEdge | null {
    return this.edgeByKey.get(`${a}|${b}`) ?? this.edgeByKey.get(`${b}|${a}`) ?? null;
  }

  /** Hop count by BFS, ignoring edge costs; null when unreachable. */
  distance(a: string, b: string): number | null {
    if (a === b) return 0;
    const seen = new Set<string>([a]);
    let frontier: string[] = [a];
    for (let d = 1; frontier.length > 0; d++) {
      const next: string[] = [];
      for (const cur of frontier) {
        for (const nb of this.neighbors(cur)) {
          if (seen.has(nb.id)) continue;
          if (nb.id === b) return d;
          seen.add(nb.id);
          next.push(nb.id);
        }
      }
      frontier = next;
    }
    return null;
  }

  /**
   * Every node reachable from startId within `budget` movement points,
   * mapped to its cheapest cost: Dijkstra over edge costs (default 1).
   * Blocked nodes may be neither entered nor passed through; the start
   * node itself is not reported.
   */
  legalDestinations(
    startId: string,
    budget: number,
    opts: { blocked?: Set<string> } = {},
  ): Map<string, number> {
    const blocked = opts.blocked ?? new Set<string>();
    const best = new Map<string, number>([[startId, 0]]);
    // simple array-scan priority queue: boards are dozens of nodes, not millions
    const pq: Array<[number, string]> = [[0, startId]];
    while (pq.length) {
      let bi = 0;
      for (let i = 1; i < pq.length; i++) if (pq[i]![0] < pq[bi]![0]) bi = i;
      const [cost, id] = pq.splice(bi, 1)[0]!;
      if (cost > (best.get(id) ?? Infinity) + EPS) continue;
      for (const nb of this.neighbors(id)) {
        if (blocked.has(nb.id)) continue;
        const total = cost + nb.cost;
        if (total > budget + EPS) continue;
        if (total < (best.get(nb.id) ?? Infinity) - EPS) {
          best.set(nb.id, total);
          pq.push([total, nb.id]);
        }
      }
    }
    best.delete(startId);
    return best;
  }
}
