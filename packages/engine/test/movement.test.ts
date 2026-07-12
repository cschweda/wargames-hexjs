import { describe, expect, it } from "vitest";
import { GameSpec } from "../src/spec.ts";
import { legalDestinations } from "../src/movement.ts";
import { miniSpec, miniTerrain } from "./fixture.ts";
import type { BoardUnit } from "../src/types.ts";

const unit = (id: string, name: string, side: string, col: number, row: number): BoardUnit => ({
  id,
  name,
  side,
  col,
  row,
});

const spec = () => new GameSpec(miniSpec(), miniTerrain());

describe("moveCost hexside rules", () => {
  const s = spec();
  it("charges destination terrain by default", () => {
    expect(s.moveCost([2, 2], [2, 3])).toBe(1); // road override beats forest 3
    expect(s.moveCost([2, 3], [2, 4])).toBe(1); // plain clear
  });
  it("prohibits creek hexsides unless a crossing feature is present", () => {
    expect(s.moveCost([2, 2], [1, 2])).toBeNull();
    expect(s.moveCost([2, 2], [3, 3])).toBe(1); // creek + crossing
    expect(s.hexsideProhibited([2, 2], [1, 2])).toBe(true);
    expect(s.hexsideProhibited([2, 2], [3, 3])).toBe(false);
  });
  it("caps terrain cost through trail hexsides", () => {
    expect(s.moveCost([2, 2], [2, 1])).toBe(2); // forest 3 capped to 2
  });
  it("adds ford surcharge on top of terrain", () => {
    expect(s.moveCost([2, 2], [3, 2])).toBe(2); // clear 1 + ford 1
  });
  it("returns null into impassable terrain", () => {
    expect(s.moveCost([2, 3], [1, 3])).toBeNull(); // water
  });
});

describe("legalDestinations", () => {
  it("applies terrain, rules and budget from a clear board", () => {
    const s = spec();
    const me = unit("1", "B Inf 1", "Blue", 2, 2);
    const dests = legalDestinations(s, me, 2, [me]);
    expect(dests.get("0203")?.cost).toBe(1); // road
    expect(dests.get("0201")?.cost).toBe(2); // trail cap
    expect(dests.get("0302")?.cost).toBe(2); // ford add
    expect(dests.get("0303")?.cost).toBe(1); // crossing
    expect(dests.has("0102")).toBe(false); // creek prohibited, too far around
    expect(dests.has("0103")).toBe(false); // water
    expect(dests.has("0202")).toBe(false); // start hex is not a destination
    for (const d of dests.values()) expect(d.cost).toBeLessThanOrEqual(2);
  });

  it("blocks enemy-occupied hexes and pathing through them", () => {
    const s = spec();
    const me = unit("1", "B Inf 1", "Blue", 2, 2);
    const foe = unit("2", "G Inf 1", "Gray", 2, 3);
    const dests = legalDestinations(s, me, 2, [me, foe]);
    expect(dests.has("0203")).toBe(false);
  });

  it("stops movement on entering enemy ZOC", () => {
    const s = spec();
    const me = unit("1", "B Inf 1", "Blue", 2, 2);
    const foe = unit("2", "G Inf 1", "Gray", 4, 3);
    const dests = legalDestinations(s, me, 2, [me, foe]);
    // (3,3) is adjacent to the foe -> in ZOC: enterable at cost 1, never exited
    expect(dests.get("0303")?.cost).toBe(1);
    // (4,2) is only reachable THROUGH the ZOC hex (3,3) within budget 2
    expect(dests.has("0402")).toBe(false);
  });

  it("locks units that start in enemy ZOC", () => {
    const s = spec();
    const me = unit("1", "B Inf 1", "Blue", 3, 3);
    const foe = unit("2", "G Inf 1", "Gray", 4, 3);
    expect(legalDestinations(s, me, 2, [me, foe]).size).toBe(0);
  });

  it("exempts spec-declared classes from exerting ZOC", () => {
    const s = spec();
    const me = unit("1", "B Inf 1", "Blue", 3, 3);
    const train = unit("2", "B Train", "Gray", 4, 3); // Gray-side train unit
    // wrong name for detection, but class comes from the name list: exempt
    const dests = legalDestinations(s, me, 2, [me, train]);
    expect(dests.size).toBeGreaterThan(0); // not locked: trains exert no ZOC
  });

  it("forbids ending on friendlies without a stacking spec, allows with one", () => {
    const noStack = spec();
    const me = unit("1", "B Inf 1", "Blue", 2, 2);
    const friend = unit("2", "B Inf 2", "Blue", 2, 3);
    expect(legalDestinations(noStack, me, 2, [me, friend]).has("0203")).toBe(false);

    const stacked = new GameSpec(miniSpec({ stacking: { max: 2 } }), miniTerrain());
    expect(legalDestinations(stacked, me, 2, [me, friend]).get("0203")?.cost).toBe(1);
  });

  it("paths through friendly-occupied hexes", () => {
    const s = spec();
    const me = unit("1", "B Inf 1", "Blue", 2, 2);
    const friend = unit("2", "B Inf 2", "Blue", 2, 3);
    const dests = legalDestinations(s, me, 2, [me, friend]);
    expect(dests.get("0204")?.cost).toBe(2); // via the friend's hex
  });
});
