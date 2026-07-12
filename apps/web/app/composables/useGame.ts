/**
 * Client-side game store. Engine objects stay OUT of Vue's deep reactivity;
 * a version counter bridges to the UI. Adds M1 decision flows (retreats,
 * exchange, advances, bombardment, exits, reinforcements) and M2
 * persistence (autosave, save/load, undo, replay viewer) — all built on
 * the gate's append-only log and TurnGate.replay determinism.
 */
import { computed, markRaw, ref, shallowRef } from "vue";
import {
  AiStepper,
  AkAiStepper,
  AkGate,
  GameSpec,
  TurnGate,
  defenseMultiplier,
  inContact,
  losClear,
  oddsColumn,
  akSuggestNext,
  suggestNext,
  type CombatConfig,
  type Destination,
  type GameSpecJson,
  type GateAction,
  type GateUnit,
  type LogEntry,
  type Proposal,
  type ScenarioJson,
  type TerrainJson,
  type Verdict,
} from "@wargame/engine";

const slugRef = ref<string>("");
const spec = shallowRef<GameSpec | null>(null);
const gate = shallowRef<TurnGate | null>(null);
const gameJson = shallowRef<GameSpecJson | null>(null);
const scenarioJson = shallowRef<ScenarioJson | null>(null);
const ready = ref(false);
const version = ref(0);
const viewMode = ref<"art" | "data">("data");
const selectedId = ref<string | null>(null);
const destinations = shallowRef<Map<string, Destination>>(new Map());
// combat selection
const defenderIds = shallowRef<string[]>([]);
const attackerIds = shallowRef<Set<string>>(new Set());
const bombardingIds = shallowRef<Set<string>>(new Set());
const declaredOdds = ref<string | null>(null);
// reinforcement placement: pick a reserve unit, then an entry hex, then
// optionally an onward hex within the remaining allowance
const pendingEntry = shallowRef<{ unit: string; via: [number, number] | null } | null>(null);
// replay viewer
const replayGate = shallowRef<TurnGate | null>(null);
const replayCursor = ref(0);
// resume prompt
const savedLogAvailable = ref(false);
// the AI opponent (the solo feature)
const aiSides = shallowRef<Set<string>>(new Set());
const aiThinking = ref(false);
// Space pauses the AI so a spectator can look around mid-game
const aiPaused = ref(false);
// movement trails: what changed on the board, by player-turn segment, so a
// spectator who looked away can see the last round(s) swept onto the map
export interface TrailEntry {
  seg: number;
  side: string;
  name: string;
  kind: "moved" | "eliminated" | "arrived";
  from?: [number, number];
  to?: [number, number];
}
const trails = shallowRef<TrailEntry[]>([]);
const trailSeg = ref(0);
let trailSegKey = "";
const trailWindow = ref(2); // player turns of trails to show (0-3); 0 = off
if (import.meta.client) {
  const raw = Number(localStorage.getItem("wargame:trails") ?? "2");
  trailWindow.value = [0, 1, 2, 3].includes(raw) ? raw : 2;
}
function cycleTrailWindow() {
  trailWindow.value = (trailWindow.value + 1) % 4;
  try {
    localStorage.setItem("wargame:trails", String(trailWindow.value));
  } catch {
    // storage unavailable: the choice just won't persist
  }
  bump();
}
// the last occupied hex the player clicked — the rail lists its whole stack
const inspectedHex = shallowRef<[number, number] | null>(null);
function resetTrails() {
  trails.value = [];
  trailSeg.value = 0;
  trailSegKey = "";
}
const lastAiProposal = shallowRef<Proposal | null>(null);
// the suggested move for the human
const suggestion = shallowRef<Proposal | null>(null);
let aiStepper: AiStepper | null = null;
let aiStepperKey = "";
let aiTimer: ReturnType<typeof setTimeout> | null = null;
// spin guard: halt the AI when consecutive re-plans make no legal progress
let legalCount = 0;
let aiStallLegal = -1;
let aiStallStrikes = 0;
// bumped whenever gate.value is REPLACED (new/undo/resume/load) so a stale
// planner bound to a discarded gate can never act
let gateGen = 0;

const saveKey = () => `wargame:${slugRef.value}:log`;
const isAk = () => (gameJson.value as { family?: string } | null)?.family === "afrika-korps";
function makeGate(seed: number): TurnGate {
  const Ctor = isAk() ? (AkGate as unknown as typeof TurnGate) : TurnGate;
  return new Ctor(spec.value!, scenarioJson.value!, seed);
}
function replayGate2(log: LogEntry[]): TurnGate {
  const Ctor = isAk() ? (AkGate as unknown as typeof TurnGate) : TurnGate;
  return Ctor.replay(spec.value!, scenarioJson.value!, log) as TurnGate;
}


function bump() {
  version.value++;
}

function refreshDestinations() {
  const g = gate.value;
  const id = selectedId.value;
  destinations.value = g && id && g.s.phase === "movement" ? g.destinations(id) : new Map();
}

function clearCombatSelection() {
  defenderIds.value = [];
  attackerIds.value = new Set();
  bombardingIds.value = new Set();
  declaredOdds.value = null;
}

function clearSelection() {
  clearCombatSelection();
  pendingEntry.value = null;
  selectedId.value = null;
  refreshDestinations();
}

async function load(slug: string) {
  if (!import.meta.client) return;
  if (ready.value && slugRef.value === slug) return;
  // switching games: tear down the previous session's state
  gate.value = null;
  replayGate.value = null;
  ready.value = false;
  clearSelection();
  slugRef.value = slug;
  const base = `/games/${slug}`;
  const game = await $fetch<GameSpecJson>(`${base}/game.json`);
  const terrain = await $fetch<TerrainJson>(`${base}/terrain.json`).catch(() => null);
  const scenario = await $fetch<ScenarioJson>(`${base}/${game.scenario ?? "scenario.json"}`);
  gameJson.value = game;
  scenarioJson.value = scenario;
  spec.value = markRaw(new GameSpec(game, terrain));
  loadAiSides();
  savedLogAvailable.value = !!localStorage.getItem(saveKey());
  if (!savedLogAvailable.value) newGame();
  ready.value = true;
  bump();
  scheduleAi(900);
}

function newGame(seed?: number) {
  gate.value = markRaw(
    makeGate(seed ?? Date.now() % 1_000_000_000),
  );
  savedLogAvailable.value = false;
  gateGen++;
  aiPaused.value = false;
  resetTrails();
  clearSelection();
  autosave();
  bump();
  scheduleAi(700);
}

// ------------------------------------------------------------ persistence (M2)
function autosave() {
  const g = gate.value;
  if (!g || !import.meta.client) return;
  try {
    localStorage.setItem(saveKey(), JSON.stringify(g.log));
  } catch {
    // storage full/blocked: silently skip — Save file still works
  }
}

function resumeSaved(): boolean {
  try {
    const raw = localStorage.getItem(saveKey());
    if (!raw) return false;
    const log = JSON.parse(raw) as LogEntry[];
    gate.value = markRaw(replayGate2(log));
    savedLogAvailable.value = false;
    gateGen++;
    resetTrails();
    clearSelection();
    bump();
    scheduleAi(700);
    return true;
  } catch (e) {
    console.error("resume failed, starting fresh:", e);
    newGame();
    return false;
  }
}

function saveToFile() {
  const g = gate.value;
  if (!g) return;
  const blob = new Blob([g.log.map((e) => JSON.stringify(e)).join("\n")], {
    type: "application/jsonl",
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${slugRef.value}-${g.s.seed}.log.jsonl`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function loadFromFile(file: File): Promise<string | null> {
  try {
    const text = await file.text();
    const log = text
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l)) as LogEntry[];
    gate.value = markRaw(replayGate2(log));
    gateGen++;
    resetTrails();
    stopReplay();
    clearSelection();
    autosave();
    bump();
    scheduleAi(700);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Undo = replay to just before the last ACTION entry (auto events ride along). */
function undo() {
  const g = gate.value;
  if (!g) return;
  const lastAction = [...g.log].reverse().find((e) => e.action);
  if (!lastAction) return;
  const cut = g.log.findIndex((e) => e.n === lastAction.n);
  const log = g.log.slice(0, cut);
  gate.value = markRaw(replayGate2(log));
  gateGen++;
  resetTrails();
  clearSelection();
  autosave();
  bump();
  scheduleAi(700);
}

// ------------------------------------------------------------ replay viewer (M2)
function startReplay(atIndex?: number) {
  const g = gate.value;
  if (!g) return;
  replayCursor.value = atIndex ?? actionIndices().length;
  rebuildReplay();
}

/** indices into gate.log of ACTION entries (replay steps) */
function actionIndices(): number[] {
  const g = gate.value!;
  return g.log.map((e, i) => (e.action ? i : -1)).filter((i) => i >= 0);
}

function rebuildReplay() {
  const g = gate.value!;
  const acts = actionIndices();
  const step = Math.max(0, Math.min(replayCursor.value, acts.length));
  const cut = step === acts.length ? g.log.length : acts[step]!;
  replayGate.value = markRaw(replayGate2(g.log.slice(0, cut)));
  bump();
}

function stepReplay(delta: number) {
  replayCursor.value = Math.max(0, Math.min(replayCursor.value + delta, actionIndices().length));
  rebuildReplay();
}

function stopReplay() {
  replayGate.value = null;
  bump();
}

/** the gate the board should render (replay viewer wins) */
function activeGate(): TurnGate | null {
  return replayGate.value ?? gate.value;
}

// ------------------------------------------------------------ selection & actions
function select(id: string | null) {
  selectedId.value = id;
  pendingEntry.value = null;
  refreshDestinations();
  bump();
}

function targetDefenders(ids: string[]) {
  const g = gate.value;
  if (!g) return;
  defenderIds.value = ids;
  attackerIds.value = new Set(eligibleAttackers().map((u) => u.id));
  bombardingIds.value = new Set();
  declaredOdds.value = null;
  bump();
}

function toggleAttacker(id: string) {
  const next = new Set(attackerIds.value);
  if (next.has(id)) next.delete(id);
  else if (eligibleAttackers().some((u) => u.id === id)) next.add(id);
  attackerIds.value = next;
  bump();
}

function toggleBombardier(id: string) {
  const next = new Set(bombardingIds.value);
  if (next.has(id)) next.delete(id);
  else if (eligibleBombardiers().some((u) => u.id === id)) next.add(id);
  bombardingIds.value = next;
  bump();
}

function eligibleAttackers(): GateUnit[] {
  const g = gate.value;
  const s = spec.value;
  if (!g || !s || defenderIds.value.length === 0) return [];
  const defenders = defenderIds.value.map((id) => g.unit(id)).filter(Boolean) as GateUnit[];
  return Object.values(g.s.units).filter(
    (u) =>
      u.side === g.s.mover &&
      u.cls !== "train" &&
      !g.s.unitsAttacked.includes(u.id) &&
      !g.s.advancedUnits.includes(u.id) &&
      defenders.every((d) => inContact(s, [u.col, u.row], [d.col, d.row])),
  );
}

/** artillery able to bombard/join against the current defenders [8.x] */
function eligibleBombardiers(): GateUnit[] {
  const g = gate.value;
  const s = spec.value;
  const cfg = g?.combatCfg as CombatConfig | null;
  const art = cfg?.artillery as { range?: [number, number]; los_blocking_terrain?: string[] } | undefined;
  if (!g || !s || !art || defenderIds.value.length === 0) return [];
  const defenders = defenderIds.value.map((id) => g.unit(id)).filter(Boolean) as GateUnit[];
  const ezoc = s.zocHexes(g.board(), s.enemy(g.s.mover));
  const [lo, hi] = art.range ?? [2, 3];
  return Object.values(g.s.units).filter((u) => {
    if (u.side !== g.s.mover || u.cls !== "artillery") return false;
    if (g.s.unitsAttacked.includes(u.id) || g.s.advancedUnits.includes(u.id)) return false;
    if (ezoc.has(s.hexKey(u.col, u.row))) return false; // [8.41]
    return defenders.some((d) => {
      const dist = s.grid.distance([u.col, u.row], [d.col, d.row], 12);
      return (
        dist !== null &&
        dist >= lo &&
        dist <= hi &&
        losClear(s, [u.col, u.row], [d.col, d.row], art.los_blocking_terrain ?? [])
      );
    });
  });
}

/** enemy hexes a selected lone artillery piece could bombard right now */
function bombardTargets(artilleryId: string): Set<string> {
  const g = gate.value;
  const s = spec.value;
  const out = new Set<string>();
  const cfg = g?.combatCfg as CombatConfig | null;
  const art = cfg?.artillery as { range?: [number, number]; los_blocking_terrain?: string[] } | undefined;
  const u = g?.unit(artilleryId);
  if (!g || !s || !art || !u || u.cls !== "artillery" || g.s.phase !== "combat") return out;
  if (g.s.unitsAttacked.includes(u.id)) return out;
  if (s.zocHexes(g.board(), s.enemy(u.side)).has(s.hexKey(u.col, u.row))) return out;
  const [lo, hi] = art.range ?? [2, 3];
  for (const e of Object.values(g.s.units)) {
    if (e.side === u.side || g.s.attackedDefenders.includes(e.id)) continue;
    const dist = s.grid.distance([u.col, u.row], [e.col, e.row], 12);
    if (dist === null || dist < lo || dist > hi) continue;
    if (!losClear(s, [u.col, u.row], [e.col, e.row], art.los_blocking_terrain ?? [])) continue;
    out.add(s.hexKey(e.col, e.row));
  }
  return out;
}

function oddsPreview() {
  const g = gate.value;
  const s = spec.value;
  const cfg = g?.combatCfg as CombatConfig | null;
  if (!g || !s || !cfg || defenderIds.value.length === 0) return null;
  const defenders = defenderIds.value.map((id) => g.unit(id)!).filter(Boolean);
  const attackers = [...attackerIds.value].map((id) => g.unit(id)!).filter(Boolean);
  const bombers = [...bombardingIds.value].map((id) => g.unit(id)!).filter(Boolean);
  if (!defenders.length || (!attackers.length && !bombers.length)) return null;
  const att = attackers.reduce((n, u) => n + u.att, 0) + bombers.reduce((n, u) => n + u.att, 0);
  if (isAk()) {
    const akg = g as unknown as AkGate;
    const def = akg.defenseTotal(defenders as never);
    const o = akg.odds(att, def);
    return { att, def, mult: 1, reason: o.auto ? "AUTOMATIC VICTORY odds [9.1]" : null, column: o.key, columnIndex: 0 };
  }
  const { mult, reason } = attackers.length
    ? defenseMultiplier(s, cfg, defenders, attackers)
    : { mult: 1, reason: null }; // solely-bombarded doubling judged by the gate on resolve
  const def = defenders.reduce((n, u) => n + u.dfn, 0) * mult;
  try {
    const col = oddsColumn(att, def, cfg);
    return { att, def, mult, reason, column: col.key, columnIndex: col.index };
  } catch {
    return { att, def, mult, reason, column: "?", columnIndex: -1 };
  }
}

/** declared-odds choices: every column at or below the computed one [7.9] */
function declarableOdds(): string[] {
  const g = gate.value;
  const cfg = g?.combatCfg as CombatConfig | null;
  const p = oddsPreview();
  if (!cfg || !p || p.columnIndex < 0) return [];
  return cfg.crt.columns.slice(0, p.columnIndex + 1);
}

function submit(side: string, action: GateAction): Verdict {
  const g = gate.value;
  if (!g) return { legal: false, reasons: ["no game loaded"] };
  // trail bookkeeping: snapshot before, diff after — catches auto events
  // (retreat chains, eliminations, captures) as well as the action itself
  const before = new Map<string, { side: string; name: string; at: [number, number] }>();
  for (const u of Object.values(g.s.units)) before.set(u.id, { side: u.side, name: u.name, at: [u.col, u.row] });
  const segKey = `${g.s.turn}:${g.s.mover}`;
  const verdict = g.submit(side, action);
  if (verdict.legal) {
    if (segKey !== trailSegKey) {
      trailSegKey = segKey;
      trailSeg.value++;
    }
    const seg = trailSeg.value;
    const added: TrailEntry[] = [];
    for (const u of Object.values(g.s.units)) {
      const b = before.get(u.id);
      if (!b) added.push({ seg, side: u.side, name: u.name, kind: "arrived", to: [u.col, u.row] });
      else if (b.at[0] !== u.col || b.at[1] !== u.row) {
        added.push({ seg, side: u.side, name: u.name, kind: "moved", from: b.at, to: [u.col, u.row] });
      }
      before.delete(u.id);
    }
    for (const b of before.values()) added.push({ seg, side: b.side, name: b.name, kind: "eliminated", from: b.at });
    if (added.length) trails.value = [...trails.value, ...added].slice(-400);
    legalCount++;
    suggestion.value = null;
    if (action.type === "move") selectedId.value = action.unit;
    if (["attack", "end_combat", "end_movement", "exit", "enter"].includes(action.type)) {
      clearCombatSelection();
      pendingEntry.value = null;
      if (action.type !== "enter") selectedId.value = null;
    }
    autosave();
  }
  refreshDestinations();
  bump();
  scheduleAi();
  return verdict;
}

const tryMove = (unitId: string, dest: [number, number]): Verdict => {
  const u = gate.value?.unit(unitId);
  if (!u) return { legal: false, reasons: ["no such unit"] };
  return submit(u.side, { type: "move", unit: unitId, dest });
};

const akSupplyChoice = ref<string | null>(null);

function eligibleSupplies(): GateUnit[] {
  const g = gate.value as unknown as AkGate;
  if (!g || !isAk() || defenderIds.value.length === 0) return [];
  const hexes = [...attackerIds.value].map((id) => {
    const u = g.unit(id)!;
    return [u.col, u.row] as [number, number];
  });
  return Object.values(g.s.units).filter(
    (u) => u.side === g.s.mover && g.isSupply(u as never) && !g.s.noSustain.includes(u.id) && hexes.length > 0 && g.supplyRouteOk(u as never, hexes),
  ) as GateUnit[];
}

function landSupply(port: [number, number]): Verdict {
  const g = gate.value!;
  return submit(g.s.mover, { type: "land_supply", port } as never);
}

function captureSupplyAction(unit: string, supply: string): Verdict {
  const g = gate.value!;
  return submit(g.s.mover, { type: "capture_supply", unit, supply } as never);
}

function resolveAttack(): Verdict {
  const g = gate.value!;
  if (isAk()) {
    const supply = akSupplyChoice.value ?? eligibleSupplies()[0]?.id;
    return submit(g.s.mover, {
      type: "battle",
      attackers: [...attackerIds.value],
      defenders: [...defenderIds.value],
      supply,
    } as never);
  }
  return submit(g.s.mover, {
    type: "attack",
    attackers: [...attackerIds.value],
    defenders: [...defenderIds.value],
    bombarding: bombardingIds.value.size ? [...bombardingIds.value] : undefined,
    declared: declaredOdds.value ?? undefined,
  });
}

const retreatTo = (unit: string, dest: [number, number]): Verdict => {
  const g = gate.value!;
  const d = g.pendingDecision();
  const side = d?.kind === "retreat" ? d.retreat.side : g.s.mover;
  return submit(side, { type: "retreat_to", unit, dest });
};

const submitExchange = (units: string[]): Verdict => {
  const g = gate.value!;
  const d = g.pendingDecision();
  const side = d?.kind === "exchange" ? d.exchange.side : g.s.mover;
  return submit(side, { type: "exchange_losses", units });
};

const advance = (unit: string, dest?: [number, number]): Verdict => {
  const g = gate.value!;
  const d = g.pendingDecision();
  const side = d?.kind === "advance" ? d.advance.side : g.s.mover;
  return submit(side, { type: "advance", unit, dest });
};

const declineAdvance = (): Verdict => {
  const g = gate.value!;
  const d = g.pendingDecision();
  const side = d?.kind === "advance" ? d.advance.side : g.s.mover;
  return submit(side, { type: "decline_advance" });
};

const exitMap = (unit: string, via: [number, number]): Verdict => {
  const g = gate.value!;
  return submit(g.unit(unit)?.side ?? g.s.mover, { type: "exit", unit, via });
};

const enterReinforcement = (unit: string, via: [number, number], dest?: [number, number]): Verdict => {
  const g = gate.value!;
  const r = (g.scenario.reserve ?? []).find((x) => x.id === unit);
  return submit(r?.side ?? g.s.mover, { type: "enter", unit, via, dest });
};

/** rail: begin placing a due reinforcement (board lights its entry hexes) */
function selectReserve(id: string | null) {
  pendingEntry.value = id ? { unit: id, via: null } : null;
  selectedId.value = null;
  refreshDestinations();
  bump();
}

// ------------------------------------------------------------ the AI opponent
function setAiSides(sides: string[]) {
  aiSides.value = new Set(sides);
  aiStepper = null;
  aiStepperKey = "";
  aiPaused.value = false;
  try {
    localStorage.setItem(`wargame:${slugRef.value}:ai`, JSON.stringify(sides));
  } catch {
    // storage unavailable: the choice just won't persist
  }
  bump();
  scheduleAi();
}

function loadAiSides() {
  try {
    const raw = localStorage.getItem(`wargame:${slugRef.value}:ai`);
    aiSides.value = new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    aiSides.value = new Set();
  }
}

/** does the AI own the next decision (its turn, or its pending choice)? */
function aiOwesAction(): boolean {
  const g = gate.value;
  if (!g || g.s.over || replayGate.value || aiSides.value.size === 0) return false;
  const d = g.pendingDecision();
  if (d) {
    const owner = d.kind === "retreat" ? d.retreat.side : d.kind === "advance" ? d.advance.side : d.exchange.side;
    return aiSides.value.has(owner);
  }
  return aiSides.value.has(g.s.mover);
}

function scheduleAi(delay = 340) {
  if (aiTimer) clearTimeout(aiTimer);
  if (aiPaused.value || !aiOwesAction()) {
    aiThinking.value = false;
    return;
  }
  aiThinking.value = true;
  aiTimer = setTimeout(stepAi, delay);
}

/** Space toggles this: the AI holds between actions, the board stays live */
function toggleAiPause() {
  aiPaused.value = !aiPaused.value;
  if (aiPaused.value) {
    if (aiTimer) clearTimeout(aiTimer);
    aiThinking.value = false;
  } else {
    scheduleAi(120);
  }
  bump();
}

function stepAi() {
  const g = gate.value;
  if (aiPaused.value || !g || !aiOwesAction()) {
    aiThinking.value = false;
    return;
  }
  const d = g.pendingDecision();
  if (d) {
    // AI answers its own pending choice (even during the human's turn)
    const owner = d.kind === "retreat" ? d.retreat.side : d.kind === "advance" ? d.advance.side : d.exchange.side;
    const prop = isAk() ? akSuggestNext(g as never, owner) : suggestNext(g, owner);
    if (prop) {
      lastAiProposal.value = prop;
      submit(prop.side, prop.action);
    }
    scheduleAi();
    return;
  }
  // the AI's own turn: one continuing planner per (gate, turn, mover) so
  // rejected proposals are never re-proposed
  const k = `${gateGen}:${g.s.turn}:${g.s.mover}:${g.s.phase}`;
  // a finished stepper re-plans: the human may have answered a decision that
  // was blocking it (e.g. a defender advance), leaving the AI's phase open
  if (!aiStepper || aiStepperKey !== k || aiStepper.done()) {
    if (aiStepper && aiStepperKey === k && aiStepper.done()) {
      // re-planning the same phase: two dry runs in a row means it's stuck
      aiStallStrikes = legalCount === aiStallLegal ? aiStallStrikes + 1 : 0;
      if (aiStallStrikes >= 2) {
        console.warn("[wargame] AI halted: no legal action found after two plans — take over its seat or undo");
        aiThinking.value = false;
        return;
      }
    } else {
      aiStallStrikes = 0;
    }
    aiStallLegal = legalCount;
    aiStepper = isAk()
      ? (new AkAiStepper(g as never, aiSides.value, (side, action) => submit(side, action)) as unknown as AiStepper)
      : new AiStepper(g, aiSides.value, (side, action) => submit(side, action));
    aiStepperKey = k;
  }
  if (aiStepper.done()) {
    aiStepper = null;
    aiThinking.value = false;
    return;
  }
  const r = aiStepper.step();
  if (r) lastAiProposal.value = r.proposal;
  scheduleAi();
}

// ------------------------------------------------------------ suggested move
/** ask the planner what it would do in the human's seat right now */
function suggest(): Proposal | null {
  const g = gate.value;
  if (!g || g.s.over || replayGate.value) return null;
  const d = g.pendingDecision();
  const side = d
    ? d.kind === "retreat"
      ? d.retreat.side
      : d.kind === "advance"
        ? d.advance.side
        : d.exchange.side
    : g.s.mover;
  if (aiSides.value.has(side)) return null; // that's the AI's seat
  suggestion.value = isAk() ? akSuggestNext(g as never, side) : suggestNext(g, side);
  bump();
  return suggestion.value;
}

function acceptSuggestion(): Verdict | null {
  const s = suggestion.value;
  if (!s) return null;
  suggestion.value = null;
  return submit(s.side, s.action);
}

function dismissSuggestion() {
  suggestion.value = null;
  bump();
}

function endPhase(): Verdict {
  const g = gate.value!;
  return submit(g.s.mover, { type: g.s.phase === "movement" ? "end_movement" : "end_combat" });
}

export function useGame() {
  return {
    slug: slugRef,
    spec,
    gate,
    gameJson,
    ready,
    version,
    viewMode,
    selectedId,
    destinations,
    defenderIds,
    attackerIds,
    bombardingIds,
    declaredOdds,
    pendingEntry,
    replayGate,
    replayCursor,
    savedLogAvailable,
    load,
    newGame,
    resumeSaved,
    saveToFile,
    loadFromFile,
    undo,
    startReplay,
    stepReplay,
    stopReplay,
    actionIndices,
    activeGate,
    select,
    clearSelection,
    clearCombatSelection,
    targetDefenders,
    toggleAttacker,
    toggleBombardier,
    eligibleAttackers,
    eligibleBombardiers,
    bombardTargets,
    oddsPreview,
    declarableOdds,
    tryMove,
    resolveAttack,
    retreatTo,
    submitExchange,
    advance,
    declineAdvance,
    exitMap,
    enterReinforcement,
    selectReserve,
    endPhase,
    isAk,
    akSupplyChoice,
    eligibleSupplies,
    landSupply,
    captureSupplyAction,
    aiSides,
    aiThinking,
    aiPaused,
    toggleAiPause,
    trails,
    trailSeg,
    trailWindow,
    cycleTrailWindow,
    inspectedHex,
    lastAiProposal,
    setAiSides,
    suggestion,
    suggest,
    acceptSuggestion,
    dismissSuggestion,
  };
}
