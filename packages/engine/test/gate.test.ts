import { describe, expect, it } from "vitest";
import { GameSpec } from "../src/spec.ts";
import { MovementGate } from "../src/gate.ts";
import { miniScenario, miniSpec, miniTerrain } from "./fixture.ts";

function newGame() {
  const spec = new GameSpec(miniSpec(), miniTerrain());
  const scenario = miniScenario([
    { id: "b1", slot: "B Inf 1", side: "Blue", hex: [2, 2] },
    { id: "b2", slot: "B Inf 2", side: "Blue", hex: [0, 0] },
    { id: "g1", slot: "G Inf 1", side: "Gray", hex: [4, 4] },
  ]);
  return { spec, scenario, gate: new MovementGate(spec, scenario, 42) };
}

describe("MovementGate", () => {
  it("initializes units from the scenario with spec stats", () => {
    const { gate } = newGame();
    const u = gate.unit("b1")!;
    expect([u.att, u.dfn, u.ma]).toEqual([4, 4, 2]);
    expect(gate.log[0]!.event).toBe("init");
  });

  it("accepts a legal move, applies it, and reports the MP cost", () => {
    const { gate } = newGame();
    const v = gate.submit("Blue", { type: "move", unit: "b1", dest: [2, 3] });
    expect(v.legal).toBe(true);
    expect(v.cost).toBe(1); // road override
    expect(gate.unit("b1")!.row).toBe(3);
  });

  it("rejects out-of-turn, foreign, repeated and unreachable moves with reasons", () => {
    const { gate } = newGame();
    expect(gate.submit("Gray", { type: "move", unit: "g1", dest: [4, 3] }).legal).toBe(false);
    expect(gate.submit("Blue", { type: "move", unit: "g1", dest: [4, 3] }).reasons[0]).toMatch(
      /belongs to Gray/,
    );
    expect(gate.submit("Blue", { type: "move", unit: "b1", dest: [0, 4] }).reasons[0]).toMatch(
      /not a legal destination/,
    );
    gate.submit("Blue", { type: "move", unit: "b1", dest: [2, 3] });
    expect(gate.submit("Blue", { type: "move", unit: "b1", dest: [2, 4] }).reasons[0]).toMatch(
      /already moved/,
    );
  });

  it("cites the spec's own rule text when a unit is ZOC-locked", () => {
    const spec = new GameSpec(miniSpec(), miniTerrain());
    const scenario = miniScenario([
      { id: "b1", slot: "B Inf 1", side: "Blue", hex: [3, 3] },
      { id: "g1", slot: "G Inf 1", side: "Gray", hex: [4, 3] },
    ]);
    const gate = new MovementGate(spec, scenario, 1);
    const v = gate.submit("Blue", { type: "move", unit: "b1", dest: [2, 3] });
    expect(v.legal).toBe(false);
    expect(v.reasons[0]).toContain("[6.0]");
  });

  it("runs the two-sided turn flow", () => {
    const { gate } = newGame();
    expect(gate.s.mover).toBe("Blue");
    gate.submit("Blue", { type: "end_movement" });
    expect(gate.s.mover).toBe("Gray");
    gate.submit("Gray", { type: "end_movement" });
    expect(gate.s.turn).toBe(2);
    expect(gate.s.moved).toEqual({});
    gate.submit("Blue", { type: "end_movement" });
    gate.submit("Gray", { type: "end_movement" });
    expect(gate.s.over).toBe(true);
  });

  it("logs every proposal including rejections", () => {
    const { gate } = newGame();
    gate.submit("Blue", { type: "move", unit: "b1", dest: [2, 3] }); // legal
    gate.submit("Blue", { type: "move", unit: "b1", dest: [2, 4] }); // rejected
    const actions = gate.log.filter((e) => e.action);
    expect(actions).toHaveLength(2);
    expect(actions[1]!.verdict!.legal).toBe(false);
  });

  it("replays a log byte-exact and detects tampering", () => {
    const { spec, scenario, gate } = newGame();
    gate.submit("Blue", { type: "move", unit: "b1", dest: [2, 3] });
    gate.submit("Blue", { type: "move", unit: "b2", dest: [0, 1] });
    gate.submit("Blue", { type: "end_movement" });
    gate.submit("Gray", { type: "move", unit: "g1", dest: [4, 3] });
    gate.submit("Gray", { type: "end_movement" });

    const replayed = MovementGate.replay(spec, scenario, gate.log);
    expect(replayed.stateHash()).toBe(gate.stateHash());

    const tampered = gate.log.map((e) => ({ ...e }));
    // teleport: claim the unit moved somewhere the gate never approved
    tampered[1]!.action = { type: "move", unit: "b1", dest: [0, 4] };
    expect(() => MovementGate.replay(spec, scenario, tampered)).toThrow(/diverged/);
  });

  it("rolls dice from the seeded stream deterministically", () => {
    const { gate } = newGame();
    const a = gate.roll(3);
    const { gate: fresh } = newGame();
    expect(fresh.roll(3)).toEqual(a);
    expect(gate.s.rngCalls).toBe(3);
  });
});
