import { describe, expect, it } from "vitest";
import { SeededRng } from "../src/rng.ts";
import { canonicalJson, sha256Hex, stateHash } from "../src/hash.ts";

describe("SeededRng", () => {
  it("is deterministic per seed", () => {
    const a = new SeededRng(42).roll(20);
    const b = new SeededRng(42).roll(20);
    expect(a).toEqual(b);
    expect(new SeededRng(43).roll(20)).not.toEqual(a);
    for (const d of a) {
      expect(d).toBeGreaterThanOrEqual(1);
      expect(d).toBeLessThanOrEqual(6);
    }
  });

  it("resumes a stream from (seed, calls)", () => {
    const full = new SeededRng(7);
    full.roll(5);
    const tail = full.roll(5);
    const resumed = new SeededRng(7, 5);
    expect(resumed.roll(5)).toEqual(tail);
    expect(resumed.calls).toBe(10);
  });
});

describe("sha256 / canonical JSON / state hash", () => {
  it("matches the FIPS test vector", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("canonicalizes independent of key order", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(
      canonicalJson({ a: [2, { c: 4, d: 3 }], b: 1 }),
    );
    expect(stateHash({ x: 1, y: 2 })).toBe(stateHash({ y: 2, x: 1 }));
    expect(stateHash({ x: 1 })).not.toBe(stateHash({ x: 2 }));
    expect(stateHash({ x: 1 })).toHaveLength(16);
  });
});
