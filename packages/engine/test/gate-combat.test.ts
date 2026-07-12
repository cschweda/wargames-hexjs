import { describe, expect, it } from "vitest";
import { TurnGate } from "../src/gate.ts";
import { GameSpec } from "../src/spec.ts";
import { crtLookup, oddsColumn, printedStrength } from "../src/combat.ts";
import { miniCombat, miniScenario, miniSpec, miniTerrain } from "./fixture.ts";
import { combatSpec, firstDie, resolveAllPending, seedFor } from "./helpers.ts";
import type { GameSpecJson, ScenarioJson } from "../src/types.ts";

function duel(seed: number, scenario?: ScenarioJson) {
  const spec = combatSpec();
  const scn =
    scenario ??
    miniScenario([
      { id: "b1", slot: "B Inf 1", side: "Blue", hex: [2, 2] },
      { id: "g1", slot: "G Inf 1", side: "Gray", hex: [3, 3] },
    ]);
  const gate = new TurnGate(spec, scn, seed);
  return { spec, scn, gate };
}

describe("TurnGate segments", () => {
  it("runs movement -> combat per side, then the next turn", () => {
    const { gate } = duel(1);
    expect(gate.s.phase).toBe("movement");
    expect(gate.s.mover).toBe("Blue");
    expect(gate.submit("Blue", { type: "end_movement" }).legal).toBe(true);
    expect(gate.s.phase).toBe("combat");
    expect(gate.s.mover).toBe("Blue");
  });

  it("rejects end_combat while mandatory combat is unresolved, with citations", () => {
    const { gate } = duel(1);
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "end_combat" });
    expect(v.legal).toBe(false);
    expect(v.reasons[0]).toContain("[7.11]");
    expect(gate.mandatoryTargets().map((u) => u.name)).toEqual(["G Inf 1"]);
  });

  it("accepts end_combat once the mandate is satisfied", () => {
    const { gate } = duel(1);
    gate.submit("Blue", { type: "end_movement" });
    expect(gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1"] }).legal).toBe(true);
    resolveAllPending(gate);
    const v = gate.submit("Blue", { type: "end_combat" });
    expect(v.legal).toBe(true);
    expect(gate.s.mover).toBe("Gray");
    expect(gate.s.phase).toBe("movement");
  });
});

describe("attack validation", () => {
  it("rejects attacks out of contact and across non-crossing creeks", () => {
    const spec = combatSpec();
    const gate = new TurnGate(
      spec,
      miniScenario([
        { id: "b1", slot: "B Inf 1", side: "Blue", hex: [2, 2] },
        { id: "gFar", slot: "G Inf 1", side: "Gray", hex: [4, 4] },
        { id: "gCreek", slot: "G Inf 2", side: "Gray", hex: [1, 2] },
      ]),
      1,
    );
    gate.submit("Blue", { type: "end_movement" });
    expect(gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["gFar"] }).reasons[0]).toContain("not in contact");
    const creek = gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["gCreek"] });
    expect(creek.legal).toBe(false);
    expect(creek.reasons[0]).toContain("[6.6]");
  });

  it("requires a defending stack to be attacked whole", () => {
    const spec = combatSpec();
    const gate = new TurnGate(
      spec,
      miniScenario([
        { id: "b1", slot: "B Inf 1", side: "Blue", hex: [2, 2] },
        { id: "g1", slot: "G Inf 1", side: "Gray", hex: [3, 3] },
        { id: "g2", slot: "G Inf 2", side: "Gray", hex: [3, 3] },
      ]),
      1,
    );
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1"] });
    expect(v.legal).toBe(false);
    expect(v.reasons[0]).toContain("[7.21]");
    expect(gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1", "g2"] }).legal).toBe(true);
  });

  it("lets each unit attack once and each defender be attacked once", () => {
    const { gate } = duel(1);
    gate.submit("Blue", { type: "end_movement" });
    gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1"] });
    resolveAllPending(gate);
    const again = gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1"] });
    expect(again.legal).toBe(false);
    expect(again.reasons.join(" ")).toMatch(/\[7\.14\]|no such unit/);
  });
});

describe("combat resolution", () => {
  it("resolves deterministically from the seeded stream and matches the CRT", () => {
    const seed = 11;
    const { gate } = duel(seed);
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1"] });
    expect(v.legal).toBe(true);
    const die = firstDie(seed);
    const cfg = miniCombat();
    const { key, index } = oddsColumn(4, 3, cfg);
    expect(key).toBe("1-1");
    expect(v.combat!.odds).toBe("1-1");
    expect(v.combat!.die).toBe(die);
    expect(v.combat!.result).toBe(crtLookup(cfg, index, die));
    expect(v.combat!.defMult).toBe(1);
  });

  it("doubles the defender when the attack crosses a bridge", () => {
    const spec = combatSpec();
    const gate = new TurnGate(
      spec,
      miniScenario([
        { id: "b2", slot: "B Inf 2", side: "Blue", hex: [3, 2] },
        { id: "g1", slot: "G Inf 1", side: "Gray", hex: [3, 3] },
      ]),
      1,
    );
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "attack", attackers: ["b2"], defenders: ["g1"] });
    expect(v.combat!.defMult).toBe(2);
    expect(v.combat!.odds).toBe("1-2");
  });

  it("on Dr: the DEFENDER chooses the retreat hex, then the attacker may advance", () => {
    const seed = seedFor([1, 2, 3]); // 1-1 column -> Dr
    const { spec, gate } = duel(seed);
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1"] });
    expect(v.combat!.result).toBe("Dr");

    const d = gate.pendingDecision();
    expect(d?.kind).toBe("retreat");
    if (d?.kind !== "retreat") throw new Error("expected retreat");
    expect(d.retreat.side).toBe("Gray");
    expect(d.retreat.open.length).toBeGreaterThan(1);
    // wrong side may not answer; other combat is barred meanwhile
    expect(gate.submit("Blue", { type: "retreat_to", unit: "g1", dest: spec.grid.parseHexnum(d.retreat.open[0]!) }).legal).toBe(false);
    expect(gate.submit("Blue", { type: "end_combat" }).reasons[0]).toContain("pending");
    // defender picks the SECOND option — a real choice
    const pick = d.retreat.open[1]!;
    expect(gate.submit("Gray", { type: "retreat_to", unit: "g1", dest: spec.grid.parseHexnum(pick) }).legal).toBe(true);
    expect(spec.hexKey(gate.unit("g1")!.col, gate.unit("g1")!.row)).toBe(pick);
    // retreat resolved -> the attacker's advance offer promotes
    const adv = gate.pendingDecision();
    expect(adv?.kind).toBe("advance");
    if (adv?.kind !== "advance") throw new Error("expected advance");
    expect(adv.advance.side).toBe("Blue");
    expect(gate.submit("Blue", { type: "advance", unit: "b1" }).legal).toBe(true);
    expect([gate.unit("b1")!.col, gate.unit("b1")!.row]).toEqual([3, 3]);
    const reAttack = gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1"] });
    expect(reAttack.legal).toBe(false); // advanced unit may not attack [7.75]
  });

  it("on Ar: the attackers retreat and the DEFENDER gets the advance option", () => {
    const seed = seedFor([4, 5, 6]); // 1-1 column -> Ar
    const { gate } = duel(seed);
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1"] });
    expect(v.combat!.result).toBe("Ar");
    // b1's only ZOC-free retreat is (2,1): auto-resolved, logged as an event
    expect([gate.unit("b1")!.col, gate.unit("b1")!.row]).toEqual([2, 1]);
    expect(gate.log.some((e) => e.event === "auto" && e.note?.includes("[7.71]"))).toBe(true);
    // the vacated attacker hex offers the DEFENDER the advance [7.75]
    const d = gate.pendingDecision();
    expect(d?.kind).toBe("advance");
    if (d?.kind !== "advance") throw new Error("expected advance");
    expect(d.advance.side).toBe("Gray");
    expect(gate.submit("Gray", { type: "advance", unit: "g1" }).legal).toBe(true);
    expect([gate.unit("g1")!.col, gate.unit("g1")!.row]).toEqual([2, 2]);
  });

  it("eliminates and tallies combat strength points", () => {
    const seed = seedFor([1, 2, 3]); // 6-1 -> De
    const spec = combatSpec();
    const gate = new TurnGate(
      spec,
      miniScenario([
        { id: "b1", slot: "B Inf 1", side: "Blue", hex: [2, 2] },
        { id: "b2", slot: "B Inf 2", side: "Blue", hex: [2, 3] },
        { id: "b3", slot: "B Inf 3", side: "Blue", hex: [3, 2] },
        { id: "b4", slot: "B Inf 4", side: "Blue", hex: [3, 4] },
        { id: "b5", slot: "B Inf 5", side: "Blue", hex: [4, 3] },
        { id: "g1", slot: "G Inf 1", side: "Gray", hex: [3, 3] },
      ]),
      seed,
    );
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", {
      type: "attack",
      attackers: ["b1", "b2", "b3", "b4", "b5"],
      defenders: ["g1"],
    });
    expect(v.combat!.odds).toBe("6-1");
    expect(v.combat!.result).toBe("De");
    expect(gate.unit("g1")).toBeUndefined();
    expect(gate.s.dead).toContain("g1");
    expect(gate.s.cspEliminated.Blue).toBe(printedStrength({ att: 3, dfn: 3 }));
  });

  it("train units may never attack", () => {
    const spec = combatSpec();
    const gate = new TurnGate(
      spec,
      miniScenario([
        { id: "t1", slot: "B Train", side: "Blue", hex: [2, 2] },
        { id: "g1", slot: "G Inf 1", side: "Gray", hex: [3, 3] },
      ]),
      1,
    );
    gate.submit("Blue", { type: "end_movement" });
    const v = gate.submit("Blue", { type: "attack", attackers: ["t1"], defenders: ["g1"] });
    expect(v.legal).toBe(false);
    expect(v.reasons[0]).toContain("[18.11]");
  });
});

describe("night turns", () => {
  const nightSpec = (): GameSpec =>
    new GameSpec(
      {
        ...miniSpec({ night: { turns: [1], cite: "[10.1] no combat; [10.2] no entering EZOC" } }),
        combat: miniCombat(),
      } as GameSpecJson,
      miniTerrain(),
    );

  it("skips the combat phase entirely", () => {
    const gate = new TurnGate(
      nightSpec(),
      miniScenario([
        { id: "b1", slot: "B Inf 1", side: "Blue", hex: [2, 2] },
        { id: "g1", slot: "G Inf 1", side: "Gray", hex: [3, 3] },
      ]),
      1,
    );
    gate.submit("Blue", { type: "end_movement" });
    expect(gate.s.phase).toBe("movement");
    expect(gate.s.mover).toBe("Gray");
  });

  it("bars entering an enemy ZOC by movement at night", () => {
    const gate = new TurnGate(
      nightSpec(),
      miniScenario([
        { id: "b1", slot: "B Inf 1", side: "Blue", hex: [0, 0] },
        { id: "g1", slot: "G Inf 1", side: "Gray", hex: [0, 3] },
      ]),
      1,
    );
    const dests = gate.destinations("b1");
    const ezoc = gate.spec.zocHexes(gate.board(), "Gray");
    for (const key of dests.keys()) expect(ezoc.has(key)).toBe(false);
  });
});

describe("replay with combat and decisions", () => {
  it("reproduces verdicts, dice, decisions and hashes; detects tampered dice", () => {
    const seed = 7;
    const { spec, scn, gate } = duel(seed);
    gate.submit("Blue", { type: "end_movement" });
    gate.submit("Blue", { type: "attack", attackers: ["b1"], defenders: ["g1"] });
    resolveAllPending(gate);
    gate.submit("Blue", { type: "end_combat" });
    gate.submit("Gray", { type: "end_movement" });
    resolveAllPending(gate);

    const replayed = TurnGate.replay(spec, scn, gate.log);
    expect(replayed.stateHash()).toBe(gate.stateHash());

    const tampered = gate.log.map((e) => ({
      ...e,
      verdict: e.verdict
        ? { ...e.verdict, combat: e.verdict.combat ? { ...e.verdict.combat } : undefined }
        : undefined,
    }));
    const combatEntry = tampered.find((e) => e.verdict?.combat);
    combatEntry!.verdict!.combat!.die = (combatEntry!.verdict!.combat!.die % 6) + 1;
    expect(() => TurnGate.replay(spec, scn, tampered)).toThrow(/diverged/);
  });
});
