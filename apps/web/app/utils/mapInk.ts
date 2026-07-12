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
  } as Record<string, string>,
  creek: "#5f89a6",
  ford: "#7fa8c4",
  bridge: "#4a3826",
  road: "#96603a",
  trail: "#96603a",
  side: {
    Union: { fill: "#3f5f8f", text: "#eef1f6" },
    Confederate: { fill: "#948a76", text: "#221d15" },
  } as Record<string, { fill: string; text: string }>,
  sideFallback: { fill: "#666", text: "#fff" },
  overprint: "#c0392b",
  legalWash: "rgba(232, 201, 90, 0.55)",
  legalInk: "#4a3a1a",
} as const;
