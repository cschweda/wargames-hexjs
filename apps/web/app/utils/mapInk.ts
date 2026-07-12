/** blend two #rrggbb colors; t=0 → a, t=1 → b (used to age trail strokes) */
export function mixHex(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const c = pa.map((v, i) => Math.round(v + (pb[i]! - v) * t));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** The map's ink palette — 1970s SPI cartography, shared by canvas + legend. */
export const INK = {
  paper: "#d9cfae",
  ink: "#4a4436",
  gridLine: "rgba(60, 50, 30, 0.20)",
  terrain: {
    clear: "#d9cfae",
    forest: "#8a9a70",
    rough: "#c3b28c",
    forest_rough: "#74845e",
    water: "#8fb0c4",
    ferry_water: "#8fb0c4",
    // desert (Afrika Korps)
    sea: "#9db8c9",
    escarpment: "#c2a077",
    fortress: "#a76f47",
    homebase: "#a393b8",
    qattara: "#cabd97",
    qattara_partial: "#d2c7a2",
  } as Record<string, string>,
  waterSide: "#8fb0c4",
  qattaraSide: "#b8a888",
  creek: "#5f89a6",
  ford: "#7fa8c4",
  bridge: "#4a3826",
  road: "#96603a",
  trail: "#96603a",
  side: {
    Union: { fill: "#3f5f8f", text: "#eef1f6" },
    Confederate: { fill: "#948a76", text: "#221d15" },
    Axis: { fill: "#3d4148", text: "#e8e4d8" },
    Allied: { fill: "#a5854a", text: "#231c0e" },
  } as Record<string, { fill: string; text: string }>,
  sideFallback: { fill: "#666", text: "#fff" },
  overprint: "#c0392b",
  legalWash: "rgba(232, 201, 90, 0.55)",
  legalInk: "#4a3a1a",
} as const;
