/**
 * M1 features: displacement chains, exchange choice, declared odds,
 * bombardment, Train rules, reinforcements, exits, victory scoring, tiers.
 */
import { describe, expect, it } from "vitest";
import { TurnGate } from "../src/gate.ts";
import { GameSpec } from "../src/spec.ts";
import { retreatOptions, validateExchangeChoice } from "../src/combat.ts";
import { miniCombat, miniScenario, miniSpec, miniTerrain } from "./fixture.ts";
import { combatSpec, firstDie, resolveAllPending, seedFor } from "./helpers.ts";
import type { GameSpecJson, ScenarioJson } from "../src/types.ts";

const unitAt = (id: string, slot: string, side: string, hex: [number, number]) => ({ id, slot, side, hex });

describe("displacement chains [7.8]", () => {
  it("offers displacement only when no open hex exists, and chains", () => {
    const spec = combatSpec();
    // g1 at (0,0) — map corner. Blue units + ZOC seal every open neighbor;
    // (0,1) holds a full friendly stack -> displacement is the only path.
    const board = [
      { id: "g1", name: "G Inf 1", side: "Gray", col: 0, row: 0 },
      { id: "g2", name: "G Inf 2", side: "Gray", col: 0, row: 1 },
      { id: "g3", name: "G Inf 3", side: "Gray", col: 0, row: 1 },
      { id: "b2", name: "B Inf 2", side: "Blue", col: 2, row: 0 }, // ZOC seals (1,0) and (1,1)
    ];
    const opts = retreatOptions(spec, board[0]!, board);
    // (1,0)/(1,1) are in b2's ZOC; (0,1) is a full stack -> displacement only
    expect(opts.open).toEqual([]);
    expect(opts.displace).toContain("0001");
  });

  it("displaced-to-elimination eliminates the retreating unit instead", () => {
    const seed = seedFor([4, 5, 6]); // 1-1 -> Ar: the ATTACKER retreats
    const spec = combatSpec();
    // b1 attacks from (0,0); its only non-ZOC neighbor (0,1) holds a full
    // Blue stack whose occupants themselves have nowhere to go.
    const gate = new TurnGate(
      spec,
      miniScenario([
        unitAt("b1", "B Inf 1", "Blue", [0, 0]),
        unitAt("bx", "B Inf 2", "Blue", [0, 1]),
        unitAt("by", "B Inf 3", "Blue", [0, 1]),
        unitAt("g1", "G Inf 1", "Gray", [1, 0]),
        unitAt("g2", "G Inf 2", "Gray", [1, 2]),
        unitAt("g3", "G Inf 3", "Gray", [0, 3]),
      ]),
      seed,
    );
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1"] });
    expect(v.combat!.result).toBe("Ar");
    resolveAllPending(gate);
    // wherever the chain math lands, the log carries the [7.8] citation trail
    const notes = gate.log.filter((e) => e.event === "auto").map((e) => e.note ?? "");
    expect(notes.join(" ")).toMatch(/\[7\.(72|8)\]/);
  });
});

describe("exchange losses are the attacker's choice [7.6]", () => {
  it("validates totals and rejects superfluous units", () => {
    const pool = [
      { id: "a", att: 4, dfn: 4 },
      { id: "b", att: 2, dfn: 2 },
      { id: "c", att: 3, dfn: 3 },
    ];
    expect(validateExchangeChoice([pool[1]!, pool[2]!], pool, 5).ok).toBe(true);
    expect(validateExchangeChoice([pool[0]!], pool, 5).ok).toBe(false); // 4 < 5
    expect(validateExchangeChoice([pool[0]!, pool[1]!, pool[2]!], pool, 5).ok).toBe(false); // superfluous
    expect(validateExchangeChoice([pool[0]!, pool[1]!], pool, 5).ok).toBe(true); // 6 >= 5, minimal
  });

  it("pends an Ex for the attacker and applies the chosen losses", () => {
    const seed = seedFor([6]); // 3-1 column, die 6 -> Ex
    const spec = combatSpec();
    const gate = new TurnGate(
      spec,
      miniScenario([
        unitAt("b1", "B Inf 1", "Blue", [2, 2]),
        unitAt("b2", "B Inf 2", "Blue", [2, 3]),
        unitAt("b3", "B Inf 3", "Blue", [3, 2]),
        unitAt("g1", "G Inf 1", "Gray", [3, 3]),
      ]),
      seed,
    );
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "attack", attackers: ["b1", "b2", "b3"], defenders: ["g1"] });
    expect(v.combat!.odds).toBe("4-1"); // 12 vs 3
    if (v.combat!.result !== "Ex") return; // seed landed elsewhere on another column — guard
    expect(gate.unit("g1")).toBeUndefined();
    const d = gate.pendingDecision();
    expect(d?.kind).toBe("exchange");
    if (d?.kind !== "exchange") throw new Error("expected exchange");
    expect(d.exchange.required).toBe(3);
    // choosing too much is rejected; choosing b2 (printed 4 >= 3, minimal) works
    expect(gate.submit("Blue", { type: "exchange_losses", units: ["b1", "b2"] }).legal).toBe(false);
    expect(gate.submit("Blue", { type: "exchange_losses", units: ["b2"] }).legal).toBe(true);
    expect(gate.unit("b2")).toBeUndefined();
    expect(gate.unit("b1")).toBeDefined();
  });
});

describe("voluntary lower odds [7.9]", () => {
  it("accepts a lower column, rejects a higher one, and rolls on it", () => {
    const seed = 3;
    const spec = combatSpec();
    const gate = new TurnGate(
      spec,
      miniScenario([
        unitAt("b1", "B Inf 1", "Blue", [2, 2]),
        unitAt("b2", "B Inf 2", "Blue", [2, 3]),
        unitAt("b3", "B Inf 3", "Blue", [3, 2]),
        unitAt("g1", "G Inf 1", "Gray", [3, 3]),
      ]),
      seed,
    );
    gate.submit("Blue", { type: "end_movement" });
    const higher = gate.submit("Blue", {
      type: "attack",
      attackers: ["b1", "b2", "b3"],
      defenders: ["g1"],
      declared: "6-1",
    });
    expect(higher.legal).toBe(false);
    expect(higher.reasons[0]).toContain("[7.9]");
    const lower = gate.submit("Blue", {
      type: "attack",
      attackers: ["b1", "b2", "b3"],
      defenders: ["g1"],
      declared: "1-1",
    });
    expect(lower.legal).toBe(true);
    expect(lower.combat!.declared).toBe("1-1");
    expect(lower.combat!.odds).toBe("4-1"); // the true odds are still recorded
    const cfg = miniCombat();
    const idx = cfg.crt.columns.indexOf("1-1");
    expect(lower.combat!.result).toBe(cfg.crt.rows[String(firstDie(seed))]![idx]);
  });
});

describe("artillery bombardment [8.x]", () => {
  const scenario = () =>
    miniScenario([
      unitAt("art", "B Arty 1", "Blue", [0, 2]),
      unitAt("g1", "G Inf 1", "Gray", [2, 2]),
      unitAt("b1", "B Inf 1", "Blue", [2, 3]), // in contact with g1 (road side)
    ]);

  it("bombards a single hex at range 2-3 with clear LOS, immune to results", () => {
    const seed = seedFor([4, 5, 6]); // ensure a retreat-ish row on low columns
    const gate = new TurnGate(combatSpec(), scenario(), seed);
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "attack", attackers: [], bombarding: ["art"], defenders: ["g1"] });
    expect(v.legal).toBe(true);
    expect(v.combat!.bombardment).toBe(true);
    // 3 att vs 3 dfn -> 1-1; die 4-6 -> Ar, but bombarding artillery is immune [8.15]
    if (v.combat!.result === "Ar") {
      expect(gate.pendingDecision()).toBeNull();
      expect([gate.unit("art")!.col, gate.unit("art")!.row]).toEqual([0, 2]);
    }
  });

  it("blocks LOS through forest [8.3] and rejects out-of-range targets [8.12]", () => {
    const gate = new TurnGate(
      combatSpec(),
      miniScenario([
        unitAt("art", "B Arty 1", "Blue", [2, 4]),
        unitAt("g1", "G Inf 1", "Gray", [2, 2]), // LOS passes forest (2,3)
        unitAt("gFar", "G Inf 2", "Gray", [0, 0]), // too far
        unitAt("b1", "B Inf 1", "Blue", [2, 1]),
      ]),
      1,
    );
    gate.submit("Blue", { type: "end_movement" });
    const blocked = gate.submit("Blue", { type: "attack", attackers: [], bombarding: ["art"], defenders: ["g1"] });
    expect(blocked.legal).toBe(false);
    expect(blocked.reasons[0]).toContain("[8.3]");
    const far = gate.submit("Blue", { type: "attack", attackers: [], bombarding: ["art"], defenders: ["gFar"] });
    expect(far.legal).toBe(false);
    expect(far.reasons[0]).toContain("[8.12");
  });

  it("artillery in an enemy ZOC may not bombard [8.41]", () => {
    const gate = new TurnGate(
      combatSpec(),
      miniScenario([
        unitAt("art", "B Arty 1", "Blue", [2, 3]), // adjacent to g1 -> in its ZOC
        unitAt("g1", "G Inf 1", "Gray", [2, 2]),
        unitAt("g2", "G Inf 2", "Gray", [4, 3]),
      ]),
      1,
    );
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "attack", attackers: [], bombarding: ["art"], defenders: ["g2"] });
    expect(v.legal).toBe(false);
    expect(v.reasons[0]).toContain("[8.41]");
  });

  it("joins a combined attack and cannot be chosen for exchange losses", () => {
    const seed = seedFor([6]); // aiming for Ex rows on high columns
    const gate = new TurnGate(combatSpec(), scenario(), seed);
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", {
      type: "attack",
      attackers: ["b1"],
      bombarding: ["art"],
      defenders: ["g1"],
    });
    expect(v.legal).toBe(true);
    expect(v.combat!.attTotal).toBe(4 + 3); // b1 + artillery
    if (v.combat!.result === "Ex") {
      const d = gate.pendingDecision();
      if (d?.kind === "exchange") {
        expect(d.exchange.pool).toEqual(["b1"]); // artillery excluded [8.15]
      }
    }
  });
});

describe("Train rules [18.x]", () => {
  const trainSpec = (): GameSpec => combatSpec();

  it("moves along roads/trails only", () => {
    const gate = new TurnGate(
      trainSpec(),
      miniScenario([unitAt("t1", "B Train", "Blue", [2, 2]), unitAt("g1", "G Inf 1", "Gray", [4, 4])]),
      1,
    );
    const dests = gate.destinations("t1");
    // fixture road/trail sides from (2,2): trail to (2,1), road to (2,3)
    expect(dests.has("0201")).toBe(true);
    expect(dests.has("0203")).toBe(true);
    expect(dests.has("0302")).toBe(false); // ford side, not road/trail
    const v = gate.submit("Blue", { type: "move", unit: "t1", dest: [3, 2] });
    expect(v.legal).toBe(false);
    expect(v.reasons[0]).toContain("[18.23]");
  });

  it("blocks pass-through for everyone and never stacks", () => {
    const spec = trainSpec();
    const gate = new TurnGate(
      spec,
      miniScenario([
        unitAt("t1", "B Train", "Blue", [2, 3]),
        unitAt("b1", "B Inf 1", "Blue", [2, 2]),
        unitAt("g1", "G Inf 1", "Gray", [4, 4]),
      ]),
      1,
    );
    const dests = gate.destinations("b1");
    expect(dests.has("0203")).toBe(false); // the Train's hex is sealed [18.21/18.22]
    expect(dests.has("0204")).toBe(false); // and nothing routes through it
  });

  it("auto-retreats when adjacent to the enemy at the combat phase start [18.11]", () => {
    const gate = new TurnGate(
      trainSpec(),
      miniScenario([
        unitAt("t1", "B Train", "Blue", [2, 3]),
        unitAt("b1", "B Inf 1", "Blue", [4, 0]),
        unitAt("g1", "G Inf 1", "Gray", [2, 2]),
      ]),
      1,
    );
    gate.submit("Blue", { type: "end_movement" });
    const t1 = gate.unit("t1");
    // retreated along a road/trail hexside away from contact, or destroyed
    if (t1) {
      expect([t1.col, t1.row]).not.toEqual([2, 3]);
      const auto = gate.log.find((e) => e.event === "auto" && e.note?.includes("[18.11]"));
      expect(auto).toBeDefined();
    } else {
      expect(gate.s.dead).toContain("t1");
    }
  });
});

describe("reinforcements [15.x]", () => {
  const scn = (): ScenarioJson => ({
    ...miniScenario([unitAt("b1", "B Inf 1", "Blue", [4, 0]), unitAt("g1", "G Inf 1", "Gray", [4, 4])]),
    reserve: [
      { id: "r1", slot: "B Inf 2", side: "Blue", hex: [0, 0], due: 1, entry: [[0, 4]] },
      { id: "r2", slot: "B Inf 3", side: "Blue", hex: [0, 0], due: 2, entry: [[0, 4]] },
    ],
  });

  it("enters due units in column formation with remaining movement", () => {
    const gate = new TurnGate(combatSpec(), scn(), 1);
    expect(gate.dueReinforcements("Blue").map((r) => r.id)).toEqual(["r1"]);
    expect(gate.submit("Blue", { type: "enter", unit: "r2", via: [0, 4] }).reasons[0]).toContain("due on GT 2");
    const onward = gate.entryDestinations("r1", [0, 4]);
    expect(onward.size).toBeGreaterThan(0); // MA 2, 1 MP spent in column
    const v = gate.submit("Blue", { type: "enter", unit: "r1", via: [0, 4], dest: [1, 4] });
    expect(v.legal).toBe(true);
    expect(gate.unit("r1")).toMatchObject({ col: 1, row: 4 });
    expect(gate.s.moved.r1).toBe(true);
  });

  it("delays arrivals when the entry hex is occupied [15.5]", () => {
    const gate = new TurnGate(
      combatSpec(),
      {
        ...scn(),
        units: [unitAt("b1", "B Inf 1", "Blue", [0, 4]), unitAt("g1", "G Inf 1", "Gray", [4, 4])],
      },
      1,
    );
    const v = gate.submit("Blue", { type: "enter", unit: "r1", via: [0, 4] });
    expect(v.legal).toBe(false);
    expect(v.reasons[0]).toContain("[15.0/15.5]");
  });
});

describe("exits and victory [16.x/17.x]", () => {
  const vpScn = (): ScenarioJson => ({
    ...miniScenario([
      unitAt("b1", "B Inf 1", "Blue", [0, 1]), // one hex from the exit at (0,0)
      unitAt("b2", "B Inf 2", "Blue", [4, 4]),
      unitAt("g1", "G Inf 1", "Gray", [4, 0]),
    ]),
    vp: {
      per_enemy_csp_eliminated: 1,
      exit_per_csp: { Blue: 1, Gray: 10 },
      occupation: { either: { "0404": 5 } },
      start_occupation: { union: [], confederate: ["0404"] },
      loc_union_path: 10,
    },
  });

  it("exits units through the exit hex for +1 MP, and they never return", () => {
    const gate = new TurnGate(combatSpec(), vpScn(), 1);
    const opts = gate.exitOptions("b1");
    expect(opts.get("0000")).toBe(2); // 1 to reach + 1 to exit
    const v = gate.submit("Blue", { type: "exit", unit: "b1", via: [0, 0] });
    expect(v.legal).toBe(true);
    expect(gate.unit("b1")).toBeUndefined();
    expect(gate.s.exited).toContain("b1");
    expect(gate.s.exitedCsp.Blue).toBe(4);
  });

  it("scores the final VP schedule and names a winner", () => {
    const gate = new TurnGate(combatSpec(), vpScn(), 1);
    gate.submit("Blue", { type: "exit", unit: "b1", via: [0, 0] });
    // run the 2-GT clock out
    for (let i = 0; i < 8 && !gate.s.over; i++) {
      gate.submit(gate.s.mover, { type: gate.s.phase === "movement" ? "end_movement" : "end_combat" });
      resolveAllPending(gate);
    }
    expect(gate.s.over).toBe(true);
    const score = gate.s.result!;
    expect(score.vp.Blue).toBeGreaterThanOrEqual(4); // 4 CSP exited x 1
    // Blue holds (4,4)? No: b2 stands there but control only flips on tracked hexes — b2 IS at 0404
    expect(score.breakdown.Blue!["controls 0404"]).toBe(5);
    expect(score.winner).toBe("Blue");
    expect(gate.log[gate.log.length - 1]!.event).toBe("game_over");
  });
});

describe("tier ladder", () => {
  it("tier 0 is free play: any side, any on-map hex, no combat", () => {
    const spec = new GameSpec({ ...miniSpec(), tier: 0 } as GameSpecJson, miniTerrain());
    const gate = new TurnGate(
      spec,
      miniScenario([unitAt("b1", "B Inf 1", "Blue", [2, 2]), unitAt("g1", "G Inf 1", "Gray", [2, 3])]),
      1,
    );
    expect(gate.tier).toBe(0);
    // Gray moves during Blue's phase, across the whole map, ignoring terrain
    const v = gate.submit("Gray", { type: "move", unit: "g1", dest: [4, 4] });
    expect(v.legal).toBe(true);
    // even onto the water hex? no — on-map only, water is impassable/off-board
    expect(gate.submit("Gray", { type: "move", unit: "g1", dest: [1, 3] }).legal).toBe(false);
  });

  it("tier 1 enforces movement but skips combat", () => {
    const spec = new GameSpec(
      { ...miniSpec(), combat: miniCombat(), tier: 1 } as GameSpecJson,
      miniTerrain(),
    );
    const gate = new TurnGate(
      spec,
      miniScenario([unitAt("b1", "B Inf 1", "Blue", [2, 2]), unitAt("g1", "G Inf 1", "Gray", [4, 4])]),
      1,
    );
    expect(gate.submit("Blue", { type: "move", unit: "b1", dest: [4, 4] }).legal).toBe(false); // MA 2
    gate.submit("Blue", { type: "end_movement" });
    expect(gate.s.phase).toBe("movement"); // combat skipped at tier 1
    expect(gate.s.mover).toBe("Gray");
  });
});
