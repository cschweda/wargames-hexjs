# Wargame Table

A clean-room digital wargaming system in TypeScript/Node for playing classic
hex-and-counter wargames entirely on screen — maps, counters, and rules
enforcement, no physical components. The architecture follows the MIT-licensed
[vsav-engine](docs/) reference (flattened dump in `docs/`): **the game is
data, the engine is generic, and every action passes one legality gate.**

Three games ship today, all **Tier 2** (full rules enforced):
**Chickamauga** (the full 1975 rules: movement, ZOC, mandatory combat,
bombardment with line of sight, retreats/displacement, advances,
reinforcements, exits, the whole VP schedule), **Afrika Korps** (the classic
AH desert campaign: the 66-cell CRT with automatic elimination above 6-1,
attack supply within a five-hex ZOC-free trace [14.x], supply landing on the
convoy table [12.x], supply capture in all four modes [15.x], Automatic
Victory declarations [9.x], winner-routed two-hex retreats [7.6x], forced
eliminations [7.4/11.9], isolation [24.x], replacements [20.x], substitute
counters [21.x], fortress/escarpment doubling, and home-base/fortress control
victory [4.x]), and **Shiloh** (encoded from the map sheet itself: the printed
TEC/CRT matched the shared Standard Rules, terrain and hexsides machine-traced
from the scan with the bridge, fords and River Ferry hand-proofed at zoom,
strengths read off the counter art, reinforcements from the module
Turn-Record-box placements). Play solo against
the **AI opponent** — it proposes through the same legality gate and cannot
cheat — or ask it for a **suggested move** in your own seat. Save/undo/replay
are free byproducts of the append-only log.

![Solo play with a suggested move](docs/suggest-demo.png)

## Quick start

```sh
pnpm install
pnpm test        # engine + ingest suites
pnpm dev         # http://localhost:3000
```

**Movement:** click a counter → its legal moves light up with MP costs →
click a lit hex to move. **Combat:** after End movement, click an enemy
counter to target it (a stack defends whole [7.21]), toggle your adjacent
attackers, watch the odds column update (terrain/bridge doubling included),
Resolve — the gate rolls from the seeded stream and applies the CRT result
(eliminations, one-hex retreats, advance-after-combat offer). Mandatory
combat is enforced: End combat is rejected with citations while engaged
enemies remain unattacked. GT 9 is a night turn: no combat, no entering
enemy ZOC. Illegal proposals are rejected with the rule that forbids them
(toast + the log rail; rejected entries can be hidden from display — one by
one or all at once — without touching the log). `N`/`B` cycle units, `Esc`
deselects. `?new=1` on a play URL skips the resume prompt. **Watching the
AI:** `Space` pauses/resumes it, and the route toggle in the header sweeps
the last one or two player turns onto the map — dashed side-colored arrows
for moves, ✕ where units died, rings where they arrived — so you can look
away and still see what changed.

**Afrika Korps specifics:** the sidebar carries the supply game — land a
convoy at a controlled port on the supply table [12.x], pick the sustaining
supply when declaring an attack at 1-2 or better [14.1], and capture
lone/guarded enemy supplies [15.x]. Ports, fortresses and home bases keep
their controller while empty [4.3]; the campaign scenario declares who holds
each at start.

![Afrika Korps at Tier 2](docs/ak-tier2.png)

To get the map/counter art (bring-your-own-module):

```sh
# download "Blue and Gray Complete.vmod" from
# https://vassalengine.org/wiki/Module:Blue_&_Gray:_Four_American_Civil_War_Battles
pnpm ingest "path/to/Blue and Gray Complete.vmod" --name bg-complete
node tools/stage-assets.mjs games/blue-and-gray-chickamauga ingest-staging/bg-complete/extracted
```

Without the module the app runs identically in **Data view** — a map drawn
from `terrain.json` in the shared ink palette. That is what the public
deploy shows for every game: the scanned map art is third-party IP, so it
never leaves your machine (the README's art-view screenshots come from a
locally ingested module; the Art/Data button in the header switches views
whenever art is staged).

## Layout

```
packages/engine/     pure TS engine — 129 tests — no DOM, no framework
  src/grid.ts          staggered hex grids (VASSAL-compatible parameters)
  src/spec.ts          GameSpec: sides, stats, terrain/hexside rules, ZOC, classes
  src/movement.ts      legal destinations, incl. the AK extended solver
                       (road-bonus dual budget, stop terrain, road pairs)
  src/combat.ts        odds, CRT, doubling, retreats/displacement, exchange
  src/los.ts           bombardment line of sight [8.3x]
  src/gate.ts          the legality gate: phases, decisions, reinforcements,
                       exits, victory, night turns, tiers, hashed log, replay()
  src/ai.ts            the AI planner: proposes through the gate; peek() is
                       the suggested-move feature
  src/topology.ts      square grids + point-to-point boards · src/facing.ts
apps/web/            Nuxt 4.4 + Nuxt UI v4 client
  app/pages/index.vue                    the game shelf
  app/pages/play/[slug].vue              the table: panels, AI, save/undo/replay
  app/components/GameBoard.client.vue    canvas map table (client-only)
games/<slug>/        the data contract (chickamauga · shiloh · afrika-korps,
                     all Tier 2)
tools/ingest/        .vmod ingest (--board, RegionGrid lattice fit), .vsav
                     save parser, terrain auto-draft — 42 tests
tools/scenario-from-setup.mjs   bundled setup save -> scenario JSON
tools/stage-assets.mjs          module art -> games/<slug>/assets/
docs/DESIGN.md + docs/superpowers/specs/   design docs
```

**Full design & roadmap:** [docs/DESIGN.md](docs/DESIGN.md) — system
description, module-import and rules-authoring pipelines, and the prioritized
next-steps plan (M1–M7).

## The architecture in one paragraph

A game is a directory of JSON (`game.json` grid/sides/stats/movement rules,
`terrain.json` per-hex terrain + hexside features, `scenario_*.json` forces
and turns) in the reference engine's formats — its encoded games load
unchanged. The engine reads only the spec. Every action by any player goes
through `MovementGate.submit(side, action)`: verdicts carry rule citations
from the spec's own data, dice come from a seeded counted stream, every
proposal (accepted or rejected) is appended to a hashed log, and
`MovementGate.replay()` re-verifies a whole game — tampering cannot
reproduce the log.

## Adding a game from a VASSAL module

```sh
pnpm ingest path/to/YourGame.vmod
```

This extracts the module to `ingest-staging/<slug>/` (gitignored —
bring-your-own-module, third-party art stays out of the repo) and bootstraps
`games/<slug>/` with a `game.json` skeleton (grid geometry from the
buildFile, sides from the PlayerRoster, every counter enumerated) plus an
`INGEST_REPORT.md` stating honestly what worked.

**What a module gives you automatically (Tier 0 — free play):** the map
image, calibrated hex grid, all counters with art, bundled setups, chart
scans, often the full rulebook PDF.

**What you must author from the rulebook (the module can't say it):**

| artifact | content | earns |
|---|---|---|
| `terrain.json` | per-hex terrain, hexside features (traced from map art) | Tier 1 |
| `game.json` stats/movement | unit factors, MP costs, hexside rules, ZOC, stacking | Tier 1 |
| combat tables | CRT transcribed cell by cell, validated vs worked examples | Tier 2 |
| `scenario_*.json` | at-start forces, reinforcements, victory conditions | — |
| validators | grid/movement/combat checks | any tier badge |

The iron rule, inherited from the reference: **a wrong gate is worse than no
gate** — enforce nothing you haven't validated.

## Legal

Code is MIT. Game mechanics are not copyrightable, but maps, counter art,
rules text, and trademarks belong to their rights-holders — this repo ships
only original code and transcribed data with citations, and module assets
stay in the gitignored staging area. *Blue & Gray* © its rights-holders
(SPI, 1975; currently Decision Games).
