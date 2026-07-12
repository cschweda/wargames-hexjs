/**
 * Seeded, replayable dice. The gate owns the only RNG in the system; every
 * roll advances a counted stream so any game can be re-verified from
 * (seed, calls) alone. mulberry32 core: integer ops only, identical output
 * on every JS runtime.
 */

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SeededRng {
  readonly seed: number;
  private next: () => number;
  private _calls = 0;

  constructor(seed: number, calls = 0) {
    this.seed = seed >>> 0;
    this.next = mulberry32(this.seed);
    for (let i = 0; i < calls; i++) this.next();
    this._calls = calls;
  }

  get calls(): number {
    return this._calls;
  }

  /** Roll n dice of `sides` faces; returns 1..sides each. Advances the stream. */
  roll(n: number, sides = 6): number[] {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      out.push(1 + Math.floor(this.next() * sides));
      this._calls++;
    }
    return out;
  }
}
