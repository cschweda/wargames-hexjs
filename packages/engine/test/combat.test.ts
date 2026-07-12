import { describe, expect, it } from "vitest";
import { GameSpec } from "../src/spec.ts";
import {
  crtLookup,
  defenseMultiplier,
  exchangeLosses,
  inContact,
  oddsColumn,
  pickRetreatHex,
} from "../src/combat.ts";
import { miniCombat, miniSpec, miniTerrain } from "./fixture.ts";
import type { BoardUnit } from "../src/types.ts";

const cfg = miniCombat();
const spec = () => new GameSpec(miniSpec(), miniTerrain());
const unit = (id: string, name: string, side: string, col: number, row: number): BoardUnit => ({
  id,
  name,
  side,
  col,
  row,
});

describe("oddsColumn", () => {
  it("rounds down in the defender's favor", () => {
    expect(oddsColumn(13, 4, cfg).key).toBe("3-1"); // the printed example
    expect(oddsColumn(4, 13, cfg).key).toBe("1-4");
    expect(oddsColumn(6, 6, cfg).key).toBe("1-1");
    expect(oddsColumn(11, 6, cfg).key).toBe("1-1");
    expect(oddsColumn(12, 6, cfg).key).toBe("2-1");
    expect(oddsColumn(7, 8, cfg).key).toBe("1-2");
  });
  it("clamps to the printed CRT extremes (both still roll)", () => {
    expect(oddsColumn(100, 2, cfg).key).toBe("6-1");
    expect(oddsColumn(1, 30, cfg).key).toBe("1-5");
  });
});

describe("crtLookup — cells cross-checked against the transcription", () => {
  const col = (k: string) => cfg.crt.columns.indexOf(k);
  it("matches known cells", () => {
    expect(crtLookup(cfg, col("3-1"), 5)).toBe("Dr");
    expect(crtLookup(cfg, col("6-1"), 1)).toBe("De");
    expect(crtLookup(cfg, col("6-1"), 6)).toBe("Ex");
    expect(crtLookup(cfg, col("1-5"), 1)).toBe("Ar");
    expect(crtLookup(cfg, col("1-5"), 4)).toBe("Ae");
    expect(crtLookup(cfg, col("1-1"), 3)).toBe("Dr");
    expect(crtLookup(cfg, col("1-1"), 4)).toBe("Ar");
  });
  it("has 60 cells with only the five result codes", () => {
    const codes = new Set<string>();
    let cells = 0;
    for (const row of Object.values(cfg.crt.rows)) {
      for (const c of row) {
        codes.add(c);
        cells++;
      }
    }
    expect(cells).toBe(60);
    expect([...codes].sort()).toEqual(["Ae", "Ar", "De", "Dr", "Ex"]);
  });
});

describe("defenseMultiplier", () => {
  const s = spec();
  it("doubles the defender in listed terrain", () => {
    const d = [unit("g", "G Inf 1", "Gray", 2, 1)]; // forest
    const a = [unit("b", "B Inf 1", "Blue", 2, 2)];
    expect(defenseMultiplier(s, cfg, d, a).mult).toBe(2);
  });
  it("doubles when ALL attackers cross bridge/ford hexsides, not otherwise", () => {
    const d = [unit("g", "G Inf 1", "Gray", 3, 3)]; // clear hex
    const overBridge = [unit("b2", "B Inf 2", "Blue", 3, 2)];
    expect(defenseMultiplier(s, cfg, d, overBridge).mult).toBe(2);
    const mixed = [unit("b2", "B Inf 2", "Blue", 3, 2), unit("b1", "B Inf 1", "Blue", 2, 2)];
    expect(defenseMultiplier(s, cfg, d, mixed).mult).toBe(1); // b1 crosses a plain crossing
  });
  it("never stacks the two benefits", () => {
    const d = [unit("g", "G Inf 1", "Gray", 2, 1)]; // forest
    const a = [unit("b", "B Inf 1", "Blue", 2, 2)]; // trail hexside, not bridge
    expect(defenseMultiplier(s, cfg, d, a).mult).toBe(2);
  });
});

describe("contact", () => {
  const s = spec();
  it("denies contact across a non-crossing creek hexside", () => {
    expect(inContact(s, [2, 2], [1, 2])).toBe(false); // creek, no crossing
    expect(inContact(s, [2, 2], [3, 3])).toBe(true); // creek + crossing
    expect(inContact(s, [2, 2], [2, 3])).toBe(true); // plain road
    expect(inContact(s, [2, 2], [4, 2])).toBe(false); // not adjacent at all
  });
});

describe("exchangeLosses", () => {
  it("removes weakest-first until the defenders' printed total is matched", () => {
    const units = [
      { id: "a", att: 4, dfn: 4 },
      { id: "b", att: 2, dfn: 2 },
      { id: "c", att: 3, dfn: 3 },
    ];
    expect(exchangeLosses(units, 5).map((u) => u.id)).toEqual(["b", "c"]);
    expect(exchangeLosses(units, 6).map((u) => u.id)).toEqual(["b", "c", "a"]);
    expect(exchangeLosses(units, 2).map((u) => u.id)).toEqual(["b"]);
  });
});

describe("pickRetreatHex", () => {
  it("retreats to the lowest-numbered open hex, never into enemy ZOC", () => {
    const s = spec();
    const me = unit("g", "G Inf 1", "Gray", 2, 3);
    const foe = unit("b", "B Inf 1", "Blue", 2, 2); // exerts ZOC around (2,2)
    const to = pickRetreatHex(s, me, [me, foe]);
    expect(to).not.toBeNull();
    const key = s.hexKey(to![0], to![1]);
    expect(s.zocHexes([foe], "Blue").has(key)).toBe(false);
  });
  it("returns null when surrounded (unit is eliminated)", () => {
    const s = spec();
    const me = unit("g", "G Inf 1", "Gray", 2, 2);
    // enemies on every side: their ZOCs blanket all six neighbors
    const foes = [
      unit("b1", "B Inf 1", "Blue", 2, 1),
      unit("b2", "B Inf 2", "Blue", 2, 3),
      unit("b3", "B Inf 3", "Blue", 3, 2),
      unit("b4", "B Inf 4", "Blue", 1, 2),
    ];
    expect(pickRetreatHex(s, me, [me, ...foes])).toBeNull();
  });
});
