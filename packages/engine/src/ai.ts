/**
 * The AI opponent's policy — ported from the reference ai_bluegray.py.
 *
 * Doctrine: the policy READS public state and SUBMITS every proposal
 * through the one legality gate. It cannot roll dice, apply damage, or
 * move a counter — it proposes, the gate disposes, rejections are logged
 * as proof of enforcement. The policy is a GENERATOR of single actions:
 * peek() without submitting IS the "suggested move" feature; stepping and
 * whole-turn play produce byte-identical action streams.
 *
 * Policy (honest, not clever — a legal, complete, replayable opponent):
 *   reinforcements — enter every due unit, alternating entry hexes [15.0].
 *   movement — combat units drive toward the nearest enemy-credited VP hex
 *     (else nearest enemy); never voluntarily end adjacent to enemies the
 *     local force can't fight at >= 1-1 (combat is mandatory [7.0]).
 *     Artillery keeps a 2-3 hex bombardment standoff [8.1] clear of EZOCs
 *     [8.41]. The Train runs for the exit and leaves when able [18.23/16.x].
 *   combat — discharge every 7.11/7.12 obligation, most-constrained unit
 *     first, one battle against ALL its adjacent un-attacked stacks with
 *     every legal co-attacker [7.23/7.25], co-stacked mates pulled in
 *     [7.22]; then free bombardments, stacked batteries together [8.14].
 *     Retreats maximize distance from the enemy; advances taken onto VP
 *     hexes or safe ground, declined otherwise; exchanges paid smallest-
 *     sufficient [7.6].
 * Known-weak, declared: no voluntary odds reduction [7.9], no diversionary
 * attacks, no multi-turn plans. All optional — skipping them is legal.
 */
import type { TurnGate, GateAction, GateUnit, Verdict } from "./gate.ts";
import { inContact, printedStrength } from "./combat.ts";
import { losClear } from "./los.ts";
import type { CombatConfig } from "./combat.ts";
import type { Hex, VpConfig } from "./types.ts";

export interface Proposal {
  side: string;
  action: GateAction;
  rationale: string;
}

type Plan = Generator<Proposal, void, boolean>;

const key = (h: Hex) => `${h[0]},${h[1]}`;

function stacks(gate: TurnGate, side: string): Map<string, GateUnit[]> {
  const out = new Map<string, GateUnit[]>();
  for (const u of Object.values(gate.s.units)) {
    if (u.side !== side || u.cls === "train") continue;
    const k = key([u.col, u.row]);
    if (!out.has(k)) out.set(k, []);
    out.get(k)!.push(u);
  }
  return out;
}

function hexDist(gate: TurnGate, a: Hex, b: Hex): number {
  return gate.spec.grid.distance(a, b, 60) ?? 999;
}

/** enemy-credited or uncontrolled VP hexes worth marching on */
function vpTargets(gate: TurnGate, side: string): Hex[] {
  const vp = (gate.scenario.vp ?? {}) as VpConfig;
  const out: Hex[] = [];
  const sideFor = (k: string) =>
    gate.spec.sideOrder.find((s) => s.toLowerCase().startsWith(k.slice(0, 3))) ?? null;
  for (const [ownerKey, hexes] of Object.entries(vp.occupation ?? {})) {
    const owner = ownerKey === "either" ? null : sideFor(ownerKey);
    for (const hx of Object.keys(hexes)) {
      if (owner !== null && owner !== side) continue;
      if (gate.s.control[hx] !== side) out.push(gate.spec.grid.parseHexnum(hx));
    }
  }
  return out;
}

function objective(gate: TurnGate, u: GateUnit): Hex {
  const here: Hex = [u.col, u.row];
  const foes = Object.values(gate.s.units)
    .filter((e) => e.side !== u.side && e.cls !== "train")
    .map((e) => [e.col, e.row] as Hex);
  const cands = [...vpTargets(gate, u.side), ...foes];
  if (!cands.length) return here;
  const pix = (h: Hex) => gate.spec.grid.hexToPixel(h[0], h[1]);
  const [hx, hy] = pix(here);
  let best = cands[0]!;
  let bestD = Infinity;
  for (const c of cands) {
    const [cx, cy] = pix(c);
    const d = (cx - hx) ** 2 + (cy - hy) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

/** would ending on `dest` create a hopeless mandatory battle? [7.0] */
function localOddsOk(gate: TurnGate, u: GateUnit, dest: Hex, efoes: Map<string, GateUnit[]>): boolean {
  const spec = gate.spec;
  const adj: Array<[Hex, GateUnit[]]> = [];
  for (const [k, stack] of efoes) {
    const h = k.split(",").map(Number) as Hex;
    if (inContact(spec, dest, h)) adj.push([h, stack]);
  }
  if (!adj.length) return true;
  const dbl = new Set((spec.json.combat as CombatConfig | undefined)?.defense_double_terrain ?? []);
  let my = u.att;
  let dTotal = 0;
  const friends = stacks(gate, u.side);
  for (const [h, stack] of adj) {
    const base = stack.reduce((n, d) => n + d.dfn, 0);
    dTotal += dbl.has(spec.hexTerrain(h[0], h[1]) ?? "") ? base * 2 : base;
    for (const [fk, fstack] of friends) {
      const fh = fk.split(",").map(Number) as Hex;
      if (key(fh) !== key(dest) && inContact(spec, fh, h)) {
        my += fstack.reduce((n, f) => n + f.att, 0);
      }
    }
  }
  return my >= dTotal;
}

// ------------------------------------------------------------ movement plan
function* movementPlan(gate: TurnGate, side: string): Plan {
  // 1. reinforcements [15.0] — alternate entry hexes until the column bites
  let flip = 0;
  for (const r of gate.dueReinforcements(side)) {
    const entries = r.entry ?? [];
    let placed = false;
    for (let k = 0; k < entries.length; k++) {
      const via = entries[(flip + k) % entries.length]!;
      const ok = yield {
        side,
        action: { type: "enter", unit: r.id, via },
        rationale: `reinforcement ${r.slot} enters at ${gate.spec.hexKey(via[0], via[1])} [15.0]`,
      };
      if (ok) {
        placed = true;
        flip++;
        break;
      }
    }
    if (!placed) break; // column exhausted or entry hexes blocked [15.3/15.5]
  }

  // 2. unit moves
  const efoes = stacks(gate, gate.spec.enemy(side));
  const ids = Object.values(gate.s.units)
    .filter((u) => u.side === side)
    .map((u) => u.id)
    .sort();
  for (const id of ids) {
    const u = gate.unit(id);
    if (!u || gate.s.moved[id]) continue;
    const here: Hex = [u.col, u.row];
    const dests = gate.destinations(id);

    if (u.cls === "train") {
      // run for the exit; leave when able [18.23/16.x]
      const exits = gate.exitOptions(id);
      const firstExit = [...exits.keys()].sort()[0];
      if (firstExit) {
        yield {
          side,
          action: { type: "exit", unit: id, via: gate.spec.grid.parseHexnum(firstExit) },
          rationale: `the Train exits the map [16.1/17.x]`,
        };
        continue;
      }
      const exitHexes = (gate.spec.json.exit?.hexes ?? []) as Hex[];
      if (dests.size && exitHexes.length) {
        const tgt = exitHexes.reduce((a, b) => (hexDist(gate, here, a) <= hexDist(gate, here, b) ? a : b));
        let best: string | null = null;
        let bestD = hexDist(gate, here, tgt);
        for (const [k, d] of dests) {
          const dd = hexDist(gate, [d.col, d.row], tgt);
          if (dd < bestD || (dd === bestD && best !== null && k < best)) {
            bestD = dd;
            best = k;
          }
        }
        if (best) {
          yield {
            side,
            action: { type: "move", unit: id, dest: gate.spec.grid.parseHexnum(best) },
            rationale: `the Train rolls toward the exit [18.23]`,
          };
        }
      }
      continue;
    }

    if (!dests.size) continue; // ZOC-locked or boxed in
    const obj = objective(gate, u);

    if (u.cls === "artillery") {
      // bombardment standoff: 2-3 hexes from the nearest enemy, never adjacent
      const dMin = (h: Hex) => {
        let m = 9;
        for (const k of efoes.keys()) {
          const eh = k.split(",").map(Number) as Hex;
          m = Math.min(m, hexDist(gate, h, eh));
        }
        return m;
      };
      const score = (h: Hex): [number, number, string] => [
        dMin(h) >= 2 && dMin(h) <= 3 ? 0 : 1,
        hexDist(gate, h, obj),
        key(h),
      ];
      const cands = [...dests.values()].filter((d) => dMin([d.col, d.row]) >= 2);
      if (!cands.length) continue;
      const lt = (a: [number, number, string], b: [number, number, string]) =>
        a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];
      let best = cands[0]!;
      for (const c of cands) if (lt(score([c.col, c.row]), score([best.col, best.row]))) best = c;
      if (lt(score([best.col, best.row]), score(here))) {
        yield {
          side,
          action: { type: "move", unit: id, dest: [best.col, best.row] },
          rationale: "artillery takes a bombardment standoff [8.1/8.41]",
        };
      }
      continue;
    }

    let bestKey: string | null = null;
    let bestD = Infinity;
    for (const [k, d] of dests) {
      if (!localOddsOk(gate, u, [d.col, d.row], efoes)) continue;
      const dd = hexDist(gate, [d.col, d.row], obj);
      if (dd < bestD || (dd === bestD && (bestKey === null || k < bestKey))) {
        bestD = dd;
        bestKey = k;
      }
    }
    if (bestKey === null || hexDist(gate, here, obj) <= bestD) continue; // no progress — hold
    yield {
      side,
      action: { type: "move", unit: id, dest: gate.spec.grid.parseHexnum(bestKey) },
      rationale: `${u.name} advances toward ${gate.spec.hexKey(obj[0], obj[1])}`,
    };
  }

  yield { side, action: { type: "end_movement" }, rationale: "movement phase complete" };
}

// ------------------------------------------------------------ combat plan
function pickBattle(
  gate: TurnGate,
  side: string,
  tried: Set<string>,
): { attackers: string[]; defenders: string[] } | null {
  const spec = gate.spec;
  const efoes = stacks(gate, spec.enemy(side));
  const unfought = Object.values(gate.s.units)
    .filter(
      (u) =>
        u.side === side &&
        u.cls !== "train" &&
        !gate.s.unitsAttacked.includes(u.id) &&
        !gate.s.advancedUnits.includes(u.id),
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const adjStacks = (u: GateUnit): Array<[string, GateUnit[]]> => {
    const out: Array<[string, GateUnit[]]> = [];
    for (const [k, stack] of [...efoes.entries()].sort()) {
      if (stack.some((d) => gate.s.attackedDefenders.includes(d.id))) continue;
      const h = k.split(",").map(Number) as Hex;
      if (inContact(spec, [u.col, u.row], h)) out.push([k, stack]);
    }
    return out;
  };

  const contacted = unfought.filter((u) => adjStacks(u).length > 0);
  contacted.sort((a, b) => adjStacks(a).length - adjStacks(b).length || a.id.localeCompare(b.id));

  for (const u of contacted) {
    const targets = adjStacks(u);
    if (!targets.length) continue;
    const dhexKeys = targets.map(([k]) => k);
    const dhexes = dhexKeys.map((k) => k.split(",").map(Number) as Hex);
    const defIds = targets.flatMap(([, st]) => st.map((d) => d.id));
    const atkIds = [u.id];
    for (const q of contacted) {
      if (q.id === u.id || atkIds.includes(q.id)) continue;
      // a co-attacker must be in contact with ALL defenders [7.25] and have
      // no obligations outside this battle (each unit fights once [7.14])
      const qAdj = adjStacks(q).map(([k]) => k);
      if (
        dhexes.every((h) => inContact(spec, [q.col, q.row], h)) &&
        qAdj.every((k) => dhexKeys.includes(k))
      ) {
        atkIds.push(q.id);
      }
    }
    // 7.22: pull in co-stacked unfought mates — a stack attacks as one
    for (const q of [...atkIds]) {
      const uq = gate.unit(q)!;
      for (const v of unfought) {
        if (!atkIds.includes(v.id) && v.col === uq.col && v.row === uq.row) atkIds.push(v.id);
      }
    }
    const sig = [...atkIds].sort().join(",") + "|" + [...defIds].sort().join(",");
    if (tried.has(sig)) continue;
    return { attackers: atkIds.sort(), defenders: defIds.sort() };
  }
  return null;
}

function resolvePending(gate: TurnGate): Proposal | null {
  const d = gate.pendingDecision();
  if (!d) return null;
  const spec = gate.spec;
  if (d.kind === "retreat") {
    const p = d.retreat;
    const u = gate.unit(p.unit)!;
    const cands = p.open.length ? p.open : p.displace;
    const efoes = stacks(gate, spec.enemy(u.side));
    let best = cands[0]!;
    let bestD = -1;
    for (const k of [...cands].sort()) {
      const h = spec.grid.parseHexnum(k);
      let m = 9;
      for (const ek of efoes.keys()) {
        m = Math.min(m, hexDist(gate, h, ek.split(",").map(Number) as Hex));
      }
      if (m > bestD) {
        bestD = m;
        best = k;
      }
    }
    return {
      side: p.side,
      action: { type: "retreat_to", unit: p.unit, dest: spec.grid.parseHexnum(best) },
      rationale: `${u.name} retreats away from the enemy [7.71]`,
    };
  }
  if (d.kind === "advance") {
    const p = d.advance;
    const vpHexes = new Set<string>();
    for (const hexes of Object.values((gate.scenario.vp as VpConfig | undefined)?.occupation ?? {})) {
      for (const k of Object.keys(hexes)) vpHexes.add(k);
    }
    for (const h of p.hexes) {
      const hk = spec.hexKey(h[0], h[1]);
      for (const id of p.candidates) {
        const u = gate.unit(id);
        if (!u || !inContact(spec, [u.col, u.row], h)) continue;
        const efoes = stacks(gate, spec.enemy(u.side));
        let adjEnemy = 0;
        for (const [ek, st] of efoes) {
          if (inContact(spec, h, ek.split(",").map(Number) as Hex)) {
            adjEnemy += st.reduce((n, x) => n + x.dfn, 0);
          }
        }
        if (vpHexes.has(hk) || adjEnemy === 0) {
          return {
            side: p.side,
            action: { type: "advance", unit: id, dest: h },
            rationale: `${u.name} advances into ${hk} [7.75]`,
          };
        }
      }
    }
    return { side: p.side, action: { type: "decline_advance" }, rationale: "advance declined [7.75]" };
  }
  // exchange: smallest single unit covering the debt, else accumulate
  // smallest-first, then trim superfluous units (the gate enforces minimality)
  const p = d.exchange;
  const pool = p.pool.map((id) => gate.unit(id)!).filter(Boolean);
  const sorted = [...pool].sort((a, b) => printedStrength(a) - printedStrength(b) || a.id.localeCompare(b.id));
  const single = sorted.find((u) => printedStrength(u) >= p.required);
  let chosen: GateUnit[];
  if (single) {
    chosen = [single];
  } else {
    chosen = [];
    let tot = 0;
    for (const u of sorted) {
      chosen.push(u);
      tot += printedStrength(u);
      if (tot >= p.required) break;
    }
    for (const u of [...chosen]) {
      const rest = tot - printedStrength(u);
      if (rest >= p.required && chosen.length > 1) {
        chosen = chosen.filter((x) => x.id !== u.id);
        tot = rest;
      }
    }
  }
  return {
    side: p.side,
    action: { type: "exchange_losses", units: chosen.map((u) => u.id) },
    rationale: "exchange paid smallest-first [7.6]",
  };
}

function* combatPlan(gate: TurnGate, side: string, resolveFor: Set<string>): Plan {
  let guard = 0;
  const tried = new Set<string>();
  const cfg = gate.combatCfg;
  const art = cfg?.artillery as { range?: [number, number]; los_blocking_terrain?: string[] } | undefined;
  while (!gate.s.over && gate.s.phase === "combat" && gate.s.mover === side && guard < 400) {
    guard++;
    const pending = gate.pendingDecision();
    if (pending) {
      const owner =
        pending.kind === "retreat" ? pending.retreat.side : pending.kind === "advance" ? pending.advance.side : pending.exchange.side;
      if (!resolveFor.has(owner)) return; // the human owns this choice
      const item = resolvePending(gate);
      if (!item) return;
      yield item;
      continue;
    }
    const battle = pickBattle(gate, side, tried);
    if (battle) {
      const sig = battle.attackers.join(",") + "|" + battle.defenders.join(",");
      const ok = yield {
        side,
        action: { type: "attack", attackers: battle.attackers, defenders: battle.defenders },
        rationale: `obligated battle: ${battle.attackers.length} vs ${battle.defenders.length} [7.11/7.12/7.23]`,
      };
      if (!ok) tried.add(sig);
      continue;
    }
    // free bombardments once obligations are clear — stacked batteries fire
    // together at one hex [8.14/7.22]
    let fired = false;
    if (art) {
      const [lo, hi] = art.range ?? [2, 3];
      const spec = gate.spec;
      const ezoc = spec.zocHexes(gate.board(), spec.enemy(side));
      const efoes = stacks(gate, spec.enemy(side));
      const artyByHex = new Map<string, string[]>();
      for (const u of Object.values(gate.s.units).sort((a, b) => a.id.localeCompare(b.id))) {
        if (u.side !== side || u.cls !== "artillery" || gate.s.unitsAttacked.includes(u.id)) continue;
        const k = spec.hexKey(u.col, u.row);
        if (ezoc.has(k)) continue;
        if (!artyByHex.has(k)) artyByHex.set(k, []);
        artyByHex.get(k)!.push(u.id);
      }
      for (const [srcKey, gunners] of [...artyByHex.entries()].sort()) {
        const src = spec.grid.parseHexnum(srcKey);
        let best: { ids: string[]; str: number } | null = null;
        for (const [ek, stack] of [...efoes.entries()].sort()) {
          if (stack.some((x) => gate.s.attackedDefenders.includes(x.id))) continue;
          const eh = ek.split(",").map(Number) as Hex;
          const dd = hexDist(gate, src, eh);
          if (dd < lo || dd > hi) continue;
          if (!losClear(spec, src, eh, art.los_blocking_terrain ?? [])) continue;
          const str = stack.reduce((n, x) => n + x.dfn, 0);
          if (!best || str < best.str) best = { ids: stack.map((x) => x.id), str };
        }
        if (!best) continue;
        const sig = gunners.join(",") + "|" + best.ids.sort().join(",");
        if (tried.has(sig)) continue;
        const ok = yield {
          side,
          action: { type: "attack", attackers: [], bombarding: gunners, defenders: best.ids.sort() },
          rationale: `battery at ${srcKey} bombards [8.1/8.14]`,
        };
        if (!ok) tried.add(sig);
        fired = true;
        break;
      }
    }
    if (fired) continue;
    yield { side, action: { type: "end_combat" }, rationale: "combat phase complete" };
    return;
  }
}

// ------------------------------------------------------------ drivers
export function* turnPlan(gate: TurnGate, resolveFor?: Set<string>): Plan {
  const side = gate.s.mover;
  const rf = resolveFor ?? new Set(gate.spec.sideOrder);
  const start = `${gate.s.turn}|${side}`;
  const live = () => !gate.s.over && `${gate.s.turn}|${gate.s.mover}` === start;

  if (gate.s.phase === "movement" && live()) {
    const gen = movementPlan(gate, side);
    let ok: boolean | undefined;
    while (true) {
      const item = ok === undefined ? gen.next() : gen.next(ok);
      if (item.done) break;
      ok = yield item.value;
      if (!live()) return;
    }
  }
  if (gate.s.phase === "combat" && live()) {
    yield* combatPlan(gate, side, rf);
  }
}

/**
 * One gate action at a time. peek() is the SUGGESTED MOVE — a legal
 * proposal with its rationale, not yet submitted; step() submits it.
 */
export class AiStepper {
  private gen: Plan;
  private nextItem: Proposal | null = null;
  constructor(
    private gate: TurnGate,
    resolveFor?: Set<string>,
    private submitFn?: (side: string, action: GateAction) => Verdict,
  ) {
    this.gen = turnPlan(gate, resolveFor);
    const first = this.gen.next();
    this.nextItem = first.done ? null : first.value;
  }

  done(): boolean {
    return this.nextItem === null;
  }

  peek(): Proposal | null {
    return this.nextItem;
  }

  step(): { proposal: Proposal; verdict: Verdict } | null {
    if (!this.nextItem) return null;
    const proposal = this.nextItem;
    const submit = this.submitFn ?? ((s: string, a: GateAction) => this.gate.submit(s, a));
    const verdict = submit(proposal.side, proposal.action);
    const next = this.gen.next(verdict.legal);
    this.nextItem = next.done ? null : next.value;
    return { proposal, verdict };
  }
}

/** Play the current mover's whole turn through the gate. */
export function takeTurn(gate: TurnGate, resolveFor?: Set<string>) {
  const log: Array<{ proposal: Proposal; verdict: Verdict }> = [];
  const stepper = new AiStepper(gate, resolveFor);
  for (let i = 0; i < 600 && !stepper.done(); i++) {
    const r = stepper.step();
    if (r) log.push(r);
  }
  return log;
}

/** Drive a full AI-vs-AI game (validation + spectator mode). */
export function playGame(gate: TurnGate, maxTurns?: number) {
  let guard = 0;
  const limit = (maxTurns ?? gate.s.turns) * 2 + 6;
  while (!gate.s.over && guard < limit) {
    const before = `${gate.s.turn}|${gate.s.mover}|${gate.s.phase}`;
    takeTurn(gate);
    const after = `${gate.s.turn}|${gate.s.mover}|${gate.s.phase}`;
    if (before === after && !gate.s.over) break; // AI could not end its turn
    guard++;
    if (maxTurns && gate.s.turn > maxTurns) break;
  }
  return gate.s.turn;
}

/** The suggested move for `side` right now (null when it's not actionable). */
export function suggestNext(gate: TurnGate, side: string): Proposal | null {
  if (gate.s.over) return null;
  const d = gate.pendingDecision();
  const owner =
    d?.kind === "retreat" ? d.retreat.side : d?.kind === "advance" ? d.advance.side : d?.kind === "exchange" ? d.exchange.side : null;
  if (d && owner === side) return resolvePending(gate);
  if (gate.s.mover !== side || d) return null;
  const stepper = new AiStepper(gate, new Set([side]));
  return stepper.peek();
}
