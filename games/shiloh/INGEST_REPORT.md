# Ingest report — Blue and Gray Complete v1.0

Verdict: **?** (Tier 0 bootstrap only — no rules learned, none enforced)

## What the module provided (machine-readable)
- read 1684 zip entries; 1671 images; 0 PDF(s)
- buildFile: 3 map(s), 901 piece slot(s), 11 bundled setup(s), 0 deck(s), 2 chart/help window(s)
- boards: 'Antietam' [hex], 'Cemetery Hill' [hex], 'Chattanooga' [hex], 'Chickamauga' [hex], 'Fredericksburg' [hex], 'Grand Chancellorsville' [hex], 'Hooker and Lee' [hex], 'Road to Richmond' [hex], 'Road to Vicksburg' [hex], 'Shiloh' [hex], 'The Wilderness' [hex], '' [no grid], 'Leader Display' [no grid] — pick one with --board <name>
- board selected: 'Shiloh'
- hex grid on board 'Shiloh': dx=95.1 dy=120 x0=14 y0=42 sideways=false
- sides from PlayerRoster: Union, CSA
- extracted module -> ingest-staging/bg-complete/extracted
- wrote game.json (bootstrap copy — edit freely; re-ingest never overwrites it)

## Problems
- (none)

## What a module CANNOT provide — author these from the rulebook
- [ ] terrain.json — per-hex terrain + hexside features (trace the map art)
- [ ] stats patterns — attack/defense/MA transcribed from the counters
- [ ] movement rules — terrain MP costs, hexside rules, ZOC, stacking (game.json)
- [ ] combat tables — CRT transcribed cell by cell, validated against worked examples
- [ ] scenario_*.json — starting forces, reinforcements, turns, victory conditions
- [ ] validation — grid/movement/combat checks before ANY enforcement is claimed

Tier ladder: 0 free play -> 1 movement enforced -> 2 combat enforced -> 3 AI.
A wrong gate is worse than no gate: enforce nothing you have not validated.

## Counters found: 901
## Bundled setups: Shiloh (Shiloh Start.vsav), Antietam (Antietam Start.vsav), Cemetery Hill (Cemetery Hill Start.vsav), Chickamauga (Chickamauga Start.vsav), Fredericksburg (Fredericksburg Start.vsav), Hooker and Lee (Hooker and Lee Start.vsav), Grand Chancellorsville (Grand Chancellorsville Start.vsav), Chattanooga (Chattanooga Start.vsav), Wilderness (Wilderness Start.vsav), Road to Richmond (R to Richmond Start.vsav), Road to Vicksburg (R to Vicksburg Start.vsav)
## Charts/help: Quick Start, Alternate CRT
