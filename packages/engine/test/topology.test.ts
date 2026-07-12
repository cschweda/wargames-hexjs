import { describe, expect, it } from "vitest";
import { GraphBoard, SquareGrid } from "../src/topology.ts";
import type { GraphBoardConfig } from "../src/topology.ts";

const FOUR = { dx: 63.4, dy: 47.8, x0: 12, y0: 30 };
const EIGHT = { ...FOUR, diagonals: true };

describe("SquareGrid", () => {
  it("round-trips cell -> pixel -> cell (4-way)", () => {
    const g = new SquareGrid(FOUR);
    for (let c = 0; c <= 20; c++) {
      for (let r = 0; r <= 20; r++) {
        const [x, y] = g.cellToPixel(c, r);
        expect(g.pixelToCell(x, y)).toEqual([c, r]);
      }
    }
  });

  it("round-trips cell -> pixel -> cell (8-way)", () => {
    const g = new SquareGrid(EIGHT);
    for (let c = 0; c <= 20; c++) {
      for (let r = 0; r <= 20; r++) {
        const [x, y] = g.cellToPixel(c, r);
        expect(g.pixelToCell(x, y)).toEqual([c, r]);
      }
    }
  });

  it("produces 4 distinct, symmetric orthogonal neighbors", () => {
    const g = new SquareGrid(FOUR);
    for (let c = 2; c <= 6; c++) {
      for (let r = 2; r <= 6; r++) {
        const nbs = g.neighbors(c, r);
        expect(nbs.length).toBe(4);
        expect(new Set(nbs.map(([a, b]) => `${a},${b}`)).size).toBe(4);
        for (const [nc, nr] of nbs) {
          const back = g.neighbors(nc, nr).map(([a, b]) => `${a},${b}`);
          expect(back).toContain(`${c},${r}`);
        }
      }
    }
  });

  it("produces 8 distinct, symmetric neighbors with diagonals", () => {
    const g = new SquareGrid(EIGHT);
    for (let c = 2; c <= 6; c++) {
      for (let r = 2; r <= 6; r++) {
        const nbs = g.neighbors(c, r);
        expect(nbs.length).toBe(8);
        expect(new Set(nbs.map(([a, b]) => `${a},${b}`)).size).toBe(8);
        for (const [nc, nr] of nbs) {
          const back = g.neighbors(nc, nr).map(([a, b]) => `${a},${b}`);
          expect(back).toContain(`${c},${r}`);
        }
      }
    }
  });

  it("computes Manhattan distance without diagonals", () => {
    const g = new SquareGrid(FOUR);
    expect(g.distance([2, 2], [2, 2])).toBe(0);
    expect(g.distance([0, 0], [3, 4])).toBe(7);
    expect(g.distance([3, 4], [0, 0])).toBe(7);
    expect(g.distance([3, 3], [4, 4])).toBe(2);
    for (const nb of g.neighbors(5, 5)) {
      expect(g.distance([5, 5], nb)).toBe(1);
    }
  });

  it("computes Chebyshev distance with diagonals", () => {
    const g = new SquareGrid(EIGHT);
    expect(g.distance([2, 2], [2, 2])).toBe(0);
    expect(g.distance([0, 0], [3, 4])).toBe(4);
    expect(g.distance([3, 4], [0, 0])).toBe(4);
    expect(g.distance([3, 3], [4, 4])).toBe(1);
    for (const nb of g.neighbors(5, 5)) {
      expect(g.distance([5, 5], nb)).toBe(1);
    }
  });

  it("formats and parses zero-padded cell keys", () => {
    const g = new SquareGrid(FOUR);
    expect(g.key(10, 1)).toBe("1001");
    expect(g.parseKey("1001")).toEqual([10, 1]);
    expect(g.key(3, 12)).toBe("0312");
    expect(g.parseKey("312")).toEqual([3, 12]);
    const wide = new SquareGrid({ ...FOUR, num_digits: 3 });
    expect(wide.key(3, 12)).toBe("003012");
    expect(wide.parseKey("003012")).toEqual([3, 12]);
  });
});

// A -1- B -2- C          costs on edges; B-D is a road, C-F a sea route;
// |1    |1(road) \1(sea)  H is isolated (unreachable from everywhere).
// G -2- D -1- E -3- F
const GRAPH: GraphBoardConfig = {
  nodes: {
    A: { x: 0, y: 0, name: "Alpha" },
    B: { x: 100, y: 0 },
    C: { x: 220, y: 0 },
    D: { x: 100, y: 100 },
    E: { x: 220, y: 100 },
    F: { x: 320, y: 50 },
    G: { x: 0, y: 100 },
    H: { x: 500, y: 500 },
  },
  edges: [
    ["A", "B"],
    { a: "B", b: "C", cost: 2 },
    { a: "B", b: "D", cost: 1, type: "road" },
    ["D", "E"],
    { a: "E", b: "F", cost: 3 },
    { a: "C", b: "F", cost: 1, type: "sea" },
    ["A", "G"],
    { a: "G", b: "D", cost: 2 },
  ],
};

describe("GraphBoard", () => {
  it("normalizes both edge input shapes", () => {
    const g = new GraphBoard(GRAPH);
    expect(g.edgeBetween("A", "B")).toEqual({ a: "A", b: "B", cost: 1 });
    expect(g.edgeBetween("C", "B")).toEqual({ a: "B", b: "C", cost: 2 });
    expect(g.edgeBetween("B", "D")).toEqual({ a: "B", b: "D", cost: 1, type: "road" });
    expect(g.edgeBetween("A", "E")).toBeNull();
    expect(g.neighbors("B")).toEqual([
      { id: "A", cost: 1 },
      { id: "C", cost: 2 },
      { id: "D", cost: 1, type: "road" },
    ]);
    expect(g.neighbors("H")).toEqual([]);
  });

  it("rejects edges naming unknown nodes", () => {
    expect(
      () => new GraphBoard({ nodes: { A: { x: 0, y: 0 } }, edges: [["A", "Z"]] }),
    ).toThrow(/unknown node/);
  });

  it("finds the nearest node within a radius (nodeAt)", () => {
    const g = new GraphBoard(GRAPH);
    expect(g.nodeAt(103, 4, 10)).toBe("B"); // hit, 5px away
    expect(g.nodeAt(160, 0, 30)).toBeNull(); // miss, B and C both 60px away
    expect(g.nodeAt(110, 0, 10)).toBe("B"); // exactly on the radius: inclusive
    expect(g.nodeAt(45, 0, 60)).toBe("A"); // nearest of two candidates in range
  });

  it("computes BFS hop distance ignoring edge costs", () => {
    const g = new GraphBoard(GRAPH);
    expect(g.distance("A", "A")).toBe(0);
    expect(g.distance("A", "B")).toBe(1);
    expect(g.distance("A", "F")).toBe(3); // A-B-C-F beats A-B-D-E-F
    expect(g.distance("F", "A")).toBe(3);
    expect(g.distance("A", "H")).toBeNull(); // isolated
  });

  it("computes legal destinations by edge-cost Dijkstra", () => {
    const g = new GraphBoard(GRAPH);
    const dests = g.legalDestinations("A", 3);
    expect(dests).toEqual(
      new Map([
        ["B", 1],
        ["C", 3],
        ["D", 2], // via the B road (1+1), not via G (1+2)
        ["E", 3],
        ["G", 1],
      ]),
    );
    expect(dests.has("A")).toBe(false); // start node is not a destination
    expect(dests.has("F")).toBe(false); // cheapest route costs 4 > budget
  });

  it("routes around blocked nodes", () => {
    const g = new GraphBoard(GRAPH);
    const dests = g.legalDestinations("A", 3, { blocked: new Set(["B"]) });
    expect(dests).toEqual(
      new Map([
        ["G", 1],
        ["D", 3], // forced onto the long way via G
      ]),
    );
  });
});
