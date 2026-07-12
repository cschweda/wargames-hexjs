# Wargame system scaffold — design

**Date:** 2026-07-12
**Status:** Approved (design presented conversationally and approved by user: "yes -- please scaffold"). This document records that approved design plus the flexibility requirements added in the same message.

## Goal

A clean-room digital wargaming system in Node/JavaScript for playing classic hex-and-counter wargames entirely on screen. Architecture is modeled on (not copied from) the MIT-licensed `vsav-engine` reference (flattened dump in `docs/`): game-as-JSON-data, one legality gate, deterministic replayable state. This scaffold delivers the monorepo skeleton plus one working proof-of-life: SPI's *Blue & Gray: Chickamauga* terrain + counters rendered on a canvas board with engine-computed legal moves.

**Flexibility requirement (user):** the app must make adding new games as cheap as possible, including bootstrapping from a downloaded VASSAL module. Data formats are the stable contract; the engine reads only specs, never game-specific code paths.

## Non-goals (this scaffold)

- No combat resolution, no AI, no multiplayer transport (architecture leaves room; nothing built).
- No map artwork (dump contains none) — the board renders terrain data directly; module art arrives via ingest later.
- No VASSAL `.vsav` save interop (trivial to add later; not needed for a self-contained app).

## Architecture

Three layers, strictly separated:

1. **`packages/engine` — pure TypeScript, no Vue/DOM/Nuxt imports.** Hex grid math (flat/pointy, staggered, VASSAL-compatible parameters), game-spec types, terrain + hexside movement costs (prohibit/override/add/cap rules with `unless` features), ZOC, Dijkstra legal destinations, seeded replayable RNG, SHA-256 state hashing, append-only event log, and a movement legality gate (`propose`/`submit` returning verdicts with cited reasons). Runs identically in browser (solo/hot-seat) and Node (tests, future authoritative server).
2. **`apps/web` — Nuxt 4.4.x + @nuxt/ui v4.** `GameBoard.client.vue` (client-only canvas: terrain hexes, hexside features, counters, pan/zoom, select → legal-move highlights with MP costs, click-to-move through the gate). Nuxt UI chrome: topbar, unit inspector, terrain legend, toasts for rejected proposals. Game JSON fetched at runtime from `/games/<slug>/…` (never inlined in SSR payload).
3. **`tools/` — Node CLIs.** `extract-games-from-dump.mjs` (slices game JSON out of the reference dump); `ingest/` (VASSAL `.vmod` → `game.json` skeleton: unzip, parse buildFile XML for HexGrid/SquareGrid/RegionGrid + PlayerRoster + PredefinedSetups + PieceSlots + charts, emit honest ingest report; ported semantics from the reference `engine/ingest.py`, tested against a synthetic fixture module).

Canonical game data lives in root `games/<slug>/` (mirrors the reference repo), served to the app via Nitro `publicAssets`.

## Data formats (the contract)

Adopted unchanged from the reference so its encoded games can be reused: `game.json` (grid geometry, sides + detect tokens, stat patterns, movement config incl. terrain MP, hexside rules, ZOC flags, stacking), `terrain.json` (`hexes: {hexnum: {t}}`, `sides: {"AAAA|BBBB": {feature: value}}`), `scenario_*.json` (units, arrivals, turns, victory). TypeScript types formalize them.

## New-game pipeline (answers "what beyond a module?")

A VASSAL module supplies components (map art, grid geometry, counters, setups, chart images) → **Tier 0 free play, largely automatic via ingest**. Rules semantics are *not* machine-readable: terrain-per-hex, unit stats, movement/ZOC/stacking rules, CRT tables, scenarios, and victory conditions must be authored (from the rulebook, often bundled in the module as scans) into the JSON formats — that's Tier 1/2 encoding work, validated before enforcement. The scaffold's README documents this ladder.

## Testing

Vitest in `packages/engine` (grid round-trips + hexnum naming, move-cost rule table, ZOC, legal-destination fixtures, RNG determinism, log hash/replay, gate verdicts) and `tools/ingest` (synthetic `.vmod` fixture). Real-data smoke tests against extracted Blue & Gray JSON. End-to-end: dev server boots, board renders, screenshot captured.

## Risks / decisions

- **pnpm workspaces** (pnpm 10 present). Engine consumed as source TS (`main: src/index.ts`) — Vite/Nitro transpile workspace deps; verified by the e2e check.
- Canvas 2D (no Pixi dep) for proof-of-life; Pixi is the documented upgrade path if sprite counts demand it.
- Hex polygon radius derived from grid spacing (printed maps are slightly irregular; cosmetic only).
- Versions pinned from registry today: nuxt 4.4.8, @nuxt/ui 4.9.0, vitest 4.1.10, node 22.
