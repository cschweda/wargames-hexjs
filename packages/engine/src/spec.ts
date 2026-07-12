/**
 * GameSpec — one engine, many games. Wraps a game.json + terrain.json pair
 * and answers every rules-neutral question: which side a unit belongs to,
 * its printed stats, terrain and movement-point costs, hexside effects,
 * zones of control. The engine reads ONLY this spec; adding a game means
 * authoring data, not engine code.
 */
import { Grid } from "./grid.ts";
import type {
  BoardUnit,
  GameSpecJson,
  Hex,
  HexsideRule,
  MovementConfig,
  StackingConfig,
  TerrainJson,
  ZocConfig,
} from "./types.ts";

export class GameSpec {
  readonly json: GameSpecJson;
  readonly terrain: TerrainJson | null;
  readonly grid: Grid;
  readonly name: string;
  readonly sideOrder: [string, string];
  readonly defaultSide: string;
  private detectTokens: Record<string, string[]>;
  private statPatterns: Array<[string, [number, number, number]]>;
  private defaultStat: [number, number, number];
  readonly movement: MovementConfig;
  readonly zoc: ZocConfig;
  readonly stacking?: StackingConfig;
  private impassable: Set<string>;
  private hexsideRules: HexsideRule[];
  private classNames: Map<string, Set<string>>;

  constructor(json: GameSpecJson, terrain: TerrainJson | null = null) {
    this.json = json;
    this.terrain = terrain;
    this.name = json.name;
    this.grid = new Grid(json.grid);
    this.sideOrder = json.sides.order;
    this.defaultSide = json.sides.default;
    this.detectTokens = json.sides.detect_tokens ?? {};
    this.statPatterns = json.stats?.patterns ?? [];
    this.defaultStat = json.stats?.default ?? [0, 0, 0];
    this.movement = json.movement;
    this.zoc = json.movement.zoc ?? {};
    this.stacking = json.movement.stacking;
    this.impassable = new Set(json.movement.impassable_terrain ?? ["offmap", "water"]);
    this.hexsideRules = json.movement.hexside_rules ?? [];
    this.classNames = new Map(
      Object.entries(json.classes ?? {})
        .filter(([, names]) => Array.isArray(names))
        .map(([cls, names]) => [cls, new Set(names as string[])]),
    );
    this.terrainStop = new Set(json.movement.terrain_stop ?? []);
    this.roadBonus = json.movement.road_bonus ?? null;
    this.enemyPassClasses = new Set(json.movement.enemy_hex?.pass_classes ?? []);
    this.roadPairs = new Map(
      Object.entries(json.movement.road_through_pairs ?? {}).map(([hex, pairs]) => [
        hex,
        new Set(
          pairs.map((pair) =>
            pair
              .map(([c, r]) => `${c},${r}`)
              .sort()
              .join("|"),
          ),
        ),
      ]),
    );
  }

  /** AK-family extended movement semantics present? (drives solver dispatch) */
  get usesExtendedMovement(): boolean {
    return (
      this.terrainStop.size > 0 ||
      this.roadBonus !== null ||
      !!this.zoc.same_unit_first_step ||
      this.enemyPassClasses.size > 0 ||
      this.roadPairs.size > 0
    );
  }

  readonly terrainStop!: Set<string>;
  readonly roadBonus!: { feature: string; mp: number } | null;
  readonly enemyPassClasses!: Set<string>;
  readonly roadPairs!: Map<string, Set<string>>;
  private roadSidesCache: Map<string, Set<string>> | null = null;

  /** "c,r" -> set of neighbor "c,r" reachable over a road_bonus hexside (cached). */
  hexRoadSides(): Map<string, Set<string>> {
    if (this.roadSidesCache) return this.roadSidesCache;
    const out = new Map<string, Set<string>>();
    const feat = this.roadBonus?.feature;
    if (feat && this.terrain?.sides) {
      for (const [key, f] of Object.entries(this.terrain.sides)) {
        if (!f[feat]) continue;
        const [a, b] = key.split("|") as [string, string];
        const [ca, ra] = this.grid.parseHexnum(a);
        const [cb, rb] = this.grid.parseHexnum(b);
        const ka = `${ca},${ra}`;
        const kb = `${cb},${rb}`;
        if (!out.has(ka)) out.set(ka, new Set());
        if (!out.has(kb)) out.set(kb, new Set());
        out.get(ka)!.add(kb);
        out.get(kb)!.add(ka);
      }
    }
    this.roadSidesCache = out;
    return out;
  }

  /** Per-enemy-unit ZOC sets (the AK 8.3 same-unit first-step rule). */
  zocByUnit(board: BoardUnit[], enemySide: string): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    if (!this.zoc.exerts) return out;
    for (const u of board) {
      if (u.side === enemySide && this.exertsZoc(u)) {
        out.set(u.id, new Set(this.zocNeighbors(u)));
      }
    }
    return out;
  }

  // ------------------------------------------------------------ sides & stats
  side(unitName: string): string {
    for (const [sideId, tokens] of Object.entries(this.detectTokens)) {
      if (tokens.some((t) => unitName.includes(t))) return sideId;
    }
    return this.defaultSide;
  }

  enemy(sideId: string): string {
    const [a, b] = this.sideOrder;
    return sideId === a ? b : a;
  }

  /** (attack, defense, movement allowance) by ordered name-fragment match. */
  stats(unitName: string): [number, number, number] {
    for (const [frag, st] of this.statPatterns) {
      if (unitName.includes(frag)) return st;
    }
    return this.defaultStat;
  }

  /** Class from spec.classes name lists ("train"/"artillery"/...), or null. */
  unitClass(unitName: string): string | null {
    for (const [cls, names] of this.classNames) {
      if (names.has(unitName)) return cls;
    }
    return null;
  }

  // ------------------------------------------------------------ terrain
  hexKey(c: number, r: number): string {
    return this.grid.hexnum(c, r);
  }

  hexTerrain(c: number, r: number): string | null {
    return this.terrain?.hexes[this.hexKey(c, r)]?.t ?? null;
  }

  onMap(c: number, r: number): boolean {
    const t = this.hexTerrain(c, r);
    if (t !== null) return !this.impassable.has(t);
    const b = this.movement.bounds;
    if (b) {
      return b.cols[0] <= c && c <= b.cols[1] && b.rows[0] <= r && r <= b.rows[1];
    }
    return false;
  }

  sideFeatures(a: Hex, b: Hex): Record<string, unknown> {
    const s = this.terrain?.sides;
    if (!s) return {};
    return (
      s[`${this.hexKey(a[0], a[1])}|${this.hexKey(b[0], b[1])}`] ??
      s[`${this.hexKey(b[0], b[1])}|${this.hexKey(a[0], a[1])}`] ??
      {}
    );
  }

  /**
   * MP cost to enter hex b from adjacent hex a, or null if prohibited.
   * Hexside rules fire in spec order: prohibit short-circuits, the first
   * matching override sets the base cost, adds accumulate, caps clamp the
   * terrain base downward; otherwise the base is the destination hex's
   * terrain cost. (Port of the reference move_cost, cap semantics included.)
   */
  moveCost(a: Hex, b: Hex): number | null {
    if (!this.onMap(b[0], b[1])) return null;
    const f = this.sideFeatures(a, b);
    let base: number | null = null;
    let add = 0;
    let cap: number | null = null;
    for (const rule of this.hexsideRules) {
      if (f[rule.feature] !== rule.value) continue;
      if (rule.unless && f[rule.unless]) continue;
      if (rule.effect === "prohibit") return null;
      if (rule.effect === "override" && base === null) base = rule.mp!;
      else if (rule.effect === "add") add += rule.mp!;
      else if (rule.effect === "cap") cap = cap === null ? rule.mp! : Math.min(cap, rule.mp!);
    }
    if (base === null) {
      const t = this.hexTerrain(b[0], b[1]);
      base =
        t !== null && t in this.movement.terrain_mp
          ? this.movement.terrain_mp[t]!
          : (this.movement.default_mp ?? 1);
      if (cap !== null) base = Math.min(base, cap);
    }
    return base + add;
  }

  /**
   * True when combat contact across the a-b hexside is barred: a prohibited
   * hexside (creek without crossing), or a feature the spec lists in
   * movement.contact_blocked_features (e.g. a River Ferry — crossable,
   * but "attack not allowed" per the TEC).
   */
  contactProhibited(a: Hex, b: Hex): boolean {
    if (this.hexsideProhibited(a, b)) return true;
    // impassable hexes (rivers) are out of combat reach entirely
    if (!this.onMap(a[0], a[1]) || !this.onMap(b[0], b[1])) return true;
    const feats = (this.movement.contact_blocked_features ?? []) as string[];
    if (!feats.length) return false;
    const f = this.sideFeatures(a, b);
    return feats.some((feat) => !!f[feat]);
  }

  /** True if the a-b hexside carries a prohibit rule. */
  hexsideProhibited(a: Hex, b: Hex): boolean {
    const f = this.sideFeatures(a, b);
    for (const rule of this.hexsideRules) {
      if (rule.effect !== "prohibit") continue;
      if (f[rule.feature] !== rule.value) continue;
      if (rule.unless && f[rule.unless]) continue;
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ zones of control
  private exertsZoc(u: BoardUnit): boolean {
    // an Automatic Victory negates the victim's ZOC for the turn [AK 9.1]
    if ((u as { zoc_negated?: boolean }).zoc_negated) return false;
    const exempt = this.zoc.exempt_classes;
    if (exempt && exempt.includes(this.unitClass(u.name) ?? "")) return false;
    const noex = this.zoc.no_exert_terrain;
    if (noex && noex.includes(this.hexTerrain(u.col, u.row) ?? "")) return false;
    return true;
  }

  private zocImmune(h: Hex): boolean {
    const imm = this.zoc.immune_terrain;
    return !!imm && imm.includes(this.hexTerrain(h[0], h[1]) ?? "");
  }

  private zocSideBlocked(a: Hex, b: Hex): boolean {
    const rules = this.zoc.blocked_by_side_features;
    if (!rules) return false;
    const f = this.sideFeatures(a, b);
    for (const rule of rules) {
      if (f[rule.feature] !== rule.value) continue;
      if (rule.unless && f[rule.unless]) continue;
      return true;
    }
    return false;
  }

  private zocNeighbors(u: BoardUnit): string[] {
    const across = this.zoc.blocked_by_prohibited_hexsides ?? false;
    const src: Hex = [u.col, u.row];
    const out: string[] = [];
    for (const nb of this.grid.neighbors(u.col, u.row)) {
      if (this.zocImmune(nb)) continue;
      if (across && this.hexsideProhibited(src, nb)) continue;
      if (this.zocSideBlocked(src, nb)) continue;
      out.push(this.hexKey(nb[0], nb[1]));
    }
    return out;
  }

  /** The ZOC hex set one unit exerts (empty when it exerts none). */
  zocOf(u: BoardUnit): Set<string> {
    if (!this.zoc.exerts || !this.exertsZoc(u)) return new Set();
    return new Set(this.zocNeighbors(u));
  }

  /** Every hex covered by `enemySide`'s zones of control, as hexnum keys. */
  zocHexes(board: BoardUnit[], enemySide: string): Set<string> {
    const z = new Set<string>();
    if (!this.zoc.exerts) return z;
    for (const u of board) {
      if (u.side === enemySide && this.exertsZoc(u)) {
        for (const k of this.zocNeighbors(u)) z.add(k);
      }
    }
    return z;
  }

  /** May `unit` END its move in friendly-occupied hex h? */
  stackOk(unit: BoardUnit, h: Hex, board: BoardUnit[]): boolean {
    if (!this.stacking) return false;
    const exempt = new Set(this.stacking.exempt_classes ?? []);
    if (exempt.has(this.unitClass(unit.name) ?? "")) return true;
    const n = board.filter(
      (u) =>
        u.side === unit.side &&
        u.col === h[0] &&
        u.row === h[1] &&
        u.id !== unit.id &&
        !exempt.has(this.unitClass(u.name) ?? ""),
    ).length;
    return n < this.stacking.max;
  }
}
