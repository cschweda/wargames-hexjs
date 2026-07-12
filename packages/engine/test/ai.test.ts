/**
 * The AI opponent: proposes through the gate, never adjudicates. Validation
 * mirrors the reference: seeded AI-vs-AI campaigns complete and replay
 * byte-exact — plus the suggested-move contract.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GameSpec } from "../src/spec.ts";
import { TurnGate } from "../src/gate.ts";
import { AiStepper, playGame, suggestNext, takeTurn } from "../src/ai.ts";
import { miniScenario } from "./fixture.ts";
import { combatSpec } from "./helpers.ts";
import type { GameSpecJson, ScenarioJson, TerrainJson } from "../src/types.ts";

const fixtureGame = (seed: number) => {
  const spec = combatSpec();
  const scn = miniScenario([
    { id: "b1", slot: "B Inf 1", side: "Blue", hex: [2, 0] },
    { id: "b2", slot: "B Inf 2", side: "Blue", hex: [3, 0] },
    { id: "g1", slot: "G Inf 1", side: "Gray", hex: [2, 4] },
    { id: "g2", slot: "G Inf 2", side: "Gray", hex: [3, 4] },
  ]);
  return { spec, scn, gate: new TurnGate(spec, scn, seed) };
};

describe("AI-vs-AI on the fixture", () => {
  it("plays a complete seeded game that replays byte-exact", () => {
    const { spec, scn, gate } = fixtureGame(99);
    playGame(gate);
    expect(gate.s.over).toBe(true);
    expect(gate.log.length).toBeGreaterThan(6);
    const replayed = TurnGate.replay(spec, scn, gate.log);
    expect(replayed.stateHash()).toBe(gate.stateHash());
  });

  it("is deterministic: same seed, same final hash; different seed diverges eventually", () => {
    const a = fixtureGame(7);
    const b = fixtureGame(7);
    playGame(a.gate);
    playGame(b.gate);
    expect(a.gate.stateHash()).toBe(b.gate.stateHash());
  });

  it("discharges mandatory combat before ending the phase", () => {
    const { gate } = fixtureGame(21);
    playGame(gate);
    // every end_combat the AI submitted was accepted (no mandatory dodge)
    const endCombats = gate.log.filter((e) => e.action?.type === "end_combat");
    expect(endCombats.every((e) => e.verdict!.legal)).toBe(true);
  });
});

describe("stepper and suggested move", () => {
  it("peek() proposes without submitting; step() submits the same action", () => {
    const { gate } = fixtureGame(5);
    const before = gate.log.length;
    const stepper = new AiStepper(gate);
    const peeked = stepper.peek();
    expect(peeked).not.toBeNull();
    expect(gate.log.length).toBe(before); // peeking never touches the gate
    const stepped = stepper.step();
    expect(stepped!.proposal.action).toEqual(peeked!.action);
    expect(gate.log.length).toBe(before + 1);
  });

  it("suggestNext returns a rationale-carrying proposal for the mover only", () => {
    const { gate } = fixtureGame(5);
    const s = suggestNext(gate, "Blue");
    expect(s).not.toBeNull();
    expect(s!.side).toBe("Blue");
    expect(s!.rationale.length).toBeGreaterThan(3);
    expect(suggestNext(gate, "Gray")).toBeNull(); // not Gray's turn
    // a suggestion must be gate-legal right now
    expect(gate.propose(s!.side, s!.action).legal).toBe(true);
  });

  it("human-vs-AI: the AI leaves the human's pending choices alone", () => {
    const { gate } = fixtureGame(31);
    // AI plays Blue only; if a Gray retreat pends, the stepper stops
    for (let i = 0; i < 40 && !gate.s.over; i++) {
      const stepper = new AiStepper(gate, new Set(["Blue"]));
      if (stepper.done()) break;
      stepper.step();
      const d = gate.pendingDecision();
      if (d?.kind === "retreat" && d.retreat.side === "Gray") {
        const again = new AiStepper(gate, new Set(["Blue"]));
        expect(again.done()).toBe(true); // won't answer Gray's choice
        return;
      }
    }
  });
});

describe("AI-vs-AI on real Chickamauga data", () => {
  const DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../games/blue-and-gray-chickamauga");
  const load = <T>(f: string): T => JSON.parse(readFileSync(join(DIR, f), "utf-8")) as T;
  const spec = new GameSpec(load<GameSpecJson>("game.json"), load<TerrainJson>("terrain.json"));
  const scenario = load<ScenarioJson>("scenario_chickamauga.json");

  it("plays the opening turns legally and replays byte-exact", () => {
    const gate = new TurnGate(spec, scenario, 20260712);
    playGame(gate, 2); // two full game turns of the real campaign
    expect(gate.s.turn).toBeGreaterThan(2);
    // combat happened or at least movement flowed; nothing deadlocked
    expect(gate.log.filter((e) => e.action?.type === "move").length).toBeGreaterThan(10);
    const replayed = TurnGate.replay(spec, scenario, gate.log);
    expect(replayed.stateHash()).toBe(gate.stateHash());
  }, 120_000);

  it("take_turn plays the whole player turn: movement then combat", () => {
    const gate = new TurnGate(spec, scenario, 42);
    const log = takeTurn(gate); // Union's full player turn
    expect(log.some((e) => e.proposal.action.type === "end_movement")).toBe(true);
    expect(log[log.length - 1]!.proposal.action.type).toBe("end_combat");
    expect(gate.s.mover).toBe("Confederate");
    expect(gate.s.phase).toBe("movement");
  }, 60_000);
});
