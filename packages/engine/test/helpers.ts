import { GameSpec } from "../src/spec.ts";
import { TurnGate } from "../src/gate.ts";
import { SeededRng } from "../src/rng.ts";
import { exchangeLosses } from "../src/combat.ts";
import { miniCombat, miniSpec, miniTerrain } from "./fixture.ts";
import type { GameSpecJson } from "../src/types.ts";

export const combatSpec = (specOverrides: Partial<GameSpecJson> = {}): GameSpec =>
  new GameSpec({ ...miniSpec(), combat: miniCombat(), ...specOverrides } as GameSpecJson, miniTerrain());

/** die a fresh gate with this seed will roll first */
export const firstDie = (seed: number) => new SeededRng(seed).roll(1)[0]!;

/** find a seed whose first die lands in `want` */
export const seedFor = (want: number[]) => {
  for (let s = 1; s < 500; s++) if (want.includes(firstDie(s))) return s;
  throw new Error("no seed found");
};

/** answer every pending decision with the engine-default choice */
export function resolveAllPending(gate: TurnGate): void {
  for (let i = 0; i < 64; i++) {
    const d = gate.pendingDecision();
    if (!d) return;
    if (d.kind === "retreat") {
      const key = d.retreat.open[0] ?? d.retreat.displace[0];
      gate.submit(d.retreat.side, {
        type: "retreat_to",
        unit: d.retreat.unit,
        dest: gate.spec.grid.parseHexnum(key!),
      });
    } else if (d.kind === "exchange") {
      const pool = d.exchange.pool.map((id) => gate.unit(id)!).filter(Boolean);
      const losses = exchangeLosses(pool, d.exchange.required);
      gate.submit(d.exchange.side, { type: "exchange_losses", units: losses.map((u) => u.id) });
    } else {
      gate.submit(d.advance.side, { type: "decline_advance" });
    }
  }
}
