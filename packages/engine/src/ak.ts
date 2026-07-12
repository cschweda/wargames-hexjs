/**
 * AkGate — the Afrika Korps legality gate (the Path-B family gate of
 * DESIGN §4), built to the behavioral contract of the reference's own
 * validate_tier2.py / validate_combat.py:
 *
 *   combat [7.x/8.x/11.x]  odds rounded for the defender, auto-elim above
 *     6-1 (no die), no voluntary attack below 1-6, soak-offs legal, the
 *     66-cell CRT (AE/AB2/EX/DB2/DE), fortress/escarpment defense doubling
 *     for odds AND exchange [10.2], winner-chosen TWO-hex retreats with the
 *     7.6x legality net, advances only into vacated fortress/escarpment
 *     hexes [16.x], each unit fights once [11.7/11.8].
 *   attack supply [14.x]  battles at 1-2 or better name a sustaining
 *     supply whose 5-hex route (inclusive of the supply hex, exclusive of
 *     the attacker's) is free of enemy ZOC and prohibited ground; one
 *     supply sustains any number of battles and is removed at the end of
 *     the player turn.
 *   supply life-cycle [12/15.x]  landing at usable ports under the convoy
 *     table's sunk rolls, on-board maxima, voluntary destruction [15.4],
 *     and CAPTURE: by movement onto a lone supply [15.21] (with the fig-3
 *     no-suicide guard), by combat-portion action against fortress [15.23]
 *     and accompanied [15.322] supplies, and by retreating over one
 *     [15.22] — captured counters swap to the captor's pool counter.
 *   isolation [24.x]  units out of supply-trace at start AND end of two
 *     consecutive own turns are eliminated; a side with no supply on board
 *     two consecutive own turns loses everything.
 *   Automatic Victory [9.x]  declared during movement with the supply
 *     named at the instant; 7-1 (or surrounded 5-1) negates the victim's
 *     ZOC for the rest of the movement; the AVing units and blockers
 *     freeze; the battle must resolve (no die) before the turn ends.
 *   replacements [20.x] / substitutes [21.x]  factor accrual at controlled
 *     ports from the configured start turns; same-type same-factor
 *     substitution at the end of the movement portion, reversible.
 *   victory [4.x]  wipeout, or both fortresses + both home bases for two
 *     consecutive own player turns; the Allied player also wins by
 *     surviving the campaign.
 *
 * Everything passes through propose()/submit() onto the hashed append-only
 * log; deterministic auto-effects re-emerge identically under replay().
 */
import { GameSpec } from "./spec.ts";
import { legalDestinations } from "./movement.ts";
import { SeededRng } from "./rng.ts";
import { stateHash } from "./hash.ts";
import { crtLookup, inContact, type CombatConfig } from "./combat.ts";
import type { BoardUnit, Destination, Hex, ScenarioJson, ScenarioUnit } from "./types.ts";
import type { GateUnit, Verdict, LogEntry as BaseLogEntry, Score } from "./gate.ts";

export interface AkUnit extends GateUnit {
  zoc_negated?: boolean;
}

export type AkAction =
  | { type: "move"; unit: string; dest: [number, number] }
  | { type: "enter"; unit: string; via: [number, number] }
  | { type: "land_supply"; port: [number, number] }
  | { type: "destroy_supply"; unit: string }
  | { type: "declare_av"; attackers: string[]; defender: string; supply: string; blockers?: string[] }
  | { type: "end_movement" }
  | { type: "battle"; attackers: string[]; defenders: string[]; supply?: string }
  | { type: "forced_elim"; unit: string }
  | { type: "capture_supply"; unit: string; supply: string }
  | { type: "retreat_to"; unit: string; dest: [number, number] }
  | { type: "advance"; unit: string; dest?: [number, number] }
  | { type: "decline_advance" }
  | { type: "replace"; unit: string; port: [number, number] }
  | { type: "substitute"; units: string[]; sub: string }
  | { type: "breakdown"; sub: string; into: string[] }
  | { type: "exchange_losses"; units: string[] }
  | { type: "end_combat" };

export interface AkLogEntry extends Omit<BaseLogEntry, "action"> {
  action?: AkAction;
}

interface PendingRetreat {
  unit: string;
  /** the WINNER chooses the route [7.6] */
  side: string;
  from: [number, number];
  visited: string[];
  step: 1 | 2;
  open: string[];
}

interface AkState {
  seed: number;
  rngCalls: number;
  n: number;
  turn: number;
  turns: number;
  phase: "movement" | "combat";
  mover: string;
  moved: Record<string, boolean>;
  unitsAttacked: string[];
  attackedDefenders: string[];
  advancedUnits: string[];
  avs: Array<{ attackers: string[]; defender: string; supply: string; blockers: string[]; resolved: boolean }>;
  suppliesUsed: string[];
  noSustain: string[];
  canMoveInCombat: string[];
  landedThisTurn: boolean;
  supplyPool: Record<string, string[]>;
  iso: Record<string, number>;
  noSupplyTurns: Record<string, number>;
  repl: Record<string, number>;
  subComponents: Record<string, Array<ScenarioUnit>>;
  pendingRetreats: PendingRetreat[];
  pendingAdvance: { side: string; hexes: Array<[number, number]>; candidates: string[] } | null;
  pendingExchange: { side: string; required: number; pool: string[] } | null;
  controlStreak: Record<string, number>;
  portControl: Record<string, string>;
  arrived: Record<string, boolean>;
  dead: string[];
  cspEliminated: Record<string, number>;
  over: boolean;
  winner: string | null;
  units: Record<string, AkUnit>;
}

const hx = (h: Hex): [number, number] => [h[0], h[1]];

export class AkGate {
  readonly spec: GameSpec;
  readonly scenario: ScenarioJson;
  readonly combatCfg: CombatConfig;
  readonly tier = 2 as const;
  readonly log: AkLogEntry[] = [];
  s: AkState;
  private rng: SeededRng;
  private deferredAdvance: { hexes: string[]; side: string; candidates: string[] } | null = null;

  constructor(spec: GameSpec, scenario: ScenarioJson, seed = 1) {
    this.spec = spec;
    this.scenario = scenario;
    this.combatCfg = spec.json.combat as CombatConfig;
    const units: Record<string, AkUnit> = {};
    for (const u of scenario.units) units[u.id] = this.makeUnit(u);
    const [a, b] = spec.sideOrder;
    this.s = {
      seed,
      rngCalls: 0,
      n: 0,
      turn: 1,
      turns: scenario.game.turns,
      phase: "movement",
      mover: scenario.game.first_player,
      moved: {},
      unitsAttacked: [],
      attackedDefenders: [],
      advancedUnits: [],
      avs: [],
      suppliesUsed: [],
      noSustain: [],
      canMoveInCombat: [],
      landedThisTurn: false,
      supplyPool: JSON.parse(JSON.stringify((scenario as { supply_pool?: Record<string, string[]> }).supply_pool ?? { [a]: [], [b]: [] })),
      iso: {},
      noSupplyTurns: { [a]: 0, [b]: 0 },
      repl: { [a]: 0, [b]: 0 },
      subComponents: {},
      pendingRetreats: [],
      pendingAdvance: null,
      pendingExchange: null,
      controlStreak: { [a]: 0, [b]: 0 },
      portControl: {},
      arrived: {},
      dead: [],
      cspEliminated: { [a]: 0, [b]: 0 },
      over: false,
      winner: null,
      units,
    };
    this.rng = new SeededRng(seed);
    // ports/fortresses/home bases keep their controller until the enemy takes
    // them [4.3]; the scenario declares who holds each at start
    const declared = (scenario as { initial_control?: Record<string, string> }).initial_control ?? {};
    for (const k of this.trackedControlHexes()) {
      const h = hx(this.spec.grid.parseHexnum(k));
      const occ = this.spec.sideOrder.find((sd) => this.occupationControl(sd, h));
      const init = occ ?? declared[k];
      if (init && this.spec.sideOrder.includes(init)) this.s.portControl[k] = init;
    }
    // start-of-turn isolation snapshot for the opening mover [24.2]
    for (const u of this.sideUnits(this.s.mover)) {
      if (this.isCombatUnit(u) && !this.inSupplyTrace(u)) this.s.iso[`start:${u.id}`] = 1;
    }
    this.append({ event: "init", scenario: scenario.name, seed });
    this.checkControlVictory("start");
  }

  private makeUnit(u: ScenarioUnit): AkUnit {
    const [att, dfn, ma] = this.spec.stats(u.slot);
    return {
      id: u.id,
      name: u.slot,
      side: u.side,
      col: u.hex?.[0] ?? 0,
      row: u.hex?.[1] ?? 0,
      att,
      dfn,
      ma,
      cls: this.spec.unitClass(u.slot) ?? u.cls ?? null,
      img: u.img,
    };
  }

  // ------------------------------------------------------------ plumbing
  board(): BoardUnit[] {
    return Object.values(this.s.units);
  }

  unit(id: string): AkUnit | undefined {
    return this.s.units[id];
  }

  isNight(): boolean {
    return false;
  }

  stateHash(): string {
    const { n: _n, ...core } = this.s;
    return stateHash(core);
  }

  private append(entry: Omit<AkLogEntry, "n" | "state_hash">): void {
    const full = { ...entry, n: this.s.n, state_hash: this.stateHash() } as AkLogEntry;
    this.s.n += 1;
    this.log.push(full);
  }

  roll(nDice: number, sides = 6): number[] {
    const out = this.rng.roll(nDice, sides);
    this.s.rngCalls = this.rng.calls;
    return out;
  }

  private v(legal: boolean, ...reasons: string[]): Verdict {
    return { legal, reasons };
  }

  private auto(note: string): void {
    this.append({ event: "auto", note });
  }

  isSupply(u: AkUnit): boolean {
    return u.cls === "supply";
  }

  isHq(u: AkUnit): boolean {
    return u.cls === "hq";
  }

  isCombatUnit(u: AkUnit): boolean {
    return !this.isSupply(u) && !this.isHq(u) && u.cls !== "markers" && u.cls !== "note";
  }

  private sideUnits(side: string): AkUnit[] {
    return Object.values(this.s.units).filter((u) => u.side === side);
  }

  // ------------------------------------------------------------ traces
  /**
   * Route trace, free of enemy ZOC (AV negation respected), prohibited
   * hexsides and impassable ground. radius counts hexes INCLUSIVE of the
   * start, EXCLUSIVE of the target [14.2]; radius 0 = unbounded (isolation).
   */
  private routeReaches(from: Hex, targets: Set<string>, enemySide: string, radius: number): boolean {
    const ezoc = this.spec.zocHexes(this.board(), enemySide);
    const startKey = this.spec.hexKey(from[0], from[1]);
    if (ezoc.has(startKey)) return false; // the route includes the supply hex [14.2]
    const seen = new Set([startKey]);
    let frontier: Hex[] = [from];
    let depth = 1;
    const hit = (h: Hex) =>
      this.spec.grid.neighbors(h[0], h[1]).some(([c, r]) => targets.has(this.spec.hexKey(c, r)));
    if (hit(from) || targets.has(startKey)) return true;
    while (frontier.length && (radius === 0 || depth < radius)) {
      const next: Hex[] = [];
      for (const cur of frontier) {
        for (const nb of this.spec.grid.neighbors(cur[0], cur[1])) {
          const key = this.spec.hexKey(nb[0], nb[1]);
          if (seen.has(key) || !this.spec.onMap(nb[0], nb[1])) continue;
          if (this.spec.hexsideProhibited(cur, nb)) continue;
          if (ezoc.has(key)) continue;
          seen.add(key);
          if (targets.has(key)) return true;
          if (hit(nb)) return true;
          next.push(nb);
        }
      }
      frontier = next;
      depth++;
    }
    return false;
  }

  /**
   * is this unit in supply-trace to any friendly supply unit? [24.1]
   * traced FROM the supply (its hex must be ZOC-free) TO the unit (its own
   * hex exempt), mirroring 14.2 — a unit standing in enemy ZOC is not
   * isolated merely for that
   */
  inSupplyTrace(u: AkUnit): boolean {
    const target = new Set([this.spec.hexKey(u.col, u.row)]);
    return this.sideUnits(u.side).some(
      (x) => this.isSupply(x) && this.routeReaches([x.col, x.row], target, this.spec.enemy(u.side), 0),
    );
  }

  /** may `supply` sustain a battle whose attackers stand at these hexes? [14.2] */
  supplyRouteOk(supply: AkUnit, attackerHexes: Hex[]): boolean {
    const targets = new Set(attackerHexes.map((h) => this.spec.hexKey(h[0], h[1])));
    return this.routeReaches([supply.col, supply.row], targets, this.spec.enemy(supply.side), 5);
  }

  // ------------------------------------------------------------ odds
  /** odds after defender-favor rounding; "auto" above 6-1 [7.3/7.4/9.1] */
  odds(attTotal: number, defTotal: number): { key: string; index: number; auto: boolean; belowMin: boolean } {
    const cols = this.combatCfg.crt.columns;
    let a: number;
    let b: number;
    if (attTotal >= defTotal) {
      a = Math.floor(attTotal / Math.max(1, defTotal));
      b = 1;
    } else {
      a = 1;
      b = Math.ceil(defTotal / Math.max(1, attTotal));
    }
    const [hiA] = (this.combatCfg.odds as { auto_elim_above?: [number, number] }).auto_elim_above ?? [6, 1];
    if (b === 1 && a > hiA) return { key: "auto_elim", index: -1, auto: true, belowMin: false };
    const [, loB] = (this.combatCfg.odds as { min_voluntary?: [number, number] }).min_voluntary ?? [1, 6];
    if (a === 1 && b > loB) return { key: `1-${b}`, index: -1, auto: false, belowMin: true };
    const key = `${a}-${b}`;
    return { key, index: cols.indexOf(key), auto: false, belowMin: false };
  }

  defenseTotal(defenders: AkUnit[]): number {
    const dbl = new Set(this.combatCfg.defense_double_terrain ?? []);
    return defenders.reduce(
      (n, d) => n + d.dfn * (dbl.has(this.spec.hexTerrain(d.col, d.row) ?? "") ? 2 : 1),
      0,
    );
  }

  // ------------------------------------------------------------ movement
  destinations(unitId: string): Map<string, Destination> {
    const u = this.s.units[unitId];
    if (!u || this.s.over || this.s.moved[unitId]) return new Map();
    if (this.s.phase === "combat" && !this.s.canMoveInCombat.includes(unitId)) return new Map();
    return legalDestinations(this.spec, u, u.ma, this.board());
  }

  /** ports usable by a side, controlled per 4.3 */
  usablePorts(side: string): Array<{ name: string; hex: [number, number] }> {
    const ports = (this.spec.json.ports as { list?: Array<{ name: string; hex: [number, number]; usable_by: string[] }> })?.list ?? [];
    return ports
      .filter((p) => p.usable_by.includes(side))
      .filter((p) => this.controlsHex(side, p.hex))
      .map((p) => ({ name: p.name, hex: p.hex }));
  }

  /**
   * control = occupation by combat/supply/hq unit; ports, fortresses and home
   * bases stay with their last controller while empty [4.3]
   */
  controlsHex(side: string, h: [number, number]): boolean {
    const occ = Object.values(this.s.units).filter((u) => u.col === h[0] && u.row === h[1]);
    if (occ.some((u) => u.side !== side)) return false;
    if (occ.some((u) => this.isCombatUnit(u) || this.isSupply(u) || this.isHq(u))) return true;
    return this.s.portControl[this.spec.hexKey(h[0], h[1])] === side;
  }

  private occupationControl(side: string, h: [number, number]): boolean {
    const occ = Object.values(this.s.units).filter((u) => u.col === h[0] && u.row === h[1]);
    if (occ.some((u) => u.side !== side)) return false;
    return occ.some((u) => this.isCombatUnit(u) || this.isSupply(u) || this.isHq(u));
  }

  private trackedControlHexes(): string[] {
    const keys = new Set<string>();
    const ports = (this.spec.json.ports as { list?: Array<{ hex: [number, number] }> })?.list ?? [];
    for (const p of ports) keys.add(this.spec.hexKey(p.hex[0], p.hex[1]));
    for (const [k, v] of Object.entries(this.spec.terrain?.hexes ?? {})) {
      if (v.t === "fortress" || v.t === "homebase") keys.add(k);
    }
    return [...keys];
  }

  private updateTrackedControl(): void {
    for (const k of this.trackedControlHexes()) {
      const h = hx(this.spec.grid.parseHexnum(k));
      for (const side of this.spec.sideOrder) {
        if (this.occupationControl(side, h)) this.s.portControl[k] = side;
      }
    }
  }

  dueReinforcements(side?: string) {
    return (this.scenario.reserve ?? []).filter(
      (r) =>
        !this.s.arrived[r.id] &&
        (r.due ?? Infinity) <= this.s.turn &&
        (!side || r.side === side) &&
        !/captured|sub /i.test(r.slot),
    );
  }

  // ------------------------------------------------------------ propose
  propose(side: string, action: AkAction): Verdict {
    if (this.s.over) return this.v(false, "the game is over");
    const decision = this.pendingDecision();
    const isDecision = ["retreat_to", "advance", "decline_advance", "exchange_losses"].includes(action.type);
    if (decision && !isDecision) {
      return this.v(false, `a ${decision.kind} decision is pending — resolve it first [8.6]`);
    }
    if (isDecision) return this.proposeDecision(side, action);
    if (side !== this.s.mover) {
      return this.v(false, `it is ${this.s.mover}'s ${this.s.phase} portion, not ${side}'s`);
    }
    switch (action.type) {
      case "move":
        return this.proposeMove(side, action);
      case "enter":
        return this.proposeEnter(side, action);
      case "land_supply":
        return this.proposeLand(side, action);
      case "destroy_supply": {
        const u = this.s.units[action.unit];
        if (!u || u.side !== side) return this.v(false, "no such friendly unit");
        if (!this.isSupply(u)) return this.v(false, `${u.name} is not a supply unit [15.4]`);
        return this.v(true);
      }
      case "declare_av":
        return this.proposeAv(side, action);
      case "end_movement":
        return this.s.phase === "movement" ? this.v(true) : this.v(false, "not the movement portion");
      case "battle":
        return this.proposeBattle(side, action);
      case "forced_elim":
        return this.proposeForcedElim(side, action);
      case "capture_supply":
        return this.proposeCaptureSupply(side, action);
      case "replace":
        return this.proposeReplace(side, action);
      case "substitute":
        return this.proposeSubstitute(side, action);
      case "breakdown":
        return this.proposeBreakdown(side, action);
      case "end_combat":
        return this.proposeEndCombat(side);
      default:
        return this.v(false, "unknown action type");
    }
  }

  private loneEnemySupplyAt(side: string, h: Hex): AkUnit | null {
    const here = Object.values(this.s.units).filter((u) => u.col === h[0] && u.row === h[1]);
    if (!here.length || here.some((u) => u.side === side)) return null;
    if (here.every((u) => this.isSupply(u))) return here.find((u) => this.isSupply(u)) ?? null;
    return null;
  }

  private proposeMove(side: string, action: { unit: string; dest: [number, number] }): Verdict {
    const u = this.s.units[action.unit];
    if (!u) return this.v(false, `no such unit '${action.unit}'`);
    if (u.side !== side) return this.v(false, `${u.name} belongs to ${u.side}`);
    if (this.s.moved[u.id]) return this.v(false, `${u.name} has already moved [5.1]`);
    if (this.s.phase === "combat" && !this.s.canMoveInCombat.includes(u.id)) {
      return this.v(false, "units move in the movement portion");
    }
    const destKey = this.spec.hexKey(action.dest[0], action.dest[1]);
    const hit = this.destinations(u.id).get(destKey);
    if (!hit) return this.v(false, `hex ${destKey} is not a legal destination for ${u.name} (MF ${u.ma})`);
    // fig-3 guard [7.4 > 15.21]: a capture-move may not doom the captor to a
    // forced attack worse than 1-6 with no support
    const prey = this.loneEnemySupplyAt(side, action.dest);
    if (prey && this.isCombatUnit(u)) {
      const ezoc = this.spec.zocHexes(this.board(), this.spec.enemy(side));
      if (ezoc.has(destKey)) {
        const adjEnemies = Object.values(this.s.units).filter(
          (e) => e.side !== side && this.isCombatUnit(e) && inContact(this.spec, action.dest, [e.col, e.row]),
        );
        if (adjEnemies.length) {
          const def = this.defenseTotal(adjEnemies);
          if (this.odds(u.att, def).belowMin) {
            return this.v(false, "capturing here forces an attack worse than 1-6 with no support — voluntary suicide is barred [7.4, clarifications fig 3]");
          }
        }
      }
    }
    const verdict = this.v(true);
    verdict.cost = hit.cost;
    return verdict;
  }

  private proposeEnter(side: string, action: { unit: string; via: [number, number] }): Verdict {
    if (this.s.phase !== "movement") return this.v(false, "reinforcements enter in the movement portion [19.2]");
    const r = (this.scenario.reserve ?? []).find((x) => x.id === action.unit);
    if (!r) return this.v(false, "no such reserve unit");
    if (r.side !== side) return this.v(false, `${r.slot} belongs to ${r.side}`);
    if (this.s.arrived[r.id]) return this.v(false, `${r.slot} has already arrived`);
    if ((r.due ?? Infinity) > this.s.turn) return this.v(false, `${r.slot} is due on turn ${r.due} [19.1]`);
    const port = this.usablePorts(side).find((p) => p.hex[0] === action.via[0] && p.hex[1] === action.via[1]);
    if (!port) return this.v(false, "reinforcements enter at Tobruch or the OWN controlled home base [19.2/19.7]");
    return this.v(true);
  }

  private proposeLand(side: string, action: { port: [number, number] }): Verdict {
    if (this.s.phase !== "movement") return this.v(false, "supply lands in the movement portion [12.4]");
    if (this.s.landedThisTurn) return this.v(false, "one supply landing per player turn [12.2]");
    const pool = this.s.supplyPool[side] ?? [];
    if (!pool.length) return this.v(false, "no supply counters in the pool [12.1]");
    const max = ((this.scenario as { supply_max_on_board?: Record<string, number> }).supply_max_on_board ?? {})[side] ?? 99;
    const onBoard = this.sideUnits(side).filter((u) => this.isSupply(u)).length;
    if (onBoard >= max) return this.v(false, `at the on-board supply maximum (${max}) [12.1]`);
    const port = this.usablePorts(side).find((p) => p.hex[0] === action.port[0] && p.hex[1] === action.port[1]);
    if (!port) return this.v(false, "supply lands at Tobruch or the own controlled home base [12.4]");
    return this.v(true);
  }

  private proposeAv(
    side: string,
    action: { attackers: string[]; defender: string; supply: string; blockers?: string[] },
  ): Verdict {
    if (this.s.phase !== "movement") return this.v(false, "an AV is declared during movement [9.2]");
    const def = this.s.units[action.defender];
    if (!def || def.side === side) return this.v(false, "no such enemy defender");
    if (!this.isCombatUnit(def)) return this.v(false, "AV applies to combat units [9.1]");
    const attackers = action.attackers.map((id) => this.s.units[id]).filter(Boolean) as AkUnit[];
    if (attackers.length !== action.attackers.length) return this.v(false, "unknown attacker");
    for (const a of attackers) {
      if (a.side !== side) return this.v(false, `${a.name} belongs to ${a.side}`);
      if (!inContact(this.spec, [a.col, a.row], [def.col, def.row])) {
        return this.v(false, `${a.name} is not adjacent to the defender [9.1]`);
      }
    }
    const supply = this.s.units[action.supply];
    if (!supply || supply.side !== side || !this.isSupply(supply)) {
      return this.v(false, "an AV must name its sustaining supply at the instant [9.2, 9.6]");
    }
    if (this.s.noSustain.includes(supply.id) || this.s.suppliesUsed.includes(supply.id)) {
      return this.v(false, "that supply cannot sustain this turn [15.x]");
    }
    // the route is judged AT THE INSTANT — the victim's ZOC still stands
    if (!this.supplyRouteOk(supply, attackers.map((a) => [a.col, a.row] as Hex))) {
      return this.v(false, "the supply route is blocked at the declaration instant — the target's own ZOC still blocks [9.2, clarifications sec 10]");
    }
    const att = attackers.reduce((n, a) => n + a.att, 0);
    const defT = this.defenseTotal([def]);
    const o = this.odds(att, defT);
    if (o.auto) return this.v(true);
    // surrounded 5-1 [9.1]: every retreat exit of the victim lies in a ZOC
    if (att >= 5 * defT) {
      const ezoc = this.spec.zocHexes(this.board(), side);
      const exits = this.spec.grid
        .neighbors(def.col, def.row)
        .filter((nb) => this.spec.onMap(nb[0], nb[1]) && !this.spec.hexsideProhibited([def.col, def.row], nb));
      const allCovered = exits.every((nb) => ezoc.has(this.spec.hexKey(nb[0], nb[1])));
      if (allCovered) return this.v(true);
      return this.v(false, "5-1 without every retreat exit in a ZOC is no automatic victory [9.1]");
    }
    return this.v(false, "odds below 7-1 (or surrounded 5-1) are no automatic-elimination situation [9.1]");
  }

  private eligibleAttacker(id: string, side: string): Verdict | AkUnit {
    const u = this.s.units[id];
    if (!u) return this.v(false, `no such unit '${id}'`);
    if (u.side !== side) return this.v(false, `${u.name} belongs to ${u.side}`);
    if (!this.isCombatUnit(u)) return this.v(false, `${u.name} is not a combat unit`);
    if (this.s.unitsAttacked.includes(id)) return this.v(false, `${u.name} has already fought — one battle per unit per turn [11.8]`);
    if (this.s.advancedUnits.includes(id)) return this.v(false, `${u.name} advanced after combat [16.1]`);
    return u;
  }

  private proposeBattle(side: string, action: { attackers: string[]; defenders: string[]; supply?: string }): Verdict {
    if (this.s.phase !== "combat") return this.v(false, "battles are resolved in the combat portion [7.2]");
    if (!action.attackers?.length || !action.defenders?.length) {
      return this.v(false, "a battle needs attackers and defenders");
    }
    const attackers: AkUnit[] = [];
    for (const id of action.attackers) {
      const r = this.eligibleAttacker(id, side);
      if (!(r as AkUnit).id) return r as Verdict;
      attackers.push(r as AkUnit);
    }
    const defenders: AkUnit[] = [];
    for (const id of action.defenders) {
      const d = this.s.units[id];
      if (!d) return this.v(false, `no such unit '${id}'`);
      if (d.side === side) return this.v(false, `${d.name} is friendly`);
      if (this.isHq(d)) return this.v(false, `${d.name} cannot be attacked [22.4]`);
      if (this.s.attackedDefenders.includes(id)) return this.v(false, `${d.name} was already attacked — once per turn [11.7]`);
      defenders.push(d);
    }
    // whole stacks defend together; attacking INTO a fortress engages all [23.1]
    for (const d of defenders) {
      const mates = Object.values(this.s.units).filter(
        (u) => u.side === d.side && u.col === d.col && u.row === d.row && !this.isHq(u) && !defenders.includes(u),
      );
      if (mates.length) {
        return this.v(false, `${mates[0]!.name} shares the hex — a stack is attacked as one [11.7/23.1]`);
      }
    }
    for (const a of attackers) {
      for (const d of defenders) {
        if (!inContact(this.spec, [a.col, a.row], [d.col, d.row])) {
          return this.v(false, `${a.name} is not adjacent to ${d.name} — each attacker adjacent to every defender [8.5]`);
        }
      }
    }
    const att = attackers.reduce((n, a) => n + a.att, 0);
    const defT = this.defenseTotal(defenders);
    const o = this.odds(att, defT);
    if (o.belowMin) return this.v(false, `odds ${o.key} are worse than 1-6 — no voluntary attack below 1-6 [7.4/11.6]`);
    // an AV battle must match its declaration and needs no fresh checks [9.x]
    const av = this.s.avs.find(
      (x) => !x.resolved && x.defender === action.defenders[0] && action.defenders.length === 1,
    );
    if (!av && o.index === -1 && !o.auto) return this.v(false, `odds ${o.key} are not on the CRT`);
    // attack supply [14.1/14.3]: needed at 1-2 or better
    const needsSupply = (() => {
      if (o.auto) return true;
      const [a, b] = o.key.split("-").map(Number);
      return a! > b! || (a === 1 && b === 1) || o.key === "1-2";
    })();
    if (needsSupply) {
      if (!action.supply) return this.v(false, "no attack at odds of 1-2 or better without a sustaining supply [14.1]");
      const sup = this.s.units[action.supply];
      if (!sup || sup.side !== side || !this.isSupply(sup)) return this.v(false, "the named supply is not a friendly supply unit [14.1]");
      if (this.s.noSustain.includes(sup.id)) return this.v(false, "a supply captured this turn cannot sustain [15.33]");
      if (!this.supplyRouteOk(sup, attackers.map((a) => [a.col, a.row] as Hex))) {
        return this.v(false, "every attacker must lie within five hexes of the supply, route free of enemy ZOC and prohibited ground [14.2]");
      }
    }
    return this.v(true);
  }

  /**
   * is there ANY legal battle this unit could join? tries every subset of its
   * adjacent enemy stacks, alone and with every friendly unit that could
   * legally co-attack, with and without each sustaining supply [7.4, 14.1-14.3]
   */
  private hasAnyLegalAttack(u: AkUnit): boolean {
    const side = u.side;
    const stacks = new Map<string, AkUnit[]>();
    for (const e of Object.values(this.s.units)) {
      if (e.side === side || !this.isCombatUnit(e)) continue;
      if (this.s.attackedDefenders.includes(e.id)) continue;
      if (!inContact(this.spec, [u.col, u.row], [e.col, e.row])) continue;
      const k = this.spec.hexKey(e.col, e.row);
      if (stacks.has(k)) continue;
      // the whole stack defends as one, supplies included [11.7/15.322]
      stacks.set(
        k,
        Object.values(this.s.units).filter((x) => x.side !== side && x.col === e.col && x.row === e.row && !this.isHq(x)),
      );
    }
    const keys = [...stacks.keys()];
    if (!keys.length) return false;
    const supplies = this.sideUnits(side)
      .filter((s) => this.isSupply(s))
      .map((s) => s.id);
    for (let mask = 1; mask < 1 << keys.length; mask++) {
      const defenders = keys.filter((_, i) => mask & (1 << i)).flatMap((k) => stacks.get(k)!);
      const dIds = defenders.map((d) => d.id);
      const helpers = Object.values(this.s.units).filter(
        (f) =>
          f.side === side &&
          f.id !== u.id &&
          this.isCombatUnit(f) &&
          !this.s.unitsAttacked.includes(f.id) &&
          !this.s.advancedUnits.includes(f.id) &&
          defenders.every((d) => inContact(this.spec, [f.col, f.row], [d.col, d.row])),
      );
      for (const attackers of [[u.id], [u.id, ...helpers.map((h) => h.id)]]) {
        for (const supply of [undefined, ...supplies]) {
          if (this.proposeBattle(side, { attackers, defenders: dIds, supply }).legal) return true;
        }
      }
    }
    return false;
  }

  /** does this unit still owe an attack [8.4]? */
  private owesAttack(u: AkUnit): boolean {
    if (this.s.unitsAttacked.includes(u.id) || this.s.advancedUnits.includes(u.id)) return false;
    const key = this.spec.hexKey(u.col, u.row);
    return Object.values(this.s.units).some(
      (e) =>
        e.side !== u.side &&
        this.isCombatUnit(e) &&
        !e.zoc_negated &&
        !this.s.attackedDefenders.includes(e.id) &&
        this.spec.zocOf(e).has(key),
    );
  }

  /**
   * a unit forced to attack that can make no legal attack is removed before
   * the battles [7.4]; rejected while any legal attack (even a supplied 1-2)
   * exists
   */
  private proposeForcedElim(side: string, action: { unit: string }): Verdict {
    if (this.s.phase !== "combat") return this.v(false, "forced eliminations happen in the combat portion [7.4]");
    const u = this.s.units[action.unit];
    if (!u || u.side !== side) return this.v(false, "no such friendly unit");
    if (!this.isCombatUnit(u)) return this.v(false, `${u.name} is not a combat unit`);
    if (!this.owesAttack(u)) return this.v(false, `${u.name} has no unresolved attack obligation [8.4]`);
    if (this.hasAnyLegalAttack(u)) {
      return this.v(false, `${u.name} has a legal attack and may not be force-eliminated [8.4]`);
    }
    return this.v(true);
  }

  private proposeCaptureSupply(side: string, action: { unit: string; supply: string }): Verdict {
    const r = this.eligibleAttacker(action.unit, side);
    if (!(r as AkUnit).id) return r as Verdict;
    const u = r as AkUnit;
    const sup = this.s.units[action.supply];
    if (!sup || sup.side === side || !this.isSupply(sup)) return this.v(false, "no such enemy supply");
    if (this.s.phase !== "combat") {
      return this.v(false, "a guarded or fortress supply is 'attacked' in the combat portion [15.23/15.322]");
    }
    if (!inContact(this.spec, [u.col, u.row], [sup.col, sup.row])) {
      return this.v(false, `${u.name} is not adjacent to the supply`);
    }
    return this.v(true);
  }

  private proposeReplace(side: string, action: { unit: string; port: [number, number] }): Verdict {
    const cfg = (this.scenario as { replacements?: { start_turn: number } }).replacements;
    if (!cfg) return this.v(false, "this scenario has no replacements");
    if (this.s.turn < cfg.start_turn) return this.v(false, `replacements begin only at the configured turn [20.1]`);
    const dead = this.s.dead.includes(action.unit);
    const ru = [...this.scenario.units, ...(this.scenario.reserve ?? [])].find((x) => x.id === action.unit);
    if (!dead || !ru) return this.v(false, "only an eliminated unit returns as a replacement [20.1]");
    if (ru.side !== side) return this.v(false, "a player replaces only his own units [20.1]");
    const [att] = this.spec.stats(ru.slot);
    if ((this.s.repl[side] ?? 0) < att) return this.v(false, `${att} replacement factors needed, ${this.s.repl[side] ?? 0} banked [20.4]`);
    const port = this.usablePorts(side).find((p) => p.hex[0] === action.port[0] && p.hex[1] === action.port[1]);
    if (!port) return this.v(false, "replacements enter at a controlled own port [20.4/19.2]");
    return this.v(true);
  }

  private subGroup(slot: string): "arm" | "inf" {
    return /\bArm\b/i.test(slot) ? "arm" : "inf"; // 21.1: armor group = armor + armored infantry
  }

  private proposeSubstitute(side: string, action: { units: string[]; sub: string }): Verdict {
    const cfg = (this.scenario as { substitutes?: { start_turn: number; side: string } }).substitutes;
    if (!cfg) return this.v(false, "this scenario has no substitutes");
    if (side !== cfg.side) return this.v(false, `substitutes are ${cfg.side}'s [21.1]`);
    if (this.s.turn < cfg.start_turn) return this.v(false, "substitutes are not yet available [21.1]");
    if (this.s.phase !== "combat") return this.v(false, "substitution happens at the END of the movement portion [21.2]");
    const sub = (this.scenario.reserve ?? []).find((x) => x.id === action.sub || x.slot === action.sub);
    if (!sub || this.s.arrived[sub.id]) return this.v(false, "no such available substitute counter");
    const units = action.units.map((id) => this.s.units[id]).filter(Boolean) as AkUnit[];
    if (units.length !== action.units.length) return this.v(false, "unknown component unit");
    const hexes = new Set(units.map((u) => this.spec.hexKey(u.col, u.row)));
    if (hexes.size !== 1) return this.v(false, "components must share one hex [21.2]");
    const group = this.subGroup(sub.slot);
    for (const u of units) {
      if (u.side !== side) return this.v(false, `${u.name} is not yours`);
      if (this.subGroup(u.name) !== group) {
        return this.v(false, `${u.name} is the wrong type for this substitute — armor for armor/armored-infantry, infantry for infantry/recce [21.1]`);
      }
    }
    const total = units.reduce((n, u) => n + u.att, 0);
    const [subAtt] = this.spec.stats(sub.slot);
    if (total !== subAtt) return this.v(false, `component attack factors (${total}) must equal the substitute's (${subAtt}) [21.1]`);
    return this.v(true);
  }

  private proposeBreakdown(side: string, action: { sub: string; into: string[] }): Verdict {
    const sub = this.s.units[action.sub];
    if (!sub || sub.side !== side) return this.v(false, "no such friendly substitute on the board");
    const comps = this.s.subComponents[action.sub];
    if (!comps) return this.v(false, `${sub.name} is not a formed substitute [21.3]`);
    if (this.s.phase !== "combat") return this.v(false, "breakdown happens at the end of the movement portion [21.3]");
    return this.v(true);
  }

  private proposeDecision(side: string, action: AkAction): Verdict {
    const d = this.pendingDecision();
    if (!d) return this.v(false, "no decision is pending");
    if (action.type === "retreat_to") {
      if (d.kind !== "retreat") return this.v(false, `the pending decision is a ${d.kind}`);
      const p = d.retreat;
      if (action.unit !== p.unit) return this.v(false, "another unit's retreat is pending");
      if (side !== p.side) return this.v(false, `the WINNER chooses the retreat route [7.6] — ${p.side}'s choice`);
      const key = this.spec.hexKey(action.dest[0], action.dest[1]);
      if (!p.open.includes(key)) return this.v(false, `${key} is not a legal retreat step [7.61]`);
      return this.v(true);
    }
    if (action.type === "exchange_losses") {
      if (d.kind !== "exchange") return this.v(false, `the pending decision is a ${d.kind}`);
      if (side !== d.exchange.side) return this.v(false, `the losses are ${d.exchange.side}'s to choose [7.5]`);
      const pool = d.exchange.pool.map((id) => this.s.units[id]).filter(Boolean) as AkUnit[];
      const chosen = action.units.map((id) => this.s.units[id]).filter(Boolean) as AkUnit[];
      if (chosen.length !== action.units.length || chosen.some((u) => !d.exchange.pool.includes(u.id))) {
        return this.v(false, "exchange losses come from the involved units [7.5]");
      }
      const dbl = new Set(this.combatCfg.defense_double_terrain ?? []);
      const val = (u: AkUnit) =>
        d.exchange.side === this.s.mover ? u.att : u.dfn * (dbl.has(this.spec.hexTerrain(u.col, u.row) ?? "") ? 2 : 1);
      const total = chosen.reduce((n, u) => n + val(u), 0);
      const poolTotal = pool.reduce((n, u) => n + val(u), 0);
      if (poolTotal > d.exchange.required && total < d.exchange.required) {
        return this.v(false, `removed factors (${total}) must reach the smaller side's total (${d.exchange.required}) [7.5]`);
      }
      if (poolTotal <= d.exchange.required && chosen.length !== pool.length) {
        return this.v(false, "the whole involved force is lost [7.5]");
      }
      return this.v(true);
    }
    // advance / decline
    if (d.kind !== "advance") return this.v(false, `the pending decision is a ${d.kind}`);
    if (side !== d.advance.side) return this.v(false, `the advance is ${d.advance.side}'s option [16.1]`);
    if (action.type === "decline_advance") return this.v(true);
    if (action.type === "advance") {
      const u = this.s.units[action.unit];
      if (!u || !d.advance.candidates.includes(action.unit)) {
        return this.v(false, "only a surviving attacking unit may advance [16.1]");
      }
      const dest = action.dest ?? d.advance.hexes[0]!;
      if (!d.advance.hexes.some(([c, r]) => c === dest[0] && r === dest[1])) {
        return this.v(false, "that hex was not vacated by this combat [16.1]");
      }
      return this.v(true);
    }
    return this.v(false, "unknown decision action");
  }

  private proposeEndCombat(side: string): Verdict {
    if (this.s.phase !== "combat") return this.v(false, "not the combat portion");
    const unresolvedAv = this.s.avs.find((a) => !a.resolved);
    if (unresolvedAv) {
      return this.v(false, "the declared Automatic Victory must be resolved before the turn ends [9.1, 9.6]");
    }
    const unresolved = this.mandatoryTargets();
    if (unresolved.length) {
      const names = unresolved.slice(0, 3).map((u) => `${u.name} (${this.spec.hexKey(u.col, u.row)})`);
      return this.v(
        false,
        `mandatory combat unresolved: ${names.join(", ")} — every enemy combat unit whose ZOC covers friendly units must be attacked, every friendly unit in an enemy ZOC must attack [8.4]`,
      );
    }
    return this.v(true);
  }

  mandatoryTargets(): AkUnit[] {
    const side = this.s.mover;
    const out: AkUnit[] = [];
    for (const e of Object.values(this.s.units)) {
      if (e.side === side || !this.isCombatUnit(e) || e.zoc_negated) continue;
      if (this.s.attackedDefenders.includes(e.id)) continue;
      const zoc = this.spec.zocOf(e);
      const engaged = Object.values(this.s.units).filter(
        (f) =>
          f.side === side &&
          this.isCombatUnit(f) &&
          zoc.has(this.spec.hexKey(f.col, f.row)) &&
          !this.s.unitsAttacked.includes(f.id) &&
          !this.s.advancedUnits.includes(f.id),
      );
      if (engaged.length) out.push(e);
    }
    return out;
  }

  pendingDecision():
    | { kind: "exchange"; exchange: { side: string; required: number; pool: string[] } }
    | { kind: "retreat"; retreat: { unit: string; side: string; open: string[]; displace: string[] } }
    | { kind: "advance"; advance: { side: string; hexes: Array<[number, number]>; candidates: string[] } }
    | null {
    if (this.s.pendingExchange) return { kind: "exchange", exchange: this.s.pendingExchange };
    const p = this.s.pendingRetreats[0];
    if (p) return { kind: "retreat", retreat: { unit: p.unit, side: p.side, open: p.open, displace: [] } };
    if (this.s.pendingAdvance) return { kind: "advance", advance: this.s.pendingAdvance };
    return null;
  }

  // ------------------------------------------------------------ submit/apply
  submit(side: string, action: AkAction): Verdict {
    const wasOver = this.s.over;
    const verdict = this.propose(side, action);
    if (verdict.legal) this.apply(side, action, verdict);
    this.append({ side, action, verdict });
    if (verdict.legal) {
      this.updateTrackedControl();
      this.autoResolve();
    }
    if (!wasOver && this.s.over) {
      this.append({ event: "game_over", score: this.finalScore() });
    }
    return verdict;
  }

  private apply(side: string, action: AkAction, verdict: Verdict): void {
    switch (action.type) {
      case "move": {
        const u = this.s.units[action.unit]!;
        const prey = this.loneEnemySupplyAt(side, action.dest);
        u.col = action.dest[0];
        u.row = action.dest[1];
        this.s.moved[u.id] = true;
        if (prey) this.captureSupply(prey, side, { noSustain: false, canMove: true });
        break;
      }
      case "enter": {
        const r = (this.scenario.reserve ?? []).find((x) => x.id === action.unit)!;
        this.s.arrived[r.id] = true;
        const u = this.makeUnit({ ...r, hex: action.via });
        this.s.units[u.id] = u; // may move this turn [19.2]
        break;
      }
      case "land_supply": {
        this.s.landedThisTurn = true;
        const windows = ((this.scenario as { supply_table?: { windows: Array<{ turns: [number, number]; sunk: number[] }> } }).supply_table?.windows ?? []);
        const w = windows.find((x) => this.s.turn >= x.turns[0] && this.s.turn <= x.turns[1]);
        if (w) {
          const [die] = this.roll(1);
          if (w.sunk.includes(die!)) {
            this.auto(`the supply convoy is SUNK (die ${die}) [12.2]`);
            break;
          }
        }
        const pool = this.s.supplyPool[side]!;
        const id = pool.shift()!;
        const r = [...(this.scenario.reserve ?? []), ...this.scenario.units].find((x) => x.id === id);
        const u = this.makeUnit({ ...(r ?? { id, slot: `${side} Supply`, side }), id, hex: action.port } as ScenarioUnit);
        u.col = action.port[0];
        u.row = action.port[1];
        this.s.units[id] = u;
        break;
      }
      case "destroy_supply": {
        const u = this.s.units[action.unit]!;
        delete this.s.units[u.id];
        this.s.supplyPool[side] = [...(this.s.supplyPool[side] ?? []), u.id];
        break;
      }
      case "declare_av": {
        const def = this.s.units[action.defender]!;
        def.zoc_negated = true; // 9.1: others may pass, never end, on its hex
        for (const id of [...action.attackers, ...(action.blockers ?? [])]) {
          this.s.moved[id] = true; // frozen for the rest of the turn [9.2/9.3]
        }
        this.s.avs.push({
          attackers: action.attackers,
          defender: action.defender,
          supply: action.supply,
          blockers: action.blockers ?? [],
          resolved: false,
        });
        break;
      }
      case "end_movement": {
        // AV supplies are revalidated and expended [9.2, 14.5, 9.6]
        for (const av of this.s.avs) {
          if (!av.resolved && !this.s.suppliesUsed.includes(av.supply)) {
            this.s.suppliesUsed.push(av.supply);
          }
        }
        this.s.phase = "combat";
        // 11.9 sweep: isolated in enemy ZOC with no legal attack — eliminated
        // before combat [11.9, 24.1, clarifications 5]
        const ezoc = this.spec.zocHexes(this.board(), this.spec.enemy(side));
        for (const u of [...this.sideUnits(side)]) {
          if (!this.isCombatUnit(u)) continue;
          if (!ezoc.has(this.spec.hexKey(u.col, u.row))) continue;
          if (this.inSupplyTrace(u)) continue;
          if (this.hasAnyLegalAttack(u)) continue;
          this.eliminate(u);
          this.auto(`${u.name} is isolated in enemy ZOC with no legal attack — eliminated before combat [11.9, clarifications 5]`);
        }
        break;
      }
      case "battle":
        verdict.combat = this.resolveBattle(side, action) as Verdict["combat"];
        break;
      case "forced_elim": {
        const u = this.s.units[action.unit]!;
        this.eliminate(u);
        this.auto(`${u.name} cannot attack at legal odds — eliminated before the battles [7.4]`);
        break;
      }
      case "capture_supply": {
        const u = this.s.units[action.unit]!;
        const sup = this.s.units[action.supply]!;
        this.s.unitsAttacked.push(u.id); // may not also join a battle [11.8]
        const inFortress = (this.combatCfg.advance as { into_terrain?: string[] })?.into_terrain?.includes(
          this.spec.hexTerrain(sup.col, sup.row) ?? "",
        );
        const vacated: [number, number] = [sup.col, sup.row];
        const lone = !Object.values(this.s.units).some(
          (x) => x.id !== sup.id && x.side === sup.side && x.col === sup.col && x.row === sup.row,
        );
        this.captureSupply(sup, side, { noSustain: true, canMove: !inFortress });
        if (inFortress && lone) {
          this.s.pendingAdvance = { side, hexes: [vacated], candidates: [u.id] }; // [16.3]
        }
        break;
      }
      case "retreat_to":
        this.applyRetreatStep(action as { unit: string; dest: [number, number] });
        break;
      case "advance": {
        const p = this.s.pendingAdvance!;
        const u = this.s.units[action.unit]!;
        const dest = action.dest ?? p.hexes[0]!;
        u.col = dest[0];
        u.row = dest[1];
        this.s.advancedUnits.push(u.id);
        this.s.pendingAdvance = null;
        break;
      }
      case "decline_advance":
        this.s.pendingAdvance = null;
        break;
      case "exchange_losses": {
        for (const id of action.units) this.eliminate(this.s.units[id]!);
        this.s.pendingExchange = null;
        break;
      }
      case "replace": {
        const ru = [...this.scenario.units, ...(this.scenario.reserve ?? [])].find((x) => x.id === action.unit)!;
        const [att] = this.spec.stats(ru.slot);
        this.s.repl[side] = (this.s.repl[side] ?? 0) - att;
        this.s.dead = this.s.dead.filter((d) => d !== action.unit);
        const u = this.makeUnit({ ...ru, hex: action.port });
        u.col = action.port[0];
        u.row = action.port[1];
        this.s.units[u.id] = u; // may move this turn [20.4]
        break;
      }
      case "substitute": {
        const sub = (this.scenario.reserve ?? []).find((x) => x.id === action.sub || x.slot === action.sub)!;
        const units = action.units.map((id) => this.s.units[id]!) as AkUnit[];
        const at: [number, number] = [units[0]!.col, units[0]!.row];
        this.s.subComponents[sub.id] = units.map((u) => ({
          id: u.id,
          slot: u.name,
          side: u.side,
          hex: [u.col, u.row],
          cls: u.cls ?? undefined,
        }));
        for (const u of units) delete this.s.units[u.id];
        this.s.arrived[sub.id] = true;
        const su = this.makeUnit({ ...sub, hex: at });
        this.s.units[su.id] = su;
        this.s.moved[su.id] = true; // no movement on the placement turn [21.2]
        break;
      }
      case "breakdown": {
        const sub = this.s.units[action.sub]!;
        const comps = this.s.subComponents[action.sub]!;
        delete this.s.units[sub.id];
        this.s.arrived[action.sub] = false;
        for (const c of comps) {
          const u = this.makeUnit({ ...c, hex: [sub.col, sub.row] });
          u.col = sub.col;
          u.row = sub.row;
          this.s.units[u.id] = u;
          this.s.moved[u.id] = true;
        }
        delete this.s.subComponents[action.sub];
        break;
      }
      case "end_combat":
        this.endPlayerTurn();
        break;
    }
  }

  private captureSupply(sup: AkUnit, captorSide: string, opts: { noSustain: boolean; canMove: boolean }): void {
    delete this.s.units[sup.id];
    this.s.supplyPool[sup.side] = [...(this.s.supplyPool[sup.side] ?? []), sup.id];
    const cap = (this.scenario.reserve ?? []).find(
      (r) => r.side === captorSide && /captured/i.test(r.slot) && !this.s.arrived[r.id],
    );
    if (cap) {
      this.s.arrived[cap.id] = true;
      const u = this.makeUnit({ ...cap, hex: [sup.col, sup.row] });
      u.col = sup.col;
      u.row = sup.row;
      this.s.units[u.id] = u;
      if (opts.noSustain) this.s.noSustain.push(u.id);
      if (!opts.canMove) this.s.moved[u.id] = true;
      else if (this.s.phase === "combat") this.s.canMoveInCombat.push(u.id); // [15.33/15.34]
      this.auto(`${sup.name} CAPTURED — ${cap.slot} stands in its place; the original returns to the ${sup.side} pool [15.2x]`);
    } else {
      this.auto(`${sup.name} CAPTURED and removed — no captured-supply counter available [15.2x]`);
    }
  }

  // ------------------------------------------------------------ battle
  private resolveBattle(side: string, action: { attackers: string[]; defenders: string[]; supply?: string }) {
    const attackers = action.attackers.map((id) => this.s.units[id]!) as AkUnit[];
    const defenders = action.defenders.map((id) => this.s.units[id]!) as AkUnit[];
    const attTotal = attackers.reduce((n, a) => n + a.att, 0);
    const defTotal = this.defenseTotal(defenders);
    const o = this.odds(attTotal, defTotal);
    const av = this.s.avs.find((x) => !x.resolved && x.defender === action.defenders[0]);
    if (av) av.resolved = true;
    if (action.supply && !this.s.suppliesUsed.includes(action.supply)) {
      this.s.suppliesUsed.push(action.supply); // one supply, any number of battles [14.4]
    }
    this.s.unitsAttacked.push(...action.attackers);
    this.s.attackedDefenders.push(...action.defenders);

    const defenderHexes = [...new Set(defenders.map((d) => this.spec.hexKey(d.col, d.row)))];
    let result: string;
    let die: number | null = null;
    if (o.auto) {
      result = "DE"; // automatic elimination, no die [9.1, 7.4]
    } else {
      [die] = this.roll(1) as [number];
      result = crtLookup(this.combatCfg, o.index, die);
    }

    const eliminated: string[] = [];
    if (result === "DE") {
      for (const d of defenders) {
        this.eliminate(d);
        eliminated.push(d.id);
      }
    } else if (result === "AE") {
      for (const a of attackers) {
        this.eliminate(a);
        eliminated.push(a.id);
      }
    } else if (result === "EX") {
      // the side with fewer involved factors removes all; the other removes
      // at least as much [7.5] — defender factors count doubling [10.2]
      if (attTotal <= defTotal) {
        for (const a of attackers) {
          this.eliminate(a);
          eliminated.push(a.id);
        }
        this.s.pendingExchange = { side: defenders[0]!.side, required: attTotal, pool: defenders.map((d) => d.id) };
      } else {
        for (const d of defenders) {
          this.eliminate(d);
          eliminated.push(d.id);
        }
        this.s.pendingExchange = { side, required: defTotal, pool: attackers.map((a) => a.id) };
      }
    } else if (result === "DB2" || result === "AB2") {
      const losers = result === "DB2" ? defenders : attackers;
      const winner = result === "DB2" ? side : this.spec.enemy(side);
      for (const u of [...losers].sort((a, b) => a.id.localeCompare(b.id))) {
        this.queueRetreat(u, winner);
      }
    }
    // advance only into a vacated fortress/escarpment hex [16.1]
    if (result === "DE" || result === "EX" || result === "DB2") {
      const advTerr = new Set((this.combatCfg.advance as { into_terrain?: string[] })?.into_terrain ?? []);
      const cand = defenderHexes.filter((k) => {
        const [c, r] = this.spec.grid.parseHexnum(k);
        return advTerr.has(this.spec.hexTerrain(c, r) ?? "");
      });
      if (cand.length) this.deferredAdvance = { hexes: cand, side, candidates: action.attackers };
    }
    return {
      odds: o.key,
      column: o.key,
      die: die ?? 0,
      result,
      resultText: (this.combatCfg.crt.results[result] ?? result) + (o.auto ? " — automatic elimination, no die [9.1]" : ""),
      attTotal,
      defTotal,
      defMult: 1,
      bombardment: false,
      eliminated,
    };
  }

  // ------------------------------------------------------------ retreats [7.6x]
  private retreatStepOptions(u: AkUnit, visited: string[]): string[] {
    const enemy = this.spec.enemy(u.side);
    const ezoc = this.spec.zocHexes(
      this.board().filter((x) => x.id !== u.id),
      enemy,
    );
    const out: string[] = [];
    for (const nb of this.spec.grid.neighbors(u.col, u.row)) {
      const key = this.spec.hexKey(nb[0], nb[1]);
      if (visited.includes(key)) continue; // no hex twice, no return [clarif 9]
      if (!this.spec.onMap(nb[0], nb[1])) continue; // sea/Qattara/off-board [7.61]
      if (this.spec.hexsideProhibited([u.col, u.row], nb)) continue;
      if (ezoc.has(key)) continue; // never into/through enemy ZOC [7.61]
      const here = Object.values(this.s.units).filter((x) => x.id !== u.id && x.col === nb[0] && x.row === nb[1]);
      if (here.some((x) => x.side !== u.side && !this.isSupply(x))) continue; // enemy combat unit
      out.push(key);
    }
    return out.sort();
  }

  /** a step is viable when a legal SECOND step exists beyond it [7.62] */
  private viableFirstSteps(u: AkUnit, from: [number, number]): string[] {
    const first = this.retreatStepOptions(u, [this.spec.hexKey(from[0], from[1])]);
    return first.filter((k1) => {
      const [c, r] = this.spec.grid.parseHexnum(k1);
      const ghost = { ...u, col: c, row: r };
      const second = this.retreatStepOptions(ghost, [this.spec.hexKey(from[0], from[1]), k1]).filter((k2) => {
        // the END hex must respect stacking [7.61]
        const [c2, r2] = this.spec.grid.parseHexnum(k2);
        const friendly = Object.values(this.s.units).filter(
          (x) => x.id !== u.id && x.side === u.side && x.col === c2 && x.row === r2,
        );
        if (!friendly.length) return true;
        return this.spec.stackOk(ghost, [c2, r2], this.board().filter((x) => x.id !== u.id));
      });
      return second.length > 0;
    });
  }

  private queueRetreat(u: AkUnit, winnerSide: string): void {
    const from: [number, number] = [u.col, u.row];
    const open = this.viableFirstSteps(u, from);
    if (!open.length) {
      this.eliminate(u);
      this.auto(`${u.name} has no legal two-hex retreat — eliminated [7.61/23.7]`);
      return;
    }
    this.s.pendingRetreats.push({
      unit: u.id,
      side: winnerSide,
      from,
      visited: [this.spec.hexKey(from[0], from[1])],
      step: 1,
      open,
    });
  }

  private applyRetreatStep(action: { unit: string; dest: [number, number] }): void {
    const p = this.s.pendingRetreats[0]!;
    const u = this.s.units[p.unit]!;
    const key = this.spec.hexKey(action.dest[0], action.dest[1]);
    // retreat over a LONE enemy supply captures it for the RETREATER's side [15.22]
    const prey = this.loneEnemySupplyAt(u.side, action.dest);
    u.col = action.dest[0];
    u.row = action.dest[1];
    if (prey) this.captureSupply(prey, u.side, { noSustain: true, canMove: false });
    p.visited.push(key);
    if (p.step === 1) {
      p.step = 2;
      p.open = this.retreatStepOptions(u, p.visited).filter((k2) => {
        const [c2, r2] = this.spec.grid.parseHexnum(k2);
        const friendly = Object.values(this.s.units).filter(
          (x) => x.id !== u.id && x.side === u.side && x.col === c2 && x.row === r2,
        );
        if (!friendly.length) return true;
        return this.spec.stackOk(u, [c2, r2], this.board().filter((x) => x.id !== u.id));
      });
      if (!p.open.length) {
        // should not happen (first steps are pre-filtered), but stay honest
        this.s.pendingRetreats.shift();
        this.eliminate(u);
        this.auto(`${u.name} trapped mid-retreat — eliminated [7.61]`);
      }
      return;
    }
    this.s.pendingRetreats.shift();
  }

  private autoResolve(): void {
    for (let guard = 0; guard < 64; guard++) {
      // promote deferred advances once retreats/exchanges settle
      if (
        this.deferredAdvance &&
        !this.s.pendingRetreats.length &&
        !this.s.pendingExchange
      ) {
        const d = this.deferredAdvance;
        this.deferredAdvance = null;
        const vacated = d.hexes.filter(
          (k) => !Object.values(this.s.units).some((x) => this.spec.hexKey(x.col, x.row) === k),
        );
        const candidates = d.candidates.filter((id) => this.s.units[id]);
        if (vacated.length && candidates.length) {
          this.s.pendingAdvance = {
            side: d.side,
            hexes: vacated.map((k) => hx(this.spec.grid.parseHexnum(k))),
            candidates,
          };
        }
      }
      const d = this.pendingDecision();
      if (!d) return;
      if (d.kind === "retreat" && d.retreat.open.length === 1) {
        const p = this.s.pendingRetreats[0]!;
        const u = this.s.units[p.unit];
        if (!u) {
          this.s.pendingRetreats.shift();
          continue;
        }
        this.applyRetreatStep({ unit: p.unit, dest: this.spec.grid.parseHexnum(d.retreat.open[0]!) });
        this.auto(`${u.name} retreats to ${d.retreat.open[0]} (only route) [7.6]`);
        continue;
      }
      if (d.kind === "exchange") {
        const pool = d.exchange.pool.map((id) => this.s.units[id]).filter(Boolean) as AkUnit[];
        if (!pool.length) {
          this.s.pendingExchange = null;
          continue;
        }
        const dbl = new Set(this.combatCfg.defense_double_terrain ?? []);
        const val = (u: AkUnit) =>
          d.exchange.side === this.s.mover ? u.att : u.dfn * (dbl.has(this.spec.hexTerrain(u.col, u.row) ?? "") ? 2 : 1);
        const total = pool.reduce((n, u) => n + val(u), 0);
        if (total <= d.exchange.required || pool.length === 1) {
          for (const u of pool) this.eliminate(u);
          this.s.pendingExchange = null;
          this.auto(`exchange: the whole involved force is removed [7.5]`);
          continue;
        }
        return;
      }
      return;
    }
  }

  private eliminate(u: AkUnit): void {
    if (this.isHq(u)) return; // Rommel cannot be eliminated [22.4]
    delete this.s.units[u.id];
    if (this.isSupply(u)) {
      this.s.supplyPool[u.side] = [...(this.s.supplyPool[u.side] ?? []), u.id];
      return;
    }
    this.s.dead.push(u.id);
    const winner = this.spec.enemy(u.side);
    this.s.cspEliminated[winner] = (this.s.cspEliminated[winner] ?? 0) + u.att;
  }

  // ------------------------------------------------------------ turn end
  private endPlayerTurn(): void {
    const side = this.s.mover;
    // 24.5 and the isolation end-snapshot are judged BEFORE the expended
    // supplies leave: they were on the board through this turn
    const hasSupply = this.sideUnits(side).some((u) => this.isSupply(u));
    // expended attack supplies leave the board [14.1]
    for (const id of this.s.suppliesUsed) {
      const u = this.s.units[id];
      if (u) {
        delete this.s.units[id];
        this.s.supplyPool[side] = [...(this.s.supplyPool[side] ?? []), id];
        this.auto(`${u.name} expended sustaining attacks — removed [14.1]`);
      }
    }
    // isolation bookkeeping [24.2, clarifications 8]: in supply at start OR end
    for (const u of this.sideUnits(side)) {
      if (!this.isCombatUnit(u)) continue;
      const inSupplyEnd = this.inSupplyTrace(u);
      const startFlag = this.s.iso[`start:${u.id}`] === 1;
      if (!inSupplyEnd && startFlag) {
        this.s.iso[u.id] = (this.s.iso[u.id] ?? 0) + 1;
        if (this.s.iso[u.id]! >= 2) {
          this.eliminate(u);
          this.auto(`${u.name} isolated two consecutive turns — eliminated [24.2]`);
        }
      } else if (inSupplyEnd) {
        delete this.s.iso[u.id];
      }
      delete this.s.iso[`start:${u.id}`];
    }
    // 24.5: no supply on board for two consecutive own turns loses the game
    this.s.noSupplyTurns[side] = hasSupply ? 0 : (this.s.noSupplyTurns[side] ?? 0) + 1;
    if ((this.s.noSupplyTurns[side] ?? 0) >= 2) {
      for (const u of this.sideUnits(side)) {
        if (this.isCombatUnit(u)) this.eliminate(u);
      }
      this.s.over = true;
      this.s.winner = this.spec.enemy(side);
      this.auto(`${side} had no supply units on board for two consecutive turns — all units lost, the game with them [24.5]`);
      return;
    }
    this.checkControlVictory("end");
    this.checkWipeout();
    if (this.s.over) return;

    // hand over
    const next = this.spec.enemy(side);
    this.s.mover = next;
    this.s.phase = "movement";
    if (next === this.scenario.game.first_player) {
      this.s.turn += 1;
      if (this.s.turn > this.s.turns) {
        this.s.over = true;
        this.s.winner = this.s.winner ?? "Allied"; // 4.2: survive the campaign
        return;
      }
    }
    this.s.moved = {};
    this.s.unitsAttacked = [];
    this.s.attackedDefenders = [];
    this.s.advancedUnits = [];
    this.s.avs = [];
    this.s.suppliesUsed = [];
    this.s.noSustain = [];
    this.s.canMoveInCombat = [];
    this.s.landedThisTurn = false;
    for (const u of Object.values(this.s.units)) delete u.zoc_negated;
    // start-of-turn bookkeeping for the new mover
    for (const u of this.sideUnits(next)) {
      if (this.isCombatUnit(u) && !this.inSupplyTrace(u)) this.s.iso[`start:${u.id}`] = 1;
    }
    const repl = (this.scenario as { replacements?: { start_turn: number; rates: Record<string, { homebase: number; fortress_port: number }> } }).replacements;
    if (repl && this.s.turn >= repl.start_turn) {
      const rate = repl.rates[next];
      if (rate) {
        let gained = 0;
        const home = this.usablePorts(next).find((p) => /home/i.test(p.name));
        if (home) gained += rate.homebase;
        const tob = this.usablePorts(next).find((p) => /tobruch|tobruk/i.test(p.name));
        if (tob) gained += rate.fortress_port;
        if (gained) this.s.repl[next] = (this.s.repl[next] ?? 0) + gained;
      }
    }
    this.checkControlVictory("start");
  }

  /** both fortresses + both home bases for two consecutive own turns [4.1] */
  private checkControlVictory(_when: "start" | "end"): void {
    if (!this.spec.terrain) return;
    const targets: Array<[number, number]> = [];
    for (const [k, v] of Object.entries(this.spec.terrain.hexes)) {
      if (v.t === "fortress" || v.t === "homebase") targets.push(hx(this.spec.grid.parseHexnum(k)));
    }
    for (const side of this.spec.sideOrder) {
      const all = targets.every((h) => this.controlsHex(side, h));
      this.s.controlStreak[side] = all ? (this.s.controlStreak[side] ?? 0) + 1 : 0;
      // start+end of two consecutive own player turns = 4 checkpoints
      if ((this.s.controlStreak[side] ?? 0) >= 4) {
        this.s.over = true;
        this.s.winner = side;
      }
    }
  }

  private checkWipeout(): void {
    for (const side of this.spec.sideOrder) {
      const combat = this.sideUnits(side).filter((u) => this.isCombatUnit(u));
      if (combat.length === 0) {
        this.s.over = true;
        this.s.winner = this.spec.enemy(side);
      }
    }
  }

  finalScore(): Score {
    const [a, b] = this.spec.sideOrder;
    return {
      vp: { [a]: this.s.cspEliminated[a] ?? 0, [b]: this.s.cspEliminated[b] ?? 0 },
      breakdown: {
        [a]: { "enemy factors eliminated": this.s.cspEliminated[a] ?? 0 },
        [b]: { "enemy factors eliminated": this.s.cspEliminated[b] ?? 0 },
      },
      winner: this.s.winner,
    };
  }

  exitOptions(_unitId: string): Map<string, number> {
    return new Map();
  }

  entryOptions(reserveId: string): Map<string, Destination> {
    const out = new Map<string, Destination>();
    const r = (this.scenario.reserve ?? []).find((x) => x.id === reserveId);
    if (!r || this.s.arrived[r.id] || this.s.over || (r.due ?? Infinity) > this.s.turn) return out;
    for (const p of this.usablePorts(r.side)) {
      out.set(this.spec.hexKey(p.hex[0], p.hex[1]), { col: p.hex[0], row: p.hex[1], cost: 0 });
    }
    return out;
  }

  entryDestinations(): Map<string, Destination> {
    return new Map();
  }

  /**
   * Rebuild from a log, re-verifying verdicts, dice and hashes (see
   * TurnGate.replay — same discipline, AK action set).
   */
  static replay(spec: GameSpec, scenario: ScenarioJson, log: AkLogEntry[]): AkGate {
    const init = log[0];
    if (!init || init.event !== "init") throw new Error("log has no init entry");
    const gate = new AkGate(spec, scenario, init.seed);
    // auto events may PRECEDE their causing action (capture during a move,
    // supply removal inside end_combat): replay every ACTION in order, then
    // demand the emitted stream matches the log entry-for-entry
    for (const expected of log) {
      if (!expected.action) continue;
      const verdict = gate.submit(expected.side!, expected.action);
      if (verdict.legal !== expected.verdict!.legal) {
        throw new Error(`entry ${expected.n}: verdict diverged (replay ${verdict.legal}, log ${expected.verdict!.legal})`);
      }
    }
    if (gate.log.length !== log.length) {
      throw new Error(`replay emitted ${gate.log.length} entries, the log holds ${log.length}`);
    }
    for (let k = 0; k < log.length; k++) {
      if (gate.log[k]!.state_hash !== log[k]!.state_hash) {
        throw new Error(`entry ${log[k]!.n}: state hash diverged`);
      }
    }
    return gate;
  }
}
