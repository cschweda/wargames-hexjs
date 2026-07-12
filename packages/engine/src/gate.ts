/**
 * TurnGate — the legality gate: per-side Movement then Combat segments,
 * spec-driven movement, data-driven CRT combat with bombardment,
 * player-decision pipelines (retreats, displacement, exchange losses,
 * advances), reinforcements, exits, victory scoring, night turns, tiers,
 * and the append-only hashed log.
 *
 * EVERY action by EITHER player (human or AI) enters through propose()/
 * submit(). propose() returns a verdict with cited reasons; submit()
 * applies legal actions and LOGS EVERY PROPOSAL — including rejected ones.
 * Deterministic auto-effects (forced retreats, arrivals becoming due,
 * Train auto-retreat) are consequences of submitted actions, so replay()
 * reproduces them exactly and re-verifies every verdict, die and hash.
 *
 * Decision pipeline: after an attack resolves, decisions are answered in
 * strict order — exchange losses (attacker) -> retreats one unit at a time
 * (owning side; displacement per [7.8]) -> advance after combat [7.75]
 * (attacker on De/Dr/Ex, defender on Ar). No other combat action is legal
 * while a decision is pending. Single-option decisions auto-resolve.
 *
 * Citations come from the game spec's own transcribed data. Remaining
 * documented simplifications: [8.16] voluntary Ar for bombarding artillery
 * not offered; solely-bombarded doubling requires EVERY firer's LOS to
 * cross the feature (rule text is ambiguous for multiple firers).
 */
import { GameSpec } from "./spec.ts";
import { legalDestinations } from "./movement.ts";
import { SeededRng } from "./rng.ts";
import { stateHash } from "./hash.ts";
import {
  blockedThroughHexes,
  crtLookup,
  defenseMultiplier,
  exchangeLosses,
  inContact,
  isNoStack,
  isRoadBound,
  oddsColumn,
  printedStrength,
  retreatOptions,
  roadOrTrailSide,
  validateExchangeChoice,
  type CombatConfig,
} from "./combat.ts";
import { losClear, losCrossesFeatureOrImpassable } from "./los.ts";
import type {
  BoardUnit,
  Destination,
  ExitConfig,
  Hex,
  ScenarioJson,
  ScenarioUnit,
  VpConfig,
} from "./types.ts";

export interface GateUnit extends BoardUnit {
  att: number;
  dfn: number;
  ma: number;
  cls: string | null;
  img?: string;
  str?: number;
}

export interface Verdict {
  legal: boolean;
  reasons: string[];
  cost?: number;
  combat?: CombatOutcome;
}

export interface CombatOutcome {
  odds: string;
  declared?: string;
  die: number;
  result: string;
  resultText: string;
  attTotal: number;
  defTotal: number;
  defMult: number;
  bombardment: boolean;
  eliminated: string[];
}

export type GateAction =
  | { type: "move"; unit: string; dest: [number, number] }
  | { type: "enter"; unit: string; via: [number, number]; dest?: [number, number] }
  | { type: "exit"; unit: string; via: [number, number] }
  | { type: "end_movement" }
  | { type: "attack"; attackers: string[]; defenders: string[]; bombarding?: string[]; declared?: string }
  | { type: "exchange_losses"; units: string[] }
  | { type: "retreat_to"; unit: string; dest: [number, number] }
  | { type: "advance"; unit: string; dest?: [number, number] }
  | { type: "decline_advance" }
  | { type: "end_combat" };

export interface LogEntry {
  n: number;
  event?: "init" | "auto" | "game_over";
  note?: string;
  scenario?: string;
  seed?: number;
  side?: string;
  action?: GateAction;
  verdict?: Verdict;
  score?: Score;
  state_hash: string;
}

export interface PendingRetreat {
  unit: string;
  side: string;
  open: string[];
  displace: string[];
  /** the unit this one displaced out of its hex (chain bookkeeping) */
  displacedBy?: string;
}

export interface PendingExchange {
  side: string;
  required: number;
  pool: string[];
}

export interface PendingAdvance {
  side: string;
  hexes: Array<[number, number]>;
  candidates: string[];
}

export interface Score {
  vp: Record<string, number>;
  breakdown: Record<string, Record<string, number>>;
  winner: string | null;
}

type Phase = "movement" | "combat";

interface GateState {
  seed: number;
  rngCalls: number;
  n: number;
  turn: number;
  turns: number;
  phase: Phase;
  mover: string;
  moved: Record<string, boolean>;
  attackedDefenders: string[];
  unitsAttacked: string[];
  advancedUnits: string[];
  artilleryTargets: Record<string, string>;
  pendingExchange: PendingExchange | null;
  pendingRetreats: PendingRetreat[];
  pendingAdvance: PendingAdvance | null;
  dead: string[];
  exited: string[];
  exitedCsp: Record<string, number>;
  cspEliminated: Record<string, number>;
  control: Record<string, string>;
  arrivals: Record<string, number>;
  reserveArrived: Record<string, boolean>;
  over: boolean;
  result: Score | null;
  units: Record<string, GateUnit>;
}

export class TurnGate {
  readonly spec: GameSpec;
  readonly scenario: ScenarioJson;
  readonly combatCfg: CombatConfig | null;
  readonly tier: 0 | 1 | 2;
  readonly log: LogEntry[] = [];
  s: GateState;
  private rng: SeededRng;

  constructor(spec: GameSpec, scenario: ScenarioJson, seed = 1) {
    this.spec = spec;
    this.scenario = scenario;
    this.combatCfg = (spec.json.combat as CombatConfig | undefined)?.crt
      ? (spec.json.combat as CombatConfig)
      : null;
    this.tier = spec.json.tier ?? (this.combatCfg ? 2 : 1);
    const units: Record<string, GateUnit> = {};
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
      attackedDefenders: [],
      unitsAttacked: [],
      advancedUnits: [],
      artilleryTargets: {},
      pendingExchange: null,
      pendingRetreats: [],
      pendingAdvance: null,
      dead: [],
      exited: [],
      exitedCsp: { [a]: 0, [b]: 0 },
      cspEliminated: { [a]: 0, [b]: 0 },
      control: this.initControl(),
      arrivals: {},
      reserveArrived: {},
      over: false,
      result: null,
      units,
    };
    this.rng = new SeededRng(seed);
    for (const u of Object.values(units)) this.updateControl(u);
    this.append({ event: "init", scenario: scenario.name, seed });
  }

  private makeUnit(u: ScenarioUnit): GateUnit {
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
      str: u.str,
    };
  }

  private initControl(): Record<string, string> {
    const out: Record<string, string> = {};
    const start = (this.scenario.vp as VpConfig | undefined)?.start_occupation ?? {};
    for (const [side, hexes] of Object.entries(start)) {
      const sideId = this.spec.sideOrder.find((s) => s.toLowerCase().startsWith(side.slice(0, 3))) ?? side;
      for (const h of hexes) out[h] = sideId;
    }
    return out;
  }

  private updateControl(u: BoardUnit): void {
    const key = this.spec.hexKey(u.col, u.row);
    if (key in this.s.control) this.s.control[key] = u.side;
  }

  // ------------------------------------------------------------ state & log
  board(): BoardUnit[] {
    return Object.values(this.s.units);
  }

  unit(id: string): GateUnit | undefined {
    return this.s.units[id];
  }

  isNight(): boolean {
    return (this.spec.movement.night?.turns ?? []).includes(this.s.turn);
  }

  /** the head of the decision pipeline, if any */
  pendingDecision():
    | { kind: "exchange"; exchange: PendingExchange }
    | { kind: "retreat"; retreat: PendingRetreat }
    | { kind: "advance"; advance: PendingAdvance }
    | null {
    if (this.s.pendingExchange) return { kind: "exchange", exchange: this.s.pendingExchange };
    if (this.s.pendingRetreats.length) return { kind: "retreat", retreat: this.s.pendingRetreats[0]! };
    if (this.s.pendingAdvance) return { kind: "advance", advance: this.s.pendingAdvance };
    return null;
  }

  stateHash(): string {
    const { n: _n, ...core } = this.s;
    return stateHash(core);
  }

  private append(entry: Omit<LogEntry, "n" | "state_hash">): void {
    const full: LogEntry = { ...entry, n: this.s.n, state_hash: this.stateHash() };
    this.s.n += 1;
    this.log.push(full);
  }

  roll(nDice: number, sides = 6): number[] {
    const out = this.rng.roll(nDice, sides);
    this.s.rngCalls = this.rng.calls;
    return out;
  }

  // ------------------------------------------------------------ movement queries
  /** Legal destinations for a unit this phase (empty if it may not move). */
  destinations(unitId: string): Map<string, Destination> {
    const u = this.s.units[unitId];
    if (!u || this.s.over || this.s.phase !== "movement" || this.s.moved[unitId]) {
      return new Map();
    }
    if (this.tier === 0) return this.freeDestinations(u);
    const board = this.board();
    const blocked = blockedThroughHexes(this.spec, board, u.id);
    const dests = legalDestinations(this.spec, u, u.ma, board, {
      blockedHexes: blocked,
      roadBound: isRoadBound(this.spec, u),
      noStack: isNoStack(this.spec, u),
    });
    if (this.isNight()) {
      // [10.2] units may not ENTER an enemy ZOC during a Night GT
      const ezoc = this.spec.zocHexes(board, this.spec.enemy(u.side));
      for (const key of [...dests.keys()]) if (ezoc.has(key)) dests.delete(key);
    }
    return dests;
  }

  /** Tier 0 free play: any on-map hex, no rules judgment at all. */
  private freeDestinations(u: GateUnit): Map<string, Destination> {
    const out = new Map<string, Destination>();
    if (this.spec.terrain) {
      for (const key of Object.keys(this.spec.terrain.hexes)) {
        const [c, r] = this.spec.grid.parseHexnum(key);
        if (!this.spec.onMap(c, r)) continue;
        if (c === u.col && r === u.row) continue;
        out.set(key, { col: c, row: r, cost: 0 });
      }
      return out;
    }
    const b = this.spec.movement.bounds;
    if (b) {
      for (let c = b.cols[0]; c <= b.cols[1]; c++) {
        for (let r = b.rows[0]; r <= b.rows[1]; r++) {
          if (c === u.col && r === u.row) continue;
          out.set(this.spec.hexKey(c, r), { col: c, row: r, cost: 0 });
        }
      }
    }
    return out;
  }

  /** Onward destinations for a reinforcement entering at `via` [15.0]:
   *  it appears on the entry hex and moves with its REMAINING allowance. */
  entryDestinations(reserveId: string, via: [number, number]): Map<string, Destination> {
    const out = new Map<string, Destination>();
    const opt = this.entryOptions(reserveId).get(this.spec.hexKey(via[0], via[1]));
    const r = (this.scenario.reserve ?? []).find((x) => x.id === reserveId);
    if (!opt || !r) return out;
    const ghost = this.makeUnit({ ...r, hex: via });
    const budget = ghost.ma - opt.cost;
    if (budget <= 0) return out;
    const board = this.board();
    // rigid ZOC: an entry hex inside enemy ZOC ends the arrival there
    const ezoc = this.spec.zocHexes(board, this.spec.enemy(ghost.side));
    if (ezoc.has(this.spec.hexKey(via[0], via[1]))) return out;
    const dests = legalDestinations(this.spec, ghost, budget, [...board, ghost], {
      blockedHexes: blockedThroughHexes(this.spec, board, ghost.id),
      roadBound: isRoadBound(this.spec, ghost),
      noStack: isNoStack(this.spec, ghost),
    });
    if (this.isNight()) {
      for (const key of [...dests.keys()]) if (ezoc.has(key)) dests.delete(key);
    }
    return dests;
  }

  /** Exit hexes this unit can leave the map through, with total MP cost [16.x]. */
  exitOptions(unitId: string): Map<string, number> {
    const out = new Map<string, number>();
    const exit = this.spec.json.exit as ExitConfig | undefined;
    const u = this.s.units[unitId];
    if (!exit || !u || this.s.over || this.s.phase !== "movement" || this.s.moved[unitId] || this.tier === 0) {
      return out;
    }
    const exitMp = exit.mp ?? 1;
    const dests = this.destinations(unitId);
    for (const [c, r] of exit.hexes) {
      const key = this.spec.hexKey(c, r);
      const atIt = u.col === c && u.row === r;
      const reach = atIt ? 0 : dests.get(key)?.cost;
      if (reach !== undefined && reach + exitMp <= u.ma + 1e-9) out.set(key, reach + exitMp);
    }
    return out;
  }

  /** Reserve units currently due, with their entry data. */
  dueReinforcements(side?: string): Array<ScenarioUnit & { due?: number; entry?: Array<[number, number]> }> {
    return (this.scenario.reserve ?? []).filter(
      (r) =>
        !this.s.reserveArrived[r.id] &&
        (r.due ?? Infinity) <= this.s.turn &&
        (!side || r.side === side),
    );
  }

  /** Where a due reinforcement may deploy this phase [15.0]. */
  entryOptions(reserveId: string): Map<string, Destination> {
    const out = new Map<string, Destination>();
    const r = (this.scenario.reserve ?? []).find((x) => x.id === reserveId);
    if (!r || this.s.reserveArrived[r.id] || this.s.over) return out;
    if (this.s.phase !== "movement" || r.side !== this.s.mover || (r.due ?? Infinity) > this.s.turn) return out;
    const occupied = new Set(this.board().map((u) => this.spec.hexKey(u.col, u.row)));
    for (const [c, r2] of r.entry ?? []) {
      const key = this.spec.hexKey(c, r2);
      if (occupied.has(key)) continue; // [15.5] physically occupied -> this hex unusable
      const nth = (this.s.arrivals[key] ?? 0) + 1;
      const [, , ma] = this.spec.stats(r.slot);
      const budget = ma - nth; // [15.0] nth unit pays n MP to enter
      if (budget < 0) continue;
      out.set(key, { col: c, row: r2, cost: nth });
    }
    return out;
  }

  // ------------------------------------------------------------ segment flow
  private advanceSegment(): void {
    const first = this.scenario.game.first_player;
    const second = this.spec.enemy(first);
    const resetCombat = () => {
      this.s.attackedDefenders = [];
      this.s.unitsAttacked = [];
      this.s.advancedUnits = [];
      this.s.artilleryTargets = {};
    };
    const endOfSide = () => {
      if (this.s.mover === first) {
        this.s.mover = second;
        this.s.phase = "movement";
      } else {
        this.s.turn += 1;
        this.s.mover = first;
        this.s.phase = "movement";
        this.s.moved = {};
        this.s.arrivals = {};
        if (this.s.turn > this.s.turns) {
          this.s.over = true;
          this.s.result = this.finalScore();
        }
      }
      resetCombat();
    };

    if (this.s.phase === "movement") {
      if (this.isNight() || !this.combatCfg || this.tier < 2) {
        endOfSide(); // [10.1] no combat on a Night GT; tier<2 games skip combat
      } else {
        this.s.phase = "combat";
        resetCombat();
        this.trainAutoRetreat(); // [18.11]
      }
    } else {
      endOfSide();
    }
  }

  /** [18.11] a Train adjacent to the enemy at the start of the owner's
   *  enemy's... — per the transcription: adjacent to CSA in the UNION
   *  combat phase it must retreat, and the enemy may not advance after.
   *  Deterministic (road/trail options only, lowest hex; none = destroyed),
   *  so replay reproduces it. */
  private trainAutoRetreat(): void {
    for (const u of Object.values(this.s.units)) {
      if (u.side !== this.s.mover || u.cls !== "train") continue;
      const enemy = Object.values(this.s.units).filter(
        (e) => e.side !== u.side && inContact(this.spec, [u.col, u.row], [e.col, e.row]),
      );
      if (!enemy.length) continue;
      const { open, displace } = retreatOptions(this.spec, u, this.board());
      const key = open[0] ?? displace[0];
      if (!key) {
        this.eliminate(u);
        this.append({ event: "auto", note: `${u.name} adjacent to the enemy with no retreat — destroyed [18.11/18.23]` });
      } else {
        const [c, r] = this.spec.grid.parseHexnum(key);
        u.col = c;
        u.row = r;
        this.updateControl(u);
        this.append({ event: "auto", note: `${u.name} must retreat to ${key} [18.11] (no advance after)` });
      }
    }
  }

  // ------------------------------------------------------------ verdicts
  private v(legal: boolean, ...reasons: string[]): Verdict {
    return { legal, reasons };
  }

  propose(side: string, action: GateAction): Verdict {
    if (this.s.over) return this.v(false, "the game is over");
    const decision = this.pendingDecision();
    const isDecisionAction =
      action.type === "exchange_losses" || action.type === "retreat_to" ||
      action.type === "advance" || action.type === "decline_advance";
    if (decision && !isDecisionAction) {
      return this.v(false, `a ${decision.kind} decision is pending — resolve it first [7.75]`);
    }
    if (isDecisionAction) return this.proposeDecision(side, action);
    if (this.tier > 0 && side !== this.s.mover) {
      return this.v(false, `it is ${this.s.mover}'s ${this.s.phase} phase, not ${side}'s`);
    }
    switch (action.type) {
      case "move":
        return this.proposeMove(side, action);
      case "enter":
        return this.proposeEnter(side, action);
      case "exit":
        return this.proposeExit(side, action);
      case "end_movement":
        return this.s.phase === "movement" ? this.v(true) : this.v(false, "not the movement phase");
      case "attack":
        return this.proposeAttack(side, action);
      case "end_combat":
        return this.proposeEndCombat();
      default:
        return this.v(false, "unknown action type");
    }
  }

  private proposeMove(side: string, action: { unit: string; dest: [number, number] }): Verdict {
    if (this.s.phase !== "movement") {
      return this.v(false, `units move only in the movement phase (it is the ${this.s.phase} phase)`);
    }
    const u = this.s.units[action.unit];
    if (!u) return this.v(false, `no such unit '${action.unit}'`);
    if (u.side !== side) return this.v(false, `${u.name} belongs to ${u.side}`);
    if (this.s.moved[u.id]) return this.v(false, `${u.name} has already moved this Movement Phase`);

    const destKey = this.spec.hexKey(action.dest[0], action.dest[1]);
    const hit = this.destinations(u.id).get(destKey);
    if (!hit) {
      if (this.tier > 0) {
        const ezoc = this.spec.zocHexes(this.board(), this.spec.enemy(u.side));
        if (this.spec.zoc.locked_at_start && ezoc.has(this.spec.hexKey(u.col, u.row))) {
          return this.v(
            false,
            `${u.name} starts in an enemy Zone of Control and may not move` +
              (this.spec.zoc.cite ? ` — ${this.spec.zoc.cite}` : ""),
          );
        }
        if (this.isNight() && ezoc.has(destKey)) {
          const night = this.spec.movement.night;
          return this.v(false, `units may not enter an enemy ZOC during a Night GT${night?.cite ? ` — ${night.cite}` : ""}`);
        }
        if (isRoadBound(this.spec, u)) {
          return this.v(false, `${u.name} moves along Roads and Trails ONLY — hex ${destKey} is not reachable that way [18.23]`);
        }
      }
      return this.v(false, `hex ${destKey} is not a legal destination for ${u.name} (MA ${u.ma})`);
    }
    const verdict = this.v(true);
    verdict.cost = hit.cost;
    return verdict;
  }

  private proposeEnter(side: string, action: { unit: string; via: [number, number] }): Verdict {
    if (this.s.phase !== "movement") return this.v(false, "reinforcements enter during the Movement Phase [15.0]");
    const r = (this.scenario.reserve ?? []).find((x) => x.id === action.unit);
    if (!r) return this.v(false, `no such reserve unit '${action.unit}'`);
    if (r.side !== side) return this.v(false, `${r.slot} belongs to ${r.side}`);
    if (this.s.reserveArrived[r.id]) return this.v(false, `${r.slot} has already arrived`);
    if ((r.due ?? Infinity) > this.s.turn) {
      return this.v(false, `${r.slot} is due on GT ${r.due}, it is GT ${this.s.turn} [15.x]`);
    }
    const key = this.spec.hexKey(action.via[0], action.via[1]);
    const opt = this.entryOptions(r.id).get(key);
    if (!opt) {
      return this.v(false, `${key} is not an open entry hex for ${r.slot} — column formation costs the nth unit n MP, occupied entry hexes delay [15.0/15.5]`);
    }
    const dest = (action as { dest?: [number, number] }).dest;
    if (dest && !(dest[0] === action.via[0] && dest[1] === action.via[1])) {
      const dk = this.spec.hexKey(dest[0], dest[1]);
      const onward = this.entryDestinations(r.id, action.via).get(dk);
      if (!onward) {
        return this.v(false, `${dk} is not reachable with the remaining allowance after entering (${opt.cost} MP spent in column) [15.0]`);
      }
      const verdict = this.v(true);
      verdict.cost = opt.cost + onward.cost;
      return verdict;
    }
    const verdict = this.v(true);
    verdict.cost = opt.cost;
    return verdict;
  }

  private proposeExit(side: string, action: { unit: string; via: [number, number] }): Verdict {
    if (this.s.phase !== "movement") return this.v(false, "exiting happens during the Movement Phase [16.x]");
    const u = this.s.units[action.unit];
    if (!u) return this.v(false, `no such unit '${action.unit}'`);
    if (u.side !== side) return this.v(false, `${u.name} belongs to ${u.side}`);
    if (this.s.moved[u.id]) return this.v(false, `${u.name} has already moved this Movement Phase`);
    const key = this.spec.hexKey(action.via[0], action.via[1]);
    const cost = this.exitOptions(u.id).get(key);
    if (cost === undefined) {
      return this.v(false, `${u.name} cannot exit via ${key} — exit runs through the exit hexes and costs 1 MP [16.1/16.2]`);
    }
    const verdict = this.v(true);
    verdict.cost = cost;
    return verdict;
  }

  private proposeAttack(
    side: string,
    action: { attackers: string[]; defenders: string[]; bombarding?: string[]; declared?: string },
  ): Verdict {
    if (this.s.phase !== "combat") return this.v(false, "attacks happen in the combat phase");
    if (!this.combatCfg) return this.v(false, "this game has no combat rules encoded");
    const bombarding = action.bombarding ?? [];
    if (!action.attackers?.length && !bombarding.length) {
      return this.v(false, "an attack needs at least one attacker or bombarding unit");
    }
    if (!action.defenders?.length) return this.v(false, "an attack needs a defender");

    const attackers: GateUnit[] = [];
    for (const id of action.attackers) {
      const u = this.s.units[id];
      if (!u) return this.v(false, `no such unit '${id}'`);
      if (u.side !== side) return this.v(false, `${u.name} belongs to ${u.side}`);
      if (this.s.unitsAttacked.includes(id)) {
        return this.v(false, `${u.name} has already attacked — each unit attacks once per phase [7.14]`);
      }
      if (this.s.advancedUnits.includes(id)) {
        return this.v(false, `${u.name} advanced after combat and may neither attack nor be attacked this phase [7.75]`);
      }
      if (u.cls === "train") return this.v(false, `${u.name} may never attack [18.11]`);
      attackers.push(u);
    }

    const defenders: GateUnit[] = [];
    for (const id of action.defenders) {
      const u = this.s.units[id];
      if (!u) return this.v(false, `no such unit '${id}'`);
      if (u.side === side) return this.v(false, `${u.name} is a friendly unit`);
      if (this.s.attackedDefenders.includes(id)) {
        return this.v(false, `${u.name} has already been attacked — each defender is attacked once per phase [7.14]`);
      }
      defenders.push(u);
    }
    for (const d of defenders) {
      const stackmates = Object.values(this.s.units).filter(
        (u) => u.side === d.side && u.col === d.col && u.row === d.row && !defenders.includes(u),
      );
      if (stackmates.length) {
        return this.v(false, `${stackmates[0]!.name} defends the same hex as ${d.name} — a stack is attacked as a single total strength [7.21]`);
      }
    }
    for (const a of attackers) {
      for (const d of defenders) {
        if (!inContact(this.spec, [a.col, a.row], [d.col, d.row])) {
          return this.v(
            false,
            `${a.name} is not in contact with ${d.name} — attackers must be adjacent to every defending unit [7.24], and a non-bridge/ford creek hexside is not contact [6.6]`,
          );
        }
      }
    }

    // ---- bombardment [8.x]
    const art = this.combatCfg.artillery as { range?: [number, number]; los_blocking_terrain?: string[] } | undefined;
    if (bombarding.length && !art) return this.v(false, "this game has no bombardment rules encoded");
    const defenderHexes = [...new Set(defenders.map((d) => this.spec.hexKey(d.col, d.row)))];
    if (bombarding.length && !attackers.length && defenderHexes.length > 1) {
      return this.v(false, "bombardment strikes a single hex [8.13]");
    }
    const ezoc = this.spec.zocHexes(this.board(), this.spec.enemy(side));
    for (const id of bombarding) {
      const u = this.s.units[id];
      if (!u) return this.v(false, `no such unit '${id}'`);
      if (u.side !== side) return this.v(false, `${u.name} belongs to ${u.side}`);
      if (u.cls !== "artillery") return this.v(false, `${u.name} is not artillery and cannot bombard [8.0]`);
      if (this.s.unitsAttacked.includes(id)) {
        return this.v(false, `${u.name} has already attacked — each unit attacks once per phase [7.14]`);
      }
      if (ezoc.has(this.spec.hexKey(u.col, u.row))) {
        return this.v(false, `${u.name} is in an enemy ZOC and must join a normal attack — it may not bombard [8.41]`);
      }
      const [lo, hi] = art!.range ?? [2, 3];
      const inRange = defenderHexes.some((k) => {
        const h = this.spec.grid.parseHexnum(k);
        const d = this.spec.grid.distance([u.col, u.row], h, 12);
        return d !== null && d >= lo && d <= hi;
      });
      if (!inRange) {
        return this.v(false, `${u.name} is out of bombardment range ${lo}-${hi} of every defending hex — range counts the target hex [8.12/8.22]`);
      }
      const losOk = defenderHexes.some((k) =>
        losClear(this.spec, [u.col, u.row], this.spec.grid.parseHexnum(k), art!.los_blocking_terrain ?? []),
      );
      if (!losOk) {
        return this.v(false, `${u.name} has no line of sight — LOS is blocked by intervening ${(art!.los_blocking_terrain ?? []).join("/")} [8.3]`);
      }
      // [8.14] stacked artillery must share the target
      const myHex = this.spec.hexKey(u.col, u.row);
      const already = this.s.artilleryTargets[myHex];
      if (already && !defenderHexes.includes(already)) {
        return this.v(false, `artillery stacked in ${myHex} already bombarded ${already} — stacked artillery must share the target [8.14]`);
      }
    }

    // ---- voluntary lower odds [7.9]
    if (action.declared) {
      const idx = this.combatCfg.crt.columns.indexOf(action.declared);
      if (idx === -1) return this.v(false, `'${action.declared}' is not a CRT column`);
      const attTotal =
        attackers.reduce((n, u) => n + u.att, 0) +
        bombarding.reduce((n, id) => n + this.s.units[id]!.att, 0);
      const { mult } = this.defenseInfo(defenders, attackers, bombarding);
      const defTotal = defenders.reduce((n, u) => n + u.dfn, 0) * mult;
      const real = oddsColumn(attTotal, defTotal, this.combatCfg);
      if (idx > real.index) {
        return this.v(false, `declared odds must be LOWER than the true ${real.key} — [7.9] the attacker may voluntarily announce lower odds`);
      }
    }
    return this.v(true);
  }

  private proposeDecision(side: string, action: GateAction): Verdict {
    const decision = this.pendingDecision();
    if (!decision) return this.v(false, "no decision is pending");
    if (action.type === "exchange_losses") {
      if (decision.kind !== "exchange") return this.v(false, `the pending decision is a ${decision.kind}`);
      if (side !== decision.exchange.side) return this.v(false, `the exchange losses are ${decision.exchange.side}'s to choose`);
      const pool = decision.exchange.pool.map((id) => this.s.units[id]!).filter(Boolean);
      const chosen = action.units.map((id) => this.s.units[id]).filter(Boolean) as GateUnit[];
      if (chosen.length !== action.units.length) return this.v(false, "unknown unit in the exchange choice");
      const check = validateExchangeChoice(chosen, pool, decision.exchange.required);
      return check.ok ? this.v(true) : this.v(false, `${check.reason} [7.6]`);
    }
    if (action.type === "retreat_to") {
      if (decision.kind !== "retreat") return this.v(false, `the pending decision is a ${decision.kind}`);
      const p = decision.retreat;
      if (action.unit !== p.unit) return this.v(false, `the pending retreat is ${this.s.units[p.unit]?.name ?? p.unit}'s`);
      if (side !== p.side) return this.v(false, `the retreat is ${p.side}'s choice [7.71]`);
      const key = this.spec.hexKey(action.dest[0], action.dest[1]);
      if (!p.open.includes(key) && !p.displace.includes(key)) {
        return this.v(false, `${key} is not a legal retreat hex — one hex, out of all enemy ZOCs, never into prohibited hexes [7.71/7.72]`);
      }
      return this.v(true);
    }
    // advance / decline
    if (decision.kind !== "advance") return this.v(false, `the pending decision is a ${decision.kind}`);
    const p = decision.advance;
    if (side !== p.side) return this.v(false, `the advance is ${p.side}'s option [7.75]`);
    if (action.type === "decline_advance") return this.v(true);
    if (action.type === "advance") {
      const u = this.s.units[action.unit];
      if (!u) return this.v(false, `no such unit '${action.unit}'`);
      if (!p.candidates.includes(action.unit)) {
        return this.v(false, `${u.name} did not participate — only ONE victorious participating unit may advance [7.75]`);
      }
      if (p.hexes.length > 1 && !action.dest) {
        return this.v(false, `two hexes were vacated — name the destination [7.76]`);
      }
      const dest = action.dest ?? p.hexes[0]!;
      if (!p.hexes.some(([c, r]) => c === dest[0] && r === dest[1])) {
        return this.v(false, `${this.spec.hexKey(dest[0], dest[1])} was not vacated by this combat [7.75]`);
      }
      return this.v(true);
    }
    return this.v(false, "unknown decision action");
  }

  private proposeEndCombat(): Verdict {
    if (this.s.phase !== "combat") return this.v(false, "not the combat phase");
    const unresolved = this.mandatoryTargets();
    if (unresolved.length) {
      const cite =
        "[7.11] every enemy unit with friendly units in its Zone of Control must be attacked; [7.12] every phasing unit in an enemy ZOC must attack";
      const names = unresolved.slice(0, 3).map((u) => `${u.name} (${this.spec.hexKey(u.col, u.row)})`);
      return this.v(false, `mandatory combat unresolved: ${names.join(", ")}${unresolved.length > 3 ? "…" : ""} — ${cite}`);
    }
    return this.v(true);
  }

  mandatoryTargets(): GateUnit[] {
    if (!this.combatCfg || this.tier < 2) return [];
    const side = this.s.mover;
    const out: GateUnit[] = [];
    for (const e of Object.values(this.s.units)) {
      if (e.side === side || e.cls === "train") continue; // [18.25]
      if (this.s.attackedDefenders.includes(e.id)) continue;
      const zoc = this.spec.zocOf(e);
      const engaged = Object.values(this.s.units).filter(
        (f) =>
          f.side === side &&
          zoc.has(this.spec.hexKey(f.col, f.row)) &&
          !this.s.unitsAttacked.includes(f.id) &&
          !this.s.advancedUnits.includes(f.id) &&
          f.cls !== "train",
      );
      if (engaged.length) out.push(e);
    }
    return out;
  }

  // ------------------------------------------------------------ submit & apply
  submit(side: string, action: GateAction): Verdict {
    const wasOver = this.s.over;
    const verdict = this.propose(side, action);
    if (verdict.legal) this.apply(side, action, verdict);
    this.append({ side, action, verdict });
    if (verdict.legal) this.autoResolveDecisions();
    if (!wasOver && this.s.over) {
      this.append({ event: "game_over", score: this.s.result! });
    }
    return verdict;
  }

  /** Single-option (or no-option) decisions resolve themselves, logged as auto events. */
  private autoResolveDecisions(): void {
    for (let guard = 0; guard < 64; guard++) {
      this.maybePromoteDeferredAdvance();
      const d = this.pendingDecision();
      if (!d) return;
      if (d.kind === "retreat") {
        const p = d.retreat;
        const all = [...p.open, ...p.displace];
        const u = this.s.units[p.unit];
        if (!u) {
          this.s.pendingRetreats.shift();
          continue;
        }
        if (all.length === 0) {
          this.s.pendingRetreats.shift();
          this.eliminate(u);
          this.append({ event: "auto", note: `${u.name} has no retreat — eliminated [7.72]` });
          continue;
        }
        if (all.length === 1) {
          this.applyRetreat(p, this.spec.grid.parseHexnum(all[0]!));
          this.append({ event: "auto", note: `${u.name} retreats to ${all[0]} (only option) [7.71]` });
          continue;
        }
        return;
      }
      if (d.kind === "exchange") {
        const p = d.exchange;
        const pool = p.pool.map((id) => this.s.units[id]!).filter(Boolean);
        const poolTotal = pool.reduce((n, u) => n + printedStrength(u), 0);
        if (pool.length === 0) {
          this.s.pendingExchange = null;
          continue;
        }
        if (poolTotal <= p.required || pool.length === 1) {
          const losses = poolTotal <= p.required ? pool : exchangeLosses(pool, p.required);
          for (const u of losses) this.eliminate(u);
          this.s.pendingExchange = null;
          this.append({ event: "auto", note: `exchange losses: ${losses.map((u) => u.name).join(", ")} (forced) [7.6]` });
          continue;
        }
        return;
      }
      // advance offers always wait for the owner (declining is meaningful)
      return;
    }
  }

  private apply(side: string, action: GateAction, verdict: Verdict): void {
    switch (action.type) {
      case "move": {
        const u = this.s.units[action.unit]!;
        u.col = action.dest[0];
        u.row = action.dest[1];
        this.s.moved[u.id] = true;
        this.updateControl(u);
        break;
      }
      case "enter": {
        const r = (this.scenario.reserve ?? []).find((x) => x.id === action.unit)!;
        const key = this.spec.hexKey(action.via[0], action.via[1]);
        this.s.arrivals[key] = (this.s.arrivals[key] ?? 0) + 1;
        this.s.reserveArrived[r.id] = true;
        const u = this.makeUnit({ ...r, hex: action.dest ?? action.via });
        this.s.units[u.id] = u;
        this.s.moved[u.id] = true;
        this.updateControl(u);
        break;
      }
      case "exit": {
        const u = this.s.units[action.unit]!;
        delete this.s.units[u.id];
        this.s.exited.push(u.id);
        this.s.exitedCsp[u.side] = (this.s.exitedCsp[u.side] ?? 0) + printedStrength(u);
        break;
      }
      case "end_movement":
      case "end_combat":
        this.advanceSegment();
        break;
      case "attack":
        verdict.combat = this.resolveAttack(side, action);
        break;
      case "exchange_losses": {
        for (const id of action.units) this.eliminate(this.s.units[id]!);
        this.s.pendingExchange = null;
        break;
      }
      case "retreat_to": {
        const p = this.s.pendingRetreats[0]!;
        this.applyRetreat(p, action.dest);
        break;
      }
      case "advance": {
        const p = this.s.pendingAdvance!;
        const u = this.s.units[action.unit]!;
        const dest = action.dest ?? p.hexes[0]!;
        u.col = dest[0];
        u.row = dest[1];
        this.s.advancedUnits.push(u.id);
        this.s.pendingAdvance = null;
        this.updateControl(u);
        break;
      }
      case "decline_advance":
        this.s.pendingAdvance = null;
        break;
    }
  }

  private applyRetreat(p: PendingRetreat, dest: [number, number]): void {
    this.s.pendingRetreats.shift();
    const u = this.s.units[p.unit];
    if (!u) return;
    const key = this.spec.hexKey(dest[0], dest[1]);
    const displacing = p.displace.includes(key);
    u.col = dest[0];
    u.row = dest[1];
    this.updateControl(u);
    if (!displacing) return;
    // [7.8] displace ONE occupant (1-for-1 per stack): it retreats likewise
    const occupants = Object.values(this.s.units).filter(
      (o) => o.id !== u.id && o.side === u.side && o.col === dest[0] && o.row === dest[1],
    );
    const displaced = occupants.sort((a, b) => a.id.localeCompare(b.id))[0];
    if (!displaced) return;
    const opts = retreatOptions(this.spec, displaced, this.board());
    if (opts.open.length === 0 && opts.displace.length === 0) {
      // displaced-to-elimination eliminates the RETREATING unit instead [7.8]
      this.eliminate(u);
      this.append({ event: "auto", note: `${u.name} displaced ${displaced.name} to elimination — the retreating unit is eliminated instead [7.8]` });
      return;
    }
    this.s.pendingRetreats.unshift({
      unit: displaced.id,
      side: displaced.side,
      open: opts.open,
      displace: opts.displace,
      displacedBy: u.id,
    });
  }

  private eliminate(u: GateUnit): void {
    delete this.s.units[u.id];
    this.s.dead.push(u.id);
    const winner = this.spec.enemy(u.side);
    this.s.cspEliminated[winner] = (this.s.cspEliminated[winner] ?? 0) + printedStrength(u);
  }

  private defenseInfo(defenders: GateUnit[], attackers: GateUnit[], bombarding: string[]) {
    const cfg = this.combatCfg!;
    if (attackers.length === 0 && bombarding.length > 0) {
      // solely bombarded: doubled when the LOS crosses ford/bridge/creek or an impassable hex
      const feats = ["ford", "bridge", "creek"];
      const target = defenders[0]!;
      const allCross = bombarding.every((id) => {
        const b = this.s.units[id]!;
        return losCrossesFeatureOrImpassable(this.spec, [b.col, b.row], [target.col, target.row], feats);
      });
      return allCross
        ? { mult: 2, reason: "defender doubled: bombardment LOS crosses ford/bridge/creek or impassable [9.0 TEC]" }
        : { mult: 1, reason: null };
    }
    return defenseMultiplier(this.spec, cfg, defenders, attackers);
  }

  private resolveAttack(
    side: string,
    action: { attackers: string[]; defenders: string[]; bombarding?: string[]; declared?: string },
  ): CombatOutcome {
    const cfg = this.combatCfg!;
    const attackers = action.attackers.map((id) => this.s.units[id]!);
    const bombardingIds = action.bombarding ?? [];
    const bombarders = bombardingIds.map((id) => this.s.units[id]!);
    const defenders = action.defenders.map((id) => this.s.units[id]!);
    const pureBombardment = attackers.length === 0;

    const attTotal = attackers.reduce((n, u) => n + u.att, 0) + bombarders.reduce((n, u) => n + u.att, 0);
    const { mult, reason } = this.defenseInfo(defenders, attackers, bombardingIds);
    const defTotal = defenders.reduce((n, u) => n + u.dfn, 0) * mult;
    const real = oddsColumn(attTotal, defTotal, cfg);
    const used = action.declared
      ? { key: action.declared, index: cfg.crt.columns.indexOf(action.declared) }
      : real;
    const [die] = this.roll(1);
    const result = crtLookup(cfg, used.index, die!);

    const defenderHexes = [...new Set(defenders.map((d) => this.spec.hexKey(d.col, d.row)))];
    const attackerHexes = [...new Set(attackers.map((a) => this.spec.hexKey(a.col, a.row)))];
    const eliminated: string[] = [];

    if (result === "De") {
      for (const d of defenders) {
        this.eliminate(d);
        eliminated.push(d.id);
      }
    } else if (result === "Ae") {
      // bombarding artillery suffers no combat results [8.15]
      for (const a of attackers) {
        this.eliminate(a);
        eliminated.push(a.id);
      }
    } else if (result === "Ex") {
      const defPrinted = defenders.reduce((n, u) => n + printedStrength(u), 0);
      for (const d of defenders) {
        this.eliminate(d);
        eliminated.push(d.id);
      }
      // attacker losses chosen by the attacker; bombarding artillery is
      // immune and cannot be chosen [8.15]
      const pool = action.attackers.filter((id) => this.s.units[id]);
      if (pool.length) {
        this.s.pendingExchange = { side, required: defPrinted, pool };
      }
    } else if (result === "Dr") {
      for (const d of [...defenders].sort((a, b) => a.id.localeCompare(b.id))) {
        const opts = retreatOptions(this.spec, d, this.board());
        this.s.pendingRetreats.push({ unit: d.id, side: d.side, open: opts.open, displace: opts.displace });
      }
    } else if (result === "Ar") {
      for (const a of [...attackers].sort((x, y) => x.id.localeCompare(y.id))) {
        const opts = retreatOptions(this.spec, a, this.board());
        this.s.pendingRetreats.push({ unit: a.id, side: a.side, open: opts.open, displace: opts.displace });
      }
    }

    this.s.unitsAttacked.push(...action.attackers, ...bombardingIds);
    this.s.attackedDefenders.push(...action.defenders);
    for (const id of bombardingIds) {
      const b = this.s.units[id]!;
      this.s.artilleryTargets[this.spec.hexKey(b.col, b.row)] = defenderHexes[0]!;
    }

    // advance after combat [7.75]: attacker on a vacated defender hex,
    // defender on a vacated attacker hex (Ar). Queued AFTER retreats — the
    // pending pipeline orders exchange -> retreats -> advance.
    const queueAdvance = (hexKeys: string[], advSide: string, candidateIds: string[]) => {
      const vacated = hexKeys.filter(
        (k) => !Object.values(this.s.units).some((u) => this.spec.hexKey(u.col, u.row) === k),
      );
      const candidates = candidateIds.filter((id) => this.s.units[id] && this.s.units[id]!.cls !== "train");
      if (vacated.length && candidates.length) {
        this.s.pendingAdvance = {
          side: advSide,
          hexes: vacated.sort().map((k) => this.spec.grid.parseHexnum(k)) as Array<[number, number]>,
          candidates,
        };
      }
    };
    if (result === "De") {
      queueAdvance(defenderHexes, side, action.attackers);
    } else if (result === "Ex") {
      // exchange losses resolve first; surviving attackers may then advance
      this.deferredAdvance = { hexes: defenderHexes, side, candidates: action.attackers };
    } else if (result === "Dr") {
      // defender hexes may still be occupied until retreats resolve; queue
      // using the POST-retreat check deferred via pendingAdvanceAfterRetreats
      this.deferredAdvance = { hexes: defenderHexes, side, candidates: action.attackers };
    } else if (result === "Ar" && !pureBombardment) {
      this.deferredAdvance = { hexes: attackerHexes, side: this.spec.enemy(side), candidates: action.defenders };
    }

    return {
      odds: real.key,
      declared: action.declared,
      die: die!,
      result,
      resultText: (cfg.crt.results[result] ?? result) + (reason ? ` · ${reason}` : ""),
      attTotal,
      defTotal,
      defMult: mult,
      bombardment: bombardingIds.length > 0,
      eliminated,
    };
  }

  /** advance offers that must wait until the retreat queue empties */
  private deferredAdvance: { hexes: string[]; side: string; candidates: string[] } | null = null;

  private maybePromoteDeferredAdvance(): void {
    if (!this.deferredAdvance || this.s.pendingRetreats.length || this.s.pendingExchange) return;
    const d = this.deferredAdvance;
    this.deferredAdvance = null;
    const vacated = d.hexes.filter(
      (k) => !Object.values(this.s.units).some((u) => this.spec.hexKey(u.col, u.row) === k),
    );
    const candidates = d.candidates.filter((id) => this.s.units[id] && this.s.units[id]!.cls !== "train");
    if (vacated.length && candidates.length) {
      this.s.pendingAdvance = {
        side: d.side,
        hexes: vacated.sort().map((k) => this.spec.grid.parseHexnum(k)) as Array<[number, number]>,
        candidates,
      };
    }
  }

  // ------------------------------------------------------------ victory
  /** Full VP schedule [17.x]. Callable early for a live scoreboard. */
  finalScore(): Score {
    const vpCfg = (this.scenario.vp ?? {}) as VpConfig;
    const [a, b] = this.spec.sideOrder; // Union, Confederate
    const breakdown: Record<string, Record<string, number>> = { [a]: {}, [b]: {} };
    const add = (side: string, what: string, n: number) => {
      if (n) breakdown[side]![what] = (breakdown[side]![what] ?? 0) + n;
    };

    const perElim = vpCfg.per_enemy_csp_eliminated ?? 1;
    add(a, "enemy CSP eliminated", (this.s.cspEliminated[a] ?? 0) * perElim);
    add(b, "enemy CSP eliminated", (this.s.cspEliminated[b] ?? 0) * perElim);

    // exit VP; Confederate exit VP gated by the road trace [17.31]
    const exitPer = vpCfg.exit_per_csp ?? {};
    add(a, "CSP exited", (this.s.exitedCsp[a] ?? 0) * (exitPer[a] ?? 0));
    const csaTrace = this.confederateLocIntact();
    add(b, "CSP exited", csaTrace ? (this.s.exitedCsp[b] ?? 0) * (exitPer[b] ?? 0) : 0);
    if (!csaTrace && (this.s.exitedCsp[b] ?? 0) > 0) add(b, "exit VP lost: LOC trace failed [17.31]", 0);

    // Train failure [17.x]
    if (vpCfg.confederate_train_fail) {
      const trainUnit = [...this.scenario.units, ...(this.scenario.reserve ?? [])].find(
        (u) => this.spec.unitClass(u.slot) === "train" || u.cls === "train",
      );
      const exitedTrain = trainUnit && this.s.exited.includes(trainUnit.id);
      if (trainUnit && !exitedTrain) add(b, "Union Train failed to exit", vpCfg.confederate_train_fail);
    }

    // occupation at game end [17.2], per tracked control
    const occ = vpCfg.occupation ?? {};
    const sideFor = (k: string) => (k === "union" ? a : k === "confederate" ? b : null);
    for (const [group, hexes] of Object.entries(occ)) {
      for (const [hex, value] of Object.entries(hexes)) {
        const controller = this.s.control[hex];
        if (!controller) continue;
        const beneficiary = sideFor(group);
        if (beneficiary) {
          if (controller === beneficiary) add(beneficiary, `controls ${hex}`, value);
        } else if (group === "either") {
          add(controller, `controls ${hex}`, value);
        }
      }
    }

    // Union LOC [17.32] — an exit-based exclusive: only when the game HAS exits
    const stranded = this.spec.json.exit && vpCfg.loc_union_path ? this.unionLocStranded() : [];
    if (stranded.length) {
      add(b, "Union units cut off at game end [17.32]", stranded.reduce((n, u) => n + printedStrength(u), 0) * perElim);
    }

    const vp = {
      [a]: Object.values(breakdown[a]!).reduce((x, y) => x + y, 0),
      [b]: Object.values(breakdown[b]!).reduce((x, y) => x + y, 0),
    };
    let winner = vp[a]! > vp[b]! ? a : vp[b]! > vp[a]! ? b : null;

    // formula-based victories (Shiloh 1975: occupation + VP ratios)
    const rule = vpCfg.winner_rule as
      | { kind: string; landing?: string; csa_ratio?: number; union_frac?: number }
      | undefined;
    if (rule?.kind === "shiloh_1975" && rule.landing) {
      const holder = (() => {
        const [c, r] = this.spec.grid.parseHexnum(rule.landing);
        const occ = Object.values(this.s.units).find((u) => u.col === c && u.row === r);
        return occ?.side ?? this.s.control[rule.landing] ?? null;
      })();
      const U = vp[a]!;
      const C = vp[b]!;
      if ((C > 0 && C >= (rule.csa_ratio ?? 2) * U) || (holder === b && C >= U)) winner = b;
      else if (holder === a && U > (rule.union_frac ?? 0.5) * C) winner = a;
      else winner = null; // a draw
    }
    return { vp, breakdown, winner };
  }

  /** Hexes connected to the exit hexes along ROAD hexsides. */
  private exitRoadNet(): Set<string> {
    const exit = this.spec.json.exit as ExitConfig | undefined;
    const out = new Set<string>();
    if (!exit || !this.spec.terrain) return out;
    const queue: Hex[] = [...exit.hexes];
    for (const [c, r] of exit.hexes) out.add(this.spec.hexKey(c, r));
    while (queue.length) {
      const cur = queue.pop()!;
      for (const nb of this.spec.grid.neighbors(cur[0], cur[1])) {
        if (!this.spec.onMap(nb[0], nb[1])) continue;
        const f = this.spec.sideFeatures(cur, nb);
        if (!f.road) continue;
        const key = this.spec.hexKey(nb[0], nb[1]);
        if (out.has(key)) continue;
        out.add(key);
        queue.push(nb);
      }
    }
    return out;
  }

  /** [17.31] CSA end-of-game road trace from an exit hex off the eastern
   *  edge, free of Union UNITS (ZOCs are fine). */
  private confederateLocIntact(): boolean {
    if (!this.spec.terrain) return true;
    const [union] = this.spec.sideOrder;
    const unionHexes = new Set(
      Object.values(this.s.units).filter((u) => u.side === union).map((u) => this.spec.hexKey(u.col, u.row)),
    );
    const maxCol = Math.max(...Object.keys(this.spec.terrain.hexes).map((k) => this.spec.grid.parseHexnum(k)[0]));
    const exit = this.spec.json.exit as ExitConfig | undefined;
    if (!exit) return true;
    const seen = new Set<string>();
    const queue: Hex[] = exit.hexes.filter(([c, r]) => !unionHexes.has(this.spec.hexKey(c, r)));
    for (const h of queue) seen.add(this.spec.hexKey(h[0], h[1]));
    while (queue.length) {
      const cur = queue.pop()!;
      if (cur[0] >= maxCol) return true;
      for (const nb of this.spec.grid.neighbors(cur[0], cur[1])) {
        if (!this.spec.onMap(nb[0], nb[1])) continue;
        if (!this.spec.sideFeatures(cur, nb).road) continue;
        const key = this.spec.hexKey(nb[0], nb[1]);
        if (seen.has(key) || unionHexes.has(key)) continue;
        seen.add(key);
        queue.push(nb);
      }
    }
    return false;
  }

  /** [17.32] Union units with no <=10-hex path (through non-enemy hexes,
   *  legal hexsides; EZOC is fine) to the exit road net. */
  unionLocStranded(): GateUnit[] {
    if (!this.spec.terrain) return [];
    const [union, csa] = this.spec.sideOrder;
    const roadNet = this.exitRoadNet();
    const csaHexes = new Set(
      Object.values(this.s.units).filter((u) => u.side === csa).map((u) => this.spec.hexKey(u.col, u.row)),
    );
    const maxPath = (this.scenario.vp as VpConfig | undefined)?.loc_union_path ?? 10;
    const out: GateUnit[] = [];
    for (const u of Object.values(this.s.units)) {
      if (u.side !== union) continue;
      let found = false;
      let frontier: Hex[] = [[u.col, u.row]];
      const seen = new Set([this.spec.hexKey(u.col, u.row)]);
      if (roadNet.has(this.spec.hexKey(u.col, u.row))) found = true;
      for (let d = 1; d <= maxPath && !found; d++) {
        const next: Hex[] = [];
        for (const cur of frontier) {
          for (const nb of this.spec.grid.neighbors(cur[0], cur[1])) {
            const key = this.spec.hexKey(nb[0], nb[1]);
            if (seen.has(key) || !this.spec.onMap(nb[0], nb[1])) continue;
            if (this.spec.hexsideProhibited(cur, nb)) continue;
            if (csaHexes.has(key)) continue; // may cross EZOC, not enemy units
            seen.add(key);
            if (roadNet.has(key)) {
              found = true;
              break;
            }
            next.push(nb);
          }
          if (found) break;
        }
        frontier = next;
      }
      if (!found) out.push(u);
    }
    return out;
  }

  // ------------------------------------------------------------ replay
  /**
   * Rebuild a game from a log through a fresh gate, re-checking every
   * verdict, die and state hash — auto events must re-emerge identically.
   * Throws on the first divergence.
   */
  static replay(spec: GameSpec, scenario: ScenarioJson, log: LogEntry[]): TurnGate {
    const init = log[0];
    if (!init || init.event !== "init") throw new Error("log has no init entry");
    const gate = new TurnGate(spec, scenario, init.seed);
    let i = gate.log.length; // entries already emitted (init)
    for (const [j, expected] of log.entries()) {
      if (j < i) {
        if (gate.log[j]!.state_hash !== expected.state_hash) {
          throw new Error(`entry ${expected.n}: state hash diverged`);
        }
        continue;
      }
      if (expected.event) {
        // auto/game_over events are emitted by the gate itself; if we are
        // here, the gate did NOT emit it when the log says it should have
        throw new Error(`entry ${expected.n}: expected auto event '${expected.note ?? expected.event}' was not reproduced`);
      }
      if (!expected.side || !expected.action || !expected.verdict) {
        throw new Error(`log entry ${expected.n} is not an action entry`);
      }
      const before = gate.log.length;
      const verdict = gate.submit(expected.side, expected.action);
      if (verdict.legal !== expected.verdict.legal) {
        throw new Error(`entry ${expected.n}: verdict diverged`);
      }
      if (expected.verdict.combat && verdict.combat?.die !== expected.verdict.combat.die) {
        throw new Error(`entry ${expected.n}: dice diverged`);
      }
      // compare every entry the submit emitted (action + autos) against the log
      for (let k = before; k < gate.log.length; k++) {
        const logged = log[j + (k - before)];
        if (!logged || gate.log[k]!.state_hash !== logged.state_hash) {
          throw new Error(`entry ${gate.log[k]!.n}: state hash diverged`);
        }
      }
      i = gate.log.length;
    }
    return gate;
  }
}

/** Back-compat alias: the movement-only scaffold gate grew combat segments. */
export const MovementGate = TurnGate;
