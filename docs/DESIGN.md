# Wargame Table — System Design & Roadmap

**Date:** 2026-07-12 · **Status:** M1, M2, M3, M5 and M6 are BUILT and
verified (203 tests; AI-vs-AI campaigns replay byte-exact; three games on
the shelf, **all Tier 2** — Chickamauga, Shiloh, and Afrika Korps with its
family gate `AkGate`: 66-cell CRT, attack supply [14.x], convoy landings
[12.x], four-mode supply capture [15.x], Automatic Victory [9.x],
winner-routed retreats [7.6x], forced eliminations [7.4/11.9], isolation
[24.x], replacements/substitutes [20/21.x], control victory [4.x]).
**M4 (multiplayer) intentionally remains roadmap** — this is a solo
wargamer's table; M7 polish items and the leftovers below are the open
surface. Companion to
`docs/superpowers/specs/2026-07-12-wargame-scaffold-design.md`.

**Delivered beyond the original plan:** the AI planner's `peek()` doubles as
a **suggested-move** feature for the solo player (Suggest button → rationale
+ one-click accept); AK's behavioral contract was ported straight from the
reference dump's own `validate_tier2.py`, and its five declared encoding
gaps live in `game.json` `source_defects.encoding_register`. **Known
leftovers, documented in code:** [8.16] voluntary Ar for bombarding
artillery; solely-bombarded doubling assumes EVERY firer's LOS crosses the
feature (ambiguous rule text); Shiloh's terrain.json is an UNVERIFIED
auto-draft (proof it with the Art/Data toggle before any Tier 1 encoding);
square/p2p topologies and facing are engine capabilities with no shipped
game yet.

---

## 1. What this is

A clean-room digital wargaming system in TypeScript for playing classic
hex-and-counter wargames entirely on screen — no physical components, no
house-ruling by the computer. The architecture is modeled on the MIT-licensed
**vsav-engine** reference (flattened dump in `docs/`), whose three ideas we
adopted wholesale:

1. **The game is data.** A game is a directory of JSON — grid geometry,
   terrain, unit stats, movement/ZOC rules, combat tables, scenarios. The
   engine is generic and reads only the spec. Adding a game means authoring
   data, not engine code.
2. **One legality gate.** Every action by every player (human or future AI)
   enters through `TurnGate.propose()/submit()`. Illegal proposals are
   rejected **with the rulebook citation that forbids them**, drawn from the
   spec's own transcribed data — the gate never invents rule numbers.
3. **Determinism as trust.** Dice come from a seeded, counted stream; every
   proposal (accepted or rejected) is appended to a hashed log;
   `TurnGate.replay()` rebuilds any game and re-verifies every verdict, die,
   and state hash. A tampered log cannot reproduce itself. This one property
   buys anti-cheat, save files, undo, replays, and multiplayer sync.

**The tier ladder** (inherited from the reference) is the product model. A
game earns enforcement; it never ships enforcement that hasn't been validated:

| tier | meaning | cost to reach |
|---|---|---|
| 0 | free play — board, counters, dice, log; you are the umpire | ingest a module (minutes) |
| 1 | movement enforced — grid, MA, terrain, ZOC, stacking | author terrain + movement data (hours–days) |
| 2 | combat enforced — the full gate | transcribe + validate tables, encode procedures (days) |
| 3 | AI opponent through the same gate | policy AI + validation (days+) |

**The iron rule: a wrong gate is worse than no gate.** Anything not validated
stays unenforced, and known divergences are documented in code (see §6).

### What playing it looks like (current game: Blue & Gray — Chickamauga, SPI 1975)

Classic IGO-UGO: each game turn, the Union player moves then fights, then the
Confederate player moves then fights, for 15 turns (GT 9 is night — no combat,
no entering enemy ZOC). In the **movement phase** you click a counter and its
legal destinations light up with MP costs (roads cheap, forest dear, creeks
impassable except bridges/fords, rigid ZOCs lock and stop movement). In the
**combat phase** adjacency is a commitment: engaged units *must* attack
([7.11]/[7.12] — End combat is rejected with citations until they do). You
click a defender, toggle attackers, watch the odds column update (terrain and
bridge/ford doubling included), and Resolve: the gate rolls 1d6 on the
transcribed 60-cell CRT and applies eliminations, one-hex retreats, and the
advance-after-combat offer. Every verdict prints as a chit in "The Gate" rail.
Two views: **Art** (the module's scanned map + counter art) and **Data**
(terrain.json drawn as period map inks — also the terrain-proofing tool).

### Repository shape

```
packages/engine/     pure TS, no DOM/framework: grid, spec, movement, combat,
                     rng, hash, gate — runs identically in browser and Node
apps/web/            Nuxt 4.4 + Nuxt UI v4: canvas board (client-only),
                     game chrome, verdict log
games/<slug>/        THE CONTRACT: game.json, terrain.json, scenario_*.json
                     (+ gitignored assets/ staged from a module)
tools/ingest/        .vmod -> game.json skeleton CLI (Tier 0 bootstrap)
tools/stage-assets.mjs   module art -> games/<slug>/assets/
tools/extract-games-from-dump.mjs   pulls more reference games out of docs/
```

The engine is kept out of Vue's deep reactivity (a version counter bridges to
the UI); the board is imperative Canvas 2D; game JSON is fetched at runtime,
never inlined in SSR payloads.

---

## 2. How a game is represented (the data contract)

Formats are adopted **unchanged** from the reference so its encoded games load
as-is (proven: Chickamauga's data loaded without modification).

- **`game.json`** — identity + rules configuration:
  - `grid`: VASSAL-compatible hex parameters (`dx/dy/x0/y0`, orient,
    stagger, numbering). Because module authors calibrate these in the map
    image's pixel space, `hexToPixel()` *is* a map-art coordinate — art
    registration is free.
  - `sides`: order, labels, default, unit-name detection tokens.
  - `stats`: ordered name-fragment patterns → `[attack, defense, MA]`.
  - `movement`: terrain MP table, hexside rules (`prohibit/override/add/cap`
    with `unless`, each carrying its `cite`), ZOC flags (exerts,
    stop_on_enter, locked_at_start, exemptions, blocking), stacking, night.
  - `combat`: the CRT (columns × die rows × result codes, every cell
    transcribed and cross-checked), odds rounding/clamps, defense doubling,
    mandatory/retreat/advance rules — all with citations.
  - `credits` and `source_defects` (defects found in the *printed* game,
    with quoted evidence and the enforced resolution).
- **`terrain.json`** — `hexes: { "1317": { t: "rough" } }` plus hexside
  features `sides: { "0101|0201": { road: true } }` (roads, trails, creeks,
  fords, bridges, named features).
- **`scenario_*.json`** — at-start units (id, slot name, side, hex, counter
  image), reserve/reinforcements, turn count, first player, turn labels,
  victory config.

TypeScript types in `packages/engine/src/types.ts` formalize all of it.

---

## 3. How modules are imported

A VASSAL module (`.vmod`) is a zip of data: `buildFile` (XML), `moduledata`,
`images/` (map scan, every counter, charts), bundled setup saves, often the
full scanned rulebook. Thirty years of volunteer module authors have already
done the digitizing; this system is another consumer of that data.

**Pipeline (exists today):**

```sh
pnpm ingest "path/to/Module.vmod" [--name slug]
node tools/stage-assets.mjs games/<slug> ingest-staging/<slug>/extracted
```

1. `tools/ingest` unzips the module and parses the buildFile: hex/square/
   region grids (with numbering), PlayerRoster sides, PredefinedSetups,
   DrawPiles, chart/help windows, and every PieceSlot (name, gpid, art) via
   the reference's proven regex. VASSAL `HexGrid` parameters map directly to
   the engine's `GridConfig` (`sideways=false` mapping validated; sideways
   flagged UNVERIFIED until checked against a printed hex).
2. It writes `games/<slug>/game.ingest.json` (always refreshed),
   `game.json` (bootstrap copy — **never overwrites an authored one**),
   `ingest_summary.json`, and an honest `INGEST_REPORT.md` that ends with the
   checklist of what a module *cannot* provide.
3. The module extraction lives in gitignored `ingest-staging/` —
   **bring-your-own-module**: third-party art never enters the repo.
4. `stage-assets.mjs` copies exactly the board image and the counter images
   the scenario references into gitignored `games/<slug>/assets/`, at the
   paths `game.json` declares. Without staged art the app runs identically
   in Data view.

Proven against the real 49 MB "Blue and Gray Complete.vmod" (1,684 entries,
901 piece slots) on first run.

**What ingest yields automatically:** Tier 0 — the map, calibrated grid, all
counters with art, sides, bundled setups, chart scans. **What it cannot
yield:** everything semantic (see §4).

**Known ingest limitations (roadmap items):** picks the first board with a
hex grid (needs `--board`); no RegionGrid lattice fit yet; doesn't read
bundled setup `.vsav` files (scenarios are authored by hand); no PDF/chart
OCR assist.

---

## 4. How rules for a new game are imported

Rules are **authored, not extracted** — a module carries the rulebook as
scans for a human (or an LLM assistant) to read, never as machine semantics.
The encoding workflow, per game:

1. **Ingest** the module (§3) → playable Tier 0 immediately.
2. **Terrain** — author `terrain.json` by tracing the map art. The board's
   Art/Data toggle is the proofing tool: flip views and the terrain data is
   overlaid on the very scan it was traced from.
3. **Stats** — transcribe attack/defense/MA from the counters into
   `stats.patterns` (counter art is in staging for reference).
4. **Movement rules** — fill `movement`: terrain MP costs, hexside rules,
   ZOC flags, stacking — **every entry carries its rulebook `cite`**. This
   earns Tier 1; the generic engine enforces it with no new code.
5. **Scenario** — at-start hexes, reinforcement schedule, turns, victory.
6. **Combat** — transcribe the CRT **cell by cell** into `combat` (never
   trusted as an image), plus odds rules, terrain effects, and the
   mandatory/retreat/advance procedures' parameters, all cited. Validate
   against the rulebook's own worked examples before the gate may use it.
7. **Validate** — per-game tests in the engine suite (the Chickamauga
   real-data tests are the template: grid round-trip of every printed hex,
   stats spot-checks, movement/ZOC behavior, CRT cell cross-checks).
8. **Register defects** — encoding always surfaces bugs in the printed game
   (contradictions, map/rules mismatches). They go in `source_defects` with
   evidence and the enforced resolution.

### Where the spec vocabulary ends: the two extension paths

The engine's declarative vocabulary (hexside rule effects, ZOC flags,
stacking, CRT shapes) covers the classic SPI/AH mainstream. When a new game
needs more, in order of preference:

- **Path A — extend the declarative vocabulary.** New optional spec fields
  interpreted by the generic engine (as `cap` hexside rules, `night`, and
  `enemy_hex.pass_classes` are). Right when several games will share the
  mechanic (e.g. road movement bonuses, terrain-differential CRTs). Absent
  fields must always mean "legacy behavior" so existing games are untouched.
- **Path B — game-family gate modules.** Procedural rules that don't
  generalize (Tobruk's gunnery, Afrika Korps supply) become a gate subclass
  or strategy module selected by the spec (the reference runs
  `strategic/bluegray/westwall` families through one server this way). The
  family module still uses the shared primitives (spec, RNG, log, replay)
  and still cites everything.

Either path is subject to the same law: **no enforcement without validation,
citations from data, all divergences documented.** The reference's
`ENCODING_GUIDE.md` workflow — clone, bring your module and rulebook, and
drive the encoding conversationally with an LLM assistant — applies to this
repo verbatim and is the intended way new games get added.

---

## 5. Roadmap

Ordered by recommended sequence; each milestone is independently shippable.
File pointers name where the work lands.

### M1 — Chickamauga fidelity: close the divergences *(highest value: finishes the flagship)*

| item | rule | where | acceptance |
|---|---|---|---|
| Player-chosen retreat direction | [7.71] | gate: `pending_retreat` state + UI panel (mirror the advance offer) | owner picks among legal hexes; engine auto-picks only when one option |
| Displacement chains | [7.8] | `combat.ts` retreat helper + gate | retreat through friendly stacks displaces 1-for-1, chains, only when no other path |
| Defender advance after Ar | [7.75] | gate `resolveAttack` | vacated *attacker* hex offers defender advance |
| Player-chosen exchange losses | [7.6] Ex | UI panel; engine validates total ≥ defenders' printed strength | current weakest-first becomes the default suggestion |
| Artillery bombardment | [8.1–8.5] | new `los.ts` (center-to-center LOS, forest blocks) + attack action gains `bombarding: []` | range 2–3, immune to results, must-join when in EZOC, combined attacks, [8.32] hexside-congruent LOS |
| Train special rules | [18.1x–18.2x] | spec flags + gate | never stacks, blocks pass-through, road/trail-only MA, auto-retreat in Union combat phase |
| Voluntary lower odds | [7.9] | attack action gains `declared_odds` | attacker may announce a worse column before rolling |
| Victory & exits | [16.x], [17.0], [17.31–17.32] | gate: exit action, VP tally, LOC trace at game end; end-of-game screen | full 15-GT game completes with a scored winner |

### M2 — Persistence & replay UX *(cheap; determinism already paid for it)*

- Save = download/store the JSONL log; load = `TurnGate.replay()`.
  Auto-save to localStorage each entry.
- **Undo** = replay to entry n−1 (log-based, exact).
- Replay viewer: VCR controls stepping the log with the board animating.
- Where: `useGame.ts` + a small `apps/web/app/components/ReplayBar.vue`.

### M3 — Second game from the same module *(proves the pipeline's marginal cost)*

- **Shiloh** (or Antietam) from the already-downloaded Complete module:
  same rules family, so the cost is exactly terrain.json + scenario +
  grid calibration + validators. Target: a weekend, measured and recorded.
- Game picker menu (multi-game shell; `games/` is already plural).
- Note for later distribution: **Battle for Moscow** (GDW 1986) was released
  free as an intro wargame and has a dump stub — a good first *distributable*
  game.

### M4 — Multiplayer *(the architecture was designed for it)*

- Nitro server routes mirroring the gate API (`/api/state`, `/api/legal`,
  `/api/action`); the same engine package runs server-side as the single
  authority. WebSocket (crossws) broadcasts accepted log entries; clients
  replay them. Hot-seat stays serverless.
- Sessions: one game = one log; reconnect = replay.
- Later: hidden information (fog, untried units) forces per-side state
  filtering at the server boundary — design constraint to keep in mind now.

### M5 — Ingest maturity

- `--board` picker (multi-board modules) and per-board grid output.
- Port `fit_region_lattice` (RegionGrid → staggered grid, the "Tobruk
  method") from the reference `ingest.py`.
- Validate the `sideways=true` axis-swap mapping against a printed hex.
- Port the `.vsav` codec (zip + `!VCSK` XOR, ~40 lines) and the save parser
  → read bundled setup saves → **auto-generate scenario at-start positions**
  (removes the largest manual step in §4).
- Render `INGEST_REPORT.md`, credits, and the defect register in-app
  (Rules panel — also satisfies the attribution obligation).

### M6 — Engine generality *(unlocks more of the dump's 30 games)*

- Afrika Korps extended movement: dual road budget, stop terrain,
  road-through pairs, enemy-hex pass classes (types already stubbed).
- Facing (Tobruk-style tactical games; `facing` config exists).
- Pluggable board topology behind the `Grid` interface: square grids,
  point-to-point (the census says hex 46%, square 15%, p2p 13%).
- Tier 3: a policy AI submitting through the same gate (reference pattern:
  AI reads public state, proposes, never adjudicates).

### M7 — Product polish & hygiene

- `git init` + CI (GitHub Actions running `pnpm test` — the validators ARE
  the suite), scripted browser e2e (the devtools drive, automated).
- Accessibility: full keyboard play, focus states, data-view contrast audit.
- Onboarding/rules panel; touch support; performance pass (PixiJS if counter
  counts demand it — Canvas 2D is fine at quad-game scale).

### Suggested order and why

**M1 → M2 → M3 → M4**, then M5/M6 as appetite dictates. M1 while the rules
context is fresh; M2 is days of work for save/undo/replay users expect;
M3 proves (and prices) the whole point of the system; M4 when there are two
people who want to play. M5's setup-save parsing is the single best
cost-reducer for every future game and can be pulled earlier.

---

## 6. Standing constraints & known divergences

**Legal.** Code MIT. Game mechanics aren't copyrightable; maps, counter art,
and rules text are — hence bring-your-own-module, gitignored assets, data
transcriptions with citations rather than scans, and credits rendered
in-app. Distribution of any encoded game beyond personal use gets a per-game
IP review first (free-release titles like Battle for Moscow are the safe
lane).

**Current documented divergences** (all in code comments too): engine
auto-picks retreat hexes (lowest hexnum) and exchange losses (weakest first)
where the printed rules give the owner a choice; no bombardment, displacement
chains, defender-advance-after-Ar, Train auto-retreat, voluntary lower odds,
or exit/occupation VP yet — every one is an M1 line item. None makes the gate
wrongly *permissive*.

**Non-goals for now:** VASSAL live interop (the `.vsav` codec is M5, for
ingest only), 3D, general game-design tooling beyond the spec formats.
