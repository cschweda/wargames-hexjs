/**
 * The AI policy for the Afrika Korps family gate — same doctrine as ai.ts:
 * it READS public state and SUBMITS through the gate; peek() is the
 * suggested move. Honest, not clever: land supply when a port allows, march
 * combat units at the nearest enemy (never into hopeless mandatory battles),
 * keep supplies out of ZOCs, discharge every 8.4 obligation with the
 * largest legal stack-up and an auto-picked sustaining supply, capture
 * adjacent lone supplies, answer retreats away from the enemy, decline
 * risky advances. Declared-weak: no AV declarations, no soak-off search,
 * no replacements/substitutes in policy — all optional, skipping is legal.
 */
import type { AkGate } from "./ak.ts";
import type { GateAction, Verdict } from "./gate.ts";
import type { Hex } from "./types.ts";
import { inContact } from "./combat.ts";
import type { Proposal } from "./ai.ts";

type Plan = Generator<Proposal, void, boolean>;

const key = (h: Hex) => `${h[0]},${h[1]}`;

function hexDist(g: AkGate, a: Hex, b: Hex): number {
  return g.spec.grid.distance(a, b, 60) ?? 999;
}

function enemyCombatHexes(g: AkGate, side: string): Hex[] {
  return Object.values(g.s.units)
    .filter((u) => u.side !== side && g.isCombatUnit(u))
    .map((u) => [u.col, u.row] as Hex);
}

function eligibleSupply(g: AkGate, side: string, attackerHexes: Hex[]): string | undefined {
  for (const u of Object.values(g.s.units)) {
    if (u.side !== side || !g.isSupply(u)) continue;
    if (g.s.noSustain.includes(u.id)) continue;
    if (g.supplyRouteOk(u, attackerHexes)) return u.id;
  }
  return undefined;
}

function* movementPlan(g: AkGate, side: string): Plan {
  // land a supply when the pool and a port allow [12.4]
  const ports = g.usablePorts(side);
  if ((g.s.supplyPool[side] ?? []).length && ports.length && !g.s.landedThisTurn) {
    yield {
      side,
      action: { type: "land_supply", port: ports[0]!.hex } as unknown as GateAction,
      rationale: `a supply convoy lands at ${ports[0]!.name} [12.4]`,
    };
  }
  // reinforcements due at usable ports [19.2]
  for (const r of g.dueReinforcements(side)) {
    const opts = [...g.entryOptions(r.id).values()];
    if (!opts.length) break;
    yield {
      side,
      action: { type: "enter", unit: r.id, via: [opts[0]!.col, opts[0]!.row] } as unknown as GateAction,
      rationale: `${r.slot} lands at the port [19.2]`,
    };
  }
  const foes = enemyCombatHexes(g, side);
  const ids = Object.values(g.s.units)
    .filter((u) => u.side === side)
    .map((u) => u.id)
    .sort();
  for (const id of ids) {
    const u = g.unit(id);
    if (!u || g.s.moved[id]) continue;
    const dests = g.destinations(id);
    if (!dests.size || !foes.length) continue;
    const here: Hex = [u.col, u.row];
    const nearest = foes.reduce((a, b) => (hexDist(g, here, a) <= hexDist(g, here, b) ? a : b));
    const ezoc = g.spec.zocHexes(g.board(), g.spec.enemy(side));
    let bestKey: string | null = null;
    let bestD = hexDist(g, here, nearest);
    for (const [k, d] of dests) {
      const h: Hex = [d.col, d.row];
      if (g.isSupply(u) || g.isHq(u)) {
        // supplies trail the army, never into ZOC (13.2 enforced anyway)
        if (ezoc.has(k)) continue;
        const dd = hexDist(g, h, nearest);
        if (dd >= 3 && dd < bestD) {
          bestD = dd;
          bestKey = k;
        }
        continue;
      }
      // combat units: close in, but never end adjacent at hopeless odds
      if (ezoc.has(k)) {
        const adj = Object.values(g.s.units).filter(
          (e) => e.side !== side && g.isCombatUnit(e) && inContact(g.spec, h, [e.col, e.row]),
        );
        const def = g.defenseTotal(adj as never);
        if (adj.length && g.odds(u.att, def).belowMin) continue; // walking into 7.4 is suicide
      }
      const dd = hexDist(g, h, nearest);
      if (dd < bestD || (dd === bestD && bestKey !== null && k < bestKey)) {
        bestD = dd;
        bestKey = k;
      }
    }
    if (bestKey) {
      yield {
        side,
        action: { type: "move", unit: id, dest: g.spec.grid.parseHexnum(bestKey) } as unknown as GateAction,
        rationale: `${u.name} advances on the enemy`,
      };
    }
  }
  yield { side, action: { type: "end_movement" } as unknown as GateAction, rationale: "movement portion complete" };
}

function* combatPlan(g: AkGate, side: string, resolveFor: Set<string>): Plan {
  const tried = new Set<string>();
  for (let guard = 0; guard < 300; guard++) {
    if (g.s.over || g.s.phase !== "combat" || g.s.mover !== side) return;
    const d = g.pendingDecision();
    if (d) {
      const owner = d.kind === "retreat" ? d.retreat.side : d.kind === "advance" ? d.advance.side : d.exchange.side;
      if (!resolveFor.has(owner)) return; // the human's choice
      if (d.kind === "retreat") {
        // winner routes the loser: maximize distance from the winner's enemy… i.e.
        // push the LOSER away from the winner's own army when winner is the mover
        const u = g.unit(d.retreat.unit);
        if (!u) return;
        const foes = enemyCombatHexes(g, u.side);
        let best = d.retreat.open[0]!;
        let bestD = -1;
        for (const k of d.retreat.open) {
          const h = g.spec.grid.parseHexnum(k);
          const m = foes.length ? Math.min(...foes.map((f) => hexDist(g, h, f))) : 9;
          if (m > bestD) {
            bestD = m;
            best = k;
          }
        }
        yield {
          side: owner,
          action: { type: "retreat_to", unit: d.retreat.unit, dest: g.spec.grid.parseHexnum(best) } as unknown as GateAction,
          rationale: `${u.name} is driven back [7.6]`,
        };
        continue;
      }
      if (d.kind === "exchange") {
        const pool = d.exchange.pool.map((id) => g.unit(id)!).filter(Boolean);
        const sorted = [...pool].sort((a, b) => a.att - b.att || a.id.localeCompare(b.id));
        let chosen = [] as typeof sorted;
        let total = 0;
        for (const u of sorted) {
          chosen.push(u);
          total += u.att;
          if (total >= d.exchange.required) break;
        }
        for (const u of [...chosen]) {
          if (total - u.att >= d.exchange.required && chosen.length > 1) {
            chosen = chosen.filter((x) => x.id !== u.id);
            total -= u.att;
          }
        }
        if (pool.reduce((n, u) => n + u.att, 0) <= d.exchange.required) chosen = pool;
        yield {
          side: owner,
          action: { type: "exchange_losses", units: chosen.map((u) => u.id) } as unknown as GateAction,
          rationale: "exchange paid smallest-first [7.5]",
        };
        continue;
      }
      yield { side: owner, action: { type: "decline_advance" } as unknown as GateAction, rationale: "advance declined [16.1]" };
      continue;
    }
    // capture adjacent lone enemy supplies [15.23/15.322]
    let acted = false;
    for (const sup of Object.values(g.s.units)) {
      if (sup.side === side || !g.isSupply(sup)) continue;
      const captor = Object.values(g.s.units).find(
        (u) =>
          u.side === side &&
          g.isCombatUnit(u) &&
          !g.s.unitsAttacked.includes(u.id) &&
          inContact(g.spec, [u.col, u.row], [sup.col, sup.row]),
      );
      if (!captor) continue;
      const sig = `cap:${captor.id}:${sup.id}`;
      if (tried.has(sig)) continue;
      const ok = yield {
        side,
        action: { type: "capture_supply", unit: captor.id, supply: sup.id } as unknown as GateAction,
        rationale: `${captor.name} takes the enemy supply [15.x]`,
      };
      if (!ok) tried.add(sig);
      acted = true;
      break;
    }
    if (acted) continue;
    // discharge a mandatory battle with everything adjacent [8.4/8.5]
    const targets = g.mandatoryTargets();
    if (targets.length) {
      const t = targets[0]!;
      const defenders = Object.values(g.s.units)
        .filter((x) => x.side === t.side && x.col === t.col && x.row === t.row && !g.isHq(x))
        .map((x) => x.id);
      const attackers = Object.values(g.s.units)
        .filter(
          (u) =>
            u.side === side &&
            g.isCombatUnit(u) &&
            !g.s.unitsAttacked.includes(u.id) &&
            !g.s.advancedUnits.includes(u.id) &&
            defenders.every((did) => {
              const dd = g.unit(did)!;
              return inContact(g.spec, [u.col, u.row], [dd.col, dd.row]);
            }),
        )
        .map((u) => u.id)
        .sort();
      const sig = `bat:${attackers.join(",")}:${defenders.join(",")}`;
      if (!tried.has(sig) && attackers.length) {
        const supply = eligibleSupply(g, side, attackers.map((id) => [g.unit(id)!.col, g.unit(id)!.row] as Hex));
        const ok = yield {
          side,
          action: { type: "battle", attackers, defenders, supply } as unknown as GateAction,
          rationale: `obligated battle: ${attackers.length} vs ${defenders.length} [8.4]`,
        };
        if (!ok) tried.add(sig);
        continue;
      }
      // no makeable battle against this target — engaged units that cannot
      // attack at legal odds are removed before the battles [7.4]
      const zoc = g.spec.zocOf(t);
      let attempted = false;
      for (const u of Object.values(g.s.units)) {
        if (u.side !== side || !g.isCombatUnit(u)) continue;
        if (g.s.unitsAttacked.includes(u.id) || g.s.advancedUnits.includes(u.id)) continue;
        if (!zoc.has(g.spec.hexKey(u.col, u.row))) continue;
        const fsig = `felim:${u.id}`;
        if (tried.has(fsig)) continue;
        const ok = yield {
          side,
          action: { type: "forced_elim", unit: u.id } as unknown as GateAction,
          rationale: `${u.name} cannot attack at legal odds — removed before the battles [7.4]`,
        };
        if (!ok) tried.add(fsig);
        attempted = true;
        break;
      }
      if (attempted) continue;
    }
    yield { side, action: { type: "end_combat" } as unknown as GateAction, rationale: "combat portion complete" };
    return;
  }
}

export function* akTurnPlan(g: AkGate, resolveFor?: Set<string>): Plan {
  const side = g.s.mover;
  const rf = resolveFor ?? new Set(g.spec.sideOrder);
  const start = `${g.s.turn}|${side}`;
  const live = () => !g.s.over && `${g.s.turn}|${g.s.mover}` === start;
  if (g.s.phase === "movement" && live()) {
    const gen = movementPlan(g, side);
    let ok: boolean | undefined;
    while (true) {
      const item = ok === undefined ? gen.next() : gen.next(ok);
      if (item.done) break;
      ok = yield item.value;
      if (!live()) return;
    }
  }
  if (g.s.phase === "combat" && live()) yield* combatPlan(g, side, rf);
}

/** stepper with the same surface as AiStepper, for the AK family */
export class AkAiStepper {
  private gen: Plan;
  private nextItem: Proposal | null = null;
  constructor(
    private gate: AkGate,
    resolveFor?: Set<string>,
    private submitFn?: (side: string, action: GateAction) => Verdict,
  ) {
    this.gen = akTurnPlan(gate, resolveFor);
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
    const submit = this.submitFn ?? ((s: string, a: GateAction) => this.gate.submit(s, a as never));
    const verdict = submit(proposal.side, proposal.action);
    const next = this.gen.next(verdict.legal);
    this.nextItem = next.done ? null : next.value;
    return { proposal, verdict };
  }
}

export function akSuggestNext(g: AkGate, side: string): Proposal | null {
  if (g.s.over) return null;
  const d = g.pendingDecision();
  const owner = d ? (d.kind === "retreat" ? d.retreat.side : d.kind === "advance" ? d.advance.side : d.exchange.side) : null;
  if (d && owner === side) {
    const stepper = new AkAiStepper(g, new Set([side]));
    return stepper.peek();
  }
  if (g.s.mover !== side || d) return null;
  const stepper = new AkAiStepper(g, new Set([side]));
  return stepper.peek();
}

export function akPlayGame(g: AkGate, maxTurns?: number): number {
  let guard = 0;
  const limit = (maxTurns ?? g.s.turns) * 2 + 6;
  while (!g.s.over && guard < limit) {
    const before = `${g.s.turn}|${g.s.mover}|${g.s.phase}`;
    const stepper = new AkAiStepper(g);
    for (let i = 0; i < 600 && !stepper.done(); i++) stepper.step();
    const after = `${g.s.turn}|${g.s.mover}|${g.s.phase}`;
    if (before === after && !g.s.over) break;
    guard++;
    if (maxTurns && g.s.turn > maxTurns) break;
  }
  return g.s.turn;
}
