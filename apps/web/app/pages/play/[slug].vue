<script setup lang="ts">
import { INK } from "~/utils/mapInk";
import { printedStrength } from "@wargame/engine";

const route = useRoute();
const slug = computed(() => String(route.params.slug));

const G = useGame();
const {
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
  savedLogAvailable,
} = G;
const toast = useToast();
const board = ref();
const fileInput = ref<HTMLInputElement>();

// ?new=1 deep link: skip the resume prompt and start fresh
watch(
  savedLogAvailable,
  (v) => {
    if (v && route.query.new !== undefined) G.newGame();
  },
  { immediate: true },
);
const exchangeChosen = ref<Set<string>>(new Set());
const showVictory = ref(false);
const showRules = ref(false);

// ------------------------------------------------------- the AI opponent
const { aiSides, aiThinking, aiPaused, lastAiProposal, suggestion, akSupplyChoice } = G;
const akInfo = computed(() => {
  void version.value;
  const g = gate.value as unknown as { usablePorts?: (s: string) => Array<{ name: string; hex: [number, number] }>; s: { supplyPool?: Record<string, string[]>; mover: string; phase: string } };
  if (!G.isAk() || !g?.usablePorts) return null;
  return {
    ports: g.usablePorts(g.s.mover),
    poolCount: (g.s.supplyPool?.[g.s.mover] ?? []).length,
    supplies: G.eligibleSupplies(),
    defendersAllSupply: combatSel.value ? combatSel.value.defenders.every((d) => (d as { cls?: string }).cls === "supply") : false,
  };
});
const sideOrder = computed(() => gate.value?.spec.sideOrder ?? ["A", "B"]);
// changing the opponent mode restarts the game; ask first if one is underway
const pendingMode = ref<string | null>(null);
let pausedByModal = false;
function applyMode(v: string) {
  const [a, b] = sideOrder.value;
  if (v === "hotseat") G.setAiSides([]);
  else if (v === "watch") G.setAiSides([a!, b!]);
  else G.setAiSides([v.slice(3)]);
  G.newGame();
}
function dismissModeChange() {
  pendingMode.value = null;
  if (pausedByModal) {
    pausedByModal = false;
    if (aiPaused.value) G.toggleAiPause();
  }
}
function confirmModeChange() {
  const v = pendingMode.value!;
  pausedByModal = false;
  pendingMode.value = null;
  applyMode(v);
}
const opponentChoice = computed({
  get() {
    const s = aiSides.value;
    const [a, b] = sideOrder.value;
    if (s.size === 0) return "hotseat";
    if (s.size === 2) return "watch";
    return s.has(a!) ? `ai:${a}` : `ai:${b}`;
  },
  set(v: string) {
    if (v === opponentChoice.value) return;
    const progressed = !!gate.value?.log.some((e) => e.action && e.verdict?.legal);
    if (!progressed) {
      applyMode(v);
      return;
    }
    pendingMode.value = v;
    // hold the AI while the player decides
    if (!aiPaused.value && aiSides.value.size > 0) {
      G.toggleAiPause();
      pausedByModal = true;
    }
  },
});
const opponentItems = computed(() => {
  const [a, b] = sideOrder.value;
  return [
    { label: "Hotseat (both sides)", value: "hotseat" },
    { label: `Play ${a} — AI plays ${b}`, value: `ai:${b}` },
    { label: `Play ${b} — AI plays ${a}`, value: `ai:${a}` },
    { label: "Watch AI vs AI", value: "watch" },
  ];
});

function onSuggest() {
  const s = G.suggest();
  if (!s) {
    toast.add({ title: "No suggestion right now", description: "It may be the AI's turn, or nothing is actionable.", color: "neutral" });
  }
}

// camera-follow the AI
watch(lastAiProposal, (p) => {
  const g = gate.value;
  if (!p || !g) return;
  const a = p.action as Record<string, unknown>;
  const hex =
    (a.dest as [number, number] | undefined) ??
    (a.via as [number, number] | undefined) ??
    (p.action.type === "attack" && (p.action as { defenders: string[] }).defenders.length
      ? (() => {
          const d = g.unit((p.action as { defenders: string[] }).defenders[0]!);
          return d ? ([d.col, d.row] as [number, number]) : undefined;
        })()
      : undefined);
  if (hex) {
    const [x, y] = g.spec.grid.hexToPixel(hex[0], hex[1]);
    board.value?.centerOn?.(x, y);
  }
});

const gameTitle = computed(() => (gameJson.value?.name as string | undefined) ?? slug.value);
useHead({ title: computed(() => `${gameTitle.value} · Wargame Table`) });

const flow = computed(() => {
  void version.value;
  const g = gate.value;
  if (!g) return null;
  const actable =
    g.s.phase === "movement"
      ? Object.values(g.s.units).filter((u) => u.side === g.s.mover && !g.s.moved[u.id]).length
      : g.mandatoryTargets().length;
  const score = g.finalScore();
  return {
    turn: g.s.turn,
    label: g.scenario.game.turn_labels?.[g.s.turn - 1] ?? `GT ${g.s.turn}`,
    phase: g.s.phase,
    mover: g.s.mover,
    over: g.s.over,
    night: g.isNight(),
    actable,
    vp: score.vp,
    result: g.s.result,
    sides: g.spec.sideOrder,
  };
});

watch(
  () => flow.value?.over,
  (over) => {
    if (over) showVictory.value = true;
  },
);

const decision = computed(() => {
  void version.value;
  return gate.value?.pendingDecision() ?? null;
});

const retreatInfo = computed(() => {
  const d = decision.value;
  const g = gate.value;
  if (!g || d?.kind !== "retreat") return null;
  return { ...d.retreat, name: g.unit(d.retreat.unit)?.name ?? d.retreat.unit };
});

const exchangeInfo = computed(() => {
  const d = decision.value;
  const g = gate.value;
  if (!g || d?.kind !== "exchange") return null;
  const pool = d.exchange.pool.map((id) => g.unit(id)).filter(Boolean);
  const chosen = [...exchangeChosen.value].map((id) => g.unit(id)).filter(Boolean);
  const total = chosen.reduce((n, u) => n + printedStrength(u!), 0);
  return { ...d.exchange, poolUnits: pool, total };
});

const advanceInfo = computed(() => {
  const d = decision.value;
  const g = gate.value;
  if (!g || d?.kind !== "advance") return null;
  return {
    ...d.advance,
    hexNames: d.advance.hexes.map(([c, r]) => g.spec.hexKey(c, r)),
    candidateUnits: d.advance.candidates.map((id) => g.unit(id)).filter(Boolean),
  };
});

const selectedInfo = computed(() => {
  void version.value;
  const g = gate.value;
  const u = g && selectedId.value ? g.unit(selectedId.value) : null;
  if (!g || !u) return null;
  return {
    ...u,
    hexname: g.spec.grid.displayName(u.col, u.row),
    terrain: g.spec.hexTerrain(u.col, u.row) ?? "—",
    moved: !!g.s.moved[u.id],
    options: destinations.value.size,
    exits: [...g.exitOptions(u.id).entries()],
    canBombard: g.s.phase === "combat" && G.bombardTargets(u.id).size > 0,
  };
});

const combatSel = computed(() => {
  void version.value;
  const g = gate.value;
  if (!g || g.s.phase !== "combat" || defenderIds.value.length === 0) return null;
  const defenders = defenderIds.value.map((id) => g.unit(id)).filter(Boolean);
  if (!defenders.length) return null;
  return {
    defenders,
    eligible: G.eligibleAttackers(),
    bombardiers: G.eligibleBombardiers(),
    chosenA: attackerIds.value,
    chosenB: bombardingIds.value,
    odds: G.oddsPreview(),
    declarable: G.declarableOdds(),
  };
});

const reinforcements = computed(() => {
  void version.value;
  const g = gate.value;
  if (!g || g.s.phase !== "movement") return [];
  return g.dueReinforcements(g.s.mover);
});

function onEndPhase() {
  const v = G.endPhase();
  if (!v.legal) toast.add({ title: "Proposal rejected", description: v.reasons.join(" "), color: "error", icon: "i-lucide-shield-x" });
}

function onLand(port) {
  const v = G.landSupply(port);
  if (!v.legal) toast.add({ title: "Landing rejected", description: v.reasons.join(" "), color: "error" });
  else toast.add({ title: "Supply landed", color: "success", icon: "i-lucide-anchor" });
}
function onCapture() {
  const atk = [...attackerIds.value][0];
  const sup = defenderIds.value[0];
  if (!atk || !sup) return;
  const v = G.captureSupplyAction(atk, sup);
  if (!v.legal) toast.add({ title: "Capture rejected", description: v.reasons.join(" "), color: "error" });
}

function onResolve() {
  const v = G.resolveAttack();
  exchangeChosen.value = new Set();
  if (!v.legal) {
    toast.add({ title: "Attack rejected", description: v.reasons.join(" "), color: "error", icon: "i-lucide-shield-x" });
  } else if (v.combat) {
    toast.add({
      title: `${v.combat.declared ?? v.combat.odds} · die ${v.combat.die} → ${v.combat.result}`,
      description: v.combat.resultText,
      color: v.combat.result.startsWith("D") ? "success" : "warning",
      icon: "i-lucide-dices",
    });
  }
}

function toggleExchange(id: string) {
  const next = new Set(exchangeChosen.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  exchangeChosen.value = next;
}

function onSubmitExchange() {
  const v = G.submitExchange([...exchangeChosen.value]);
  if (!v.legal) toast.add({ title: "Losses rejected", description: v.reasons.join(" "), color: "error" });
  else exchangeChosen.value = new Set();
}

async function onLoadFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const err = await G.loadFromFile(file);
  if (err) toast.add({ title: "Load failed — log did not verify", description: err, color: "error" });
  else toast.add({ title: "Game loaded and re-verified", color: "success", icon: "i-lucide-shield-check" });
  (e.target as HTMLInputElement).value = "";
}

const menuItems = computed(() => [
  [
    { label: "Save game (.jsonl)", icon: "i-lucide-download", onSelect: () => G.saveToFile() },
    { label: "Load game…", icon: "i-lucide-upload", onSelect: () => fileInput.value?.click() },
  ],
  [
    { label: "Undo last action", icon: "i-lucide-undo-2", onSelect: () => G.undo() },
    { label: "Replay viewer", icon: "i-lucide-film", onSelect: () => G.startReplay() },
  ],
  [{ label: "New game", icon: "i-lucide-refresh-cw", onSelect: () => G.newGame() }],
]);

const sideColor = (side?: string) => INK.side[side ?? ""]?.fill ?? "#666";

// legends are built from what the loaded terrain actually contains
// labels here, colors in INK.terrain — the board and the legend share one palette
const TERRAIN_LABELS: Record<string, string> = {
  clear: "Clear",
  forest: "Forest",
  rough: "Rough",
  forest_rough: "Forest + rough",
  water: "Water (impassable)",
  ferry_water: "Ferry crossing",
  sea: "Sea (impassable)",
  escarpment: "Escarpment (defense ×2)",
  fortress: "Fortress (defense ×2)",
  homebase: "Home base (supplies enter)",
  qattara: "Qattara Depression (impassable)",
  qattara_partial: "Qattara fringe",
};
const terrainKey = computed(() => {
  const hexes = G.spec.value?.terrain?.hexes ?? {};
  const present = new Set(Object.values(hexes).map((v) => v.t));
  present.delete("offmap");
  const known = Object.keys(TERRAIN_LABELS).filter((t) => present.has(t));
  const unknown = [...present].filter((t) => !TERRAIN_LABELS[t]).sort();
  return [
    ...known.map((t) => ({ label: TERRAIN_LABELS[t]!, swatch: INK.terrain[t] ?? "#999" })),
    ...unknown.map((t) => ({ label: t.replace(/_/g, " "), swatch: INK.terrain[t] ?? "#999" })),
  ];
});
const LINE_META: Array<{ flag: string; label: string; color: string; dash: string }> = [
  { flag: "road", label: "Road", color: INK.road, dash: "" },
  { flag: "trail", label: "Trail", color: INK.trail, dash: "7,6" },
  { flag: "creek", label: "Creek (no crossing)", color: INK.creek, dash: "" },
  { flag: "ford", label: "Ford (+1 MP)", color: INK.ford, dash: "3,3" },
  { flag: "bridge", label: "Bridge", color: INK.bridge, dash: "" },
  { flag: "water", label: "Water hexside (no ZOC, no attack)", color: INK.waterSide, dash: "" },
  { flag: "qattara", label: "Qattara edge", color: INK.qattaraSide, dash: "3,3" },
];
const lineKey = computed(() => {
  const sides = (G.spec.value?.terrain as { sides?: Record<string, Record<string, unknown>> } | null)?.sides ?? {};
  const flags = new Set<string>();
  for (const v of Object.values(sides)) for (const k of Object.keys(v)) flags.add(k);
  return LINE_META.filter((e) => flags.has(e.flag));
});

// every counter on the clicked hex, for studying stacks (works while paused)
const stackInfo = computed(() => {
  void version.value;
  const g = gate.value;
  const h = G.inspectedHex.value;
  if (!g || !h) return [];
  return Object.values(g.s.units)
    .filter((u) => u.col === h[0] && u.row === h[1])
    .map((u) => ({
      id: u.id,
      side: u.side,
      name: u.name,
      att: u.att,
      dfn: u.dfn,
      ma: u.ma,
      spent:
        g.s.phase === "movement"
          ? g.s.moved[u.id]
            ? "moved"
            : ""
          : g.s.unitsAttacked.includes(u.id)
            ? "fought"
            : g.s.advancedUnits.includes(u.id)
              ? "advanced"
              : "",
    }));
});
const stackTotals = computed(() => stackInfo.value.reduce((m, u) => ({ att: m.att + u.att, dfn: m.dfn + u.dfn }), { att: 0, dfn: 0 }));
const stackHexName = computed(() => {
  const h = G.inspectedHex.value;
  return h && gate.value ? gate.value.spec.hexKey(h[0], h[1]) : "";
});

const guidance = computed(() => {
  const f = flow.value;
  if (!f || f.over) return null;
  if (replayGate.value) return "Replay — the slider scrubs the log; Live returns to the game";
  if (aiPaused.value) return "AI paused — look around freely · Space resumes";
  if (aiSides.value.size === 2) return "Watching AI vs AI · Space pauses";
  const d = decision.value;
  if (d?.kind === "retreat") return `${d.retreat.side} must retreat ${retreatInfo.value?.name}: click a lit hex [7.71]`;
  if (d?.kind === "exchange") return "Choose the exchange losses in the panel [7.6]";
  if (d?.kind === "advance") return "Advance after combat: choose in the panel, or decline [7.75]";
  if (pendingEntry.value) return pendingEntry.value.via ? "Click an onward hex, or the entry hex again to hold position" : "Click a lit entry hex [15.0]";
  if (f.phase === "movement") return "Click a counter, then a lit hex · drag to pan · N next unit";
  return "Click an enemy to target it · your units toggle in/out · artillery can bombard at range";
});
</script>

<template>
  <div>
    <div class="h-screen flex flex-col" style="background: var(--table)">
      <header
        class="flex items-center gap-3 px-4 h-14 shrink-0 border-b"
        style="background: var(--table-raised); border-color: var(--table-edge)"
      >
        <NuxtLink to="/" class="text-stone-400 hover:text-stone-200" aria-label="All games">
          <UIcon name="i-lucide-library" class="size-4 align-middle" />
        </NuxtLink>
        <h1 class="masthead text-[15px] text-[#e5dcc3] truncate max-w-[34rem]">{{ gameTitle }}</h1>
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-book-open" @click="showRules = true">
          Rules
        </UButton>

        <div class="ml-auto flex items-center gap-3">
          <template v-if="flow">
            <span v-if="aiThinking" class="flex items-center gap-1 text-[11px] text-amber-200/90">
              <UIcon name="i-lucide-loader-circle" class="size-3.5 animate-spin" /> AI
            </span>
            <UButton
              v-if="aiPaused"
              size="xs"
              color="warning"
              variant="soft"
              icon="i-lucide-play"
              title="Space also resumes"
              @click="G.toggleAiPause()"
            >
              AI paused
            </UButton>
            <UButton
              v-else-if="aiSides.size > 0 && !flow.over"
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-lucide-pause"
              title="Pause the AI (Space)"
              aria-label="Pause the AI"
              @click="G.toggleAiPause()"
            />
            <UButton
              size="xs"
              color="neutral"
              :variant="G.trailWindow.value > 0 ? 'soft' : 'ghost'"
              icon="i-lucide-route"
              :title="`Movement trails: ${['off', 'last player turn', 'last 2 player turns', 'last 3 player turns'][G.trailWindow.value]} — click to change`"
              @click="G.cycleTrailWindow()"
            >
              {{ G.trailWindow.value > 0 ? G.trailWindow.value : "" }}
            </UButton>
            <USelect
              v-model="opponentChoice"
              :items="opponentItems"
              size="xs"
              class="w-44"
              :disabled="!!replayGate"
              aria-label="Opponent"
            />
            <UButton
              v-if="aiSides.size < 2"
              size="xs"
              color="neutral"
              variant="outline"
              icon="i-lucide-lightbulb"
              :disabled="!!replayGate || flow.over"
              @click="onSuggest"
            >
              Suggest
            </UButton>
            <span class="masthead text-[10px] text-[#8d8168] hidden lg:inline" title="live victory points">
              VP <span class="text-[#c9bfa4]">{{ flow.sides[0][0] }} {{ flow.vp[flow.sides[0]] ?? 0 }} · {{ flow.sides[1][0] }} {{ flow.vp[flow.sides[1]] ?? 0 }}</span>
            </span>
            <UBadge variant="subtle" color="neutral" class="masthead text-[10px]">
              {{ flow.label }}{{ flow.night ? " ☾" : "" }}
            </UBadge>
            <span
              class="masthead text-[11px] px-2 py-1 rounded whitespace-nowrap"
              :style="{ background: sideColor(flow.mover), color: '#f4f2ea' }"
            >
              {{ flow.over ? "Game over" : `${flow.mover} · ${flow.phase}` }}
            </span>
            <UButton
              size="sm"
              :color="flow.actable === 0 && !flow.over ? 'primary' : 'neutral'"
              :variant="flow.actable === 0 && !flow.over ? 'solid' : 'outline'"
              :icon="flow.phase === 'movement' ? 'i-lucide-flag' : 'i-lucide-swords'"
              :disabled="flow.over || !!replayGate"
              @click="onEndPhase"
            >
              {{ flow.phase === "movement" ? "End movement" : "End combat" }}
            </UButton>
          </template>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="viewMode === 'art' ? 'i-lucide-map' : 'i-lucide-grid-3x3'"
            @click="viewMode = viewMode === 'art' ? 'data' : 'art'"
          >
            {{ viewMode === "art" ? "Art" : "Data" }}
          </UButton>
          <div class="flex items-center gap-1">
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-zoom-in" aria-label="Zoom in" @click="board?.zoomIn()" />
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-zoom-out" aria-label="Zoom out" @click="board?.zoomOut()" />
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-maximize" aria-label="Fit map" @click="board?.fit()" />
          </div>
          <UDropdownMenu :items="menuItems">
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-menu" aria-label="Game menu" />
          </UDropdownMenu>
          <input ref="fileInput" type="file" accept=".jsonl,.log,.txt" class="hidden" @change="onLoadFile" />
        </div>
      </header>

      <div class="flex flex-1 min-h-0">
        <main class="flex-1 min-w-0 relative">
          <GameBoard ref="board" :key="slug" :slug="slug" />
          <ReplayBar />
          <p
            v-if="ready && guidance"
            class="absolute top-2 left-1/2 -translate-x-1/2 text-[11px] text-[#d8cdaf] bg-black/45 px-3 py-1 rounded-full pointer-events-none whitespace-nowrap"
          >
            {{ guidance }}
          </p>
        </main>

        <aside
          class="w-80 shrink-0 border-l flex flex-col min-h-0"
          style="background: var(--table-raised); border-color: var(--table-edge)"
        >
          <!-- suggested move -->
          <section v-if="suggestion" class="p-3 border-b bg-teal-950/30" style="border-color: var(--table-edge)">
            <p class="rail-label mb-1.5 !text-teal-300/90">Suggested move</p>
            <p class="text-xs text-stone-200 mb-2">{{ suggestion.rationale }}</p>
            <div class="flex gap-2">
              <UButton size="xs" color="primary" icon="i-lucide-check" @click="G.acceptSuggestion()">Do it</UButton>
              <UButton size="xs" color="neutral" variant="outline" @click="G.dismissSuggestion()">Dismiss</UButton>
            </div>
          </section>

          <!-- pending decision panels -->
          <section v-if="retreatInfo" class="p-3 border-b" style="border-color: var(--table-edge)">
            <p class="rail-label mb-2">Retreat — {{ retreatInfo.side }}</p>
            <p class="text-xs text-stone-300 mb-2">
              <b>{{ retreatInfo.name }}</b> must retreat one hex, out of all enemy ZOCs [7.71]. Click a lit hex.
            </p>
            <div class="flex flex-wrap gap-1">
              <UButton
                v-for="k in retreatInfo.open"
                :key="k"
                size="xs"
                color="success"
                variant="soft"
                @click="G.retreatTo(retreatInfo!.unit, gate!.spec.grid.parseHexnum(k))"
              >
                {{ k }}
              </UButton>
              <UButton
                v-for="k in retreatInfo.displace"
                :key="k"
                size="xs"
                color="warning"
                variant="soft"
                :title="'displaces the occupant [7.8]'"
                @click="G.retreatTo(retreatInfo!.unit, gate!.spec.grid.parseHexnum(k))"
              >
                {{ k }} ⇄
              </UButton>
            </div>
          </section>

          <section v-else-if="exchangeInfo" class="p-3 border-b" style="border-color: var(--table-edge)">
            <p class="rail-label mb-2">Exchange losses — {{ exchangeInfo.side }}</p>
            <p class="text-xs text-stone-300 mb-2">
              Choose participating units totaling at least <b>{{ exchangeInfo.required }}</b> printed strength [7.6].
            </p>
            <div class="flex flex-wrap gap-1 mb-2">
              <button
                v-for="u in exchangeInfo.poolUnits"
                :key="u!.id"
                class="px-1.5 py-0.5 rounded text-[11px] border transition-colors"
                :class="exchangeChosen.has(u!.id)
                  ? 'border-red-400/80 bg-red-400/15 text-red-100'
                  : 'border-stone-600 text-stone-400 hover:border-stone-400'"
                @click="toggleExchange(u!.id)"
              >
                {{ u!.name }} ({{ printedStrength(u!) }})
              </button>
            </div>
            <p class="text-xs mb-2" :class="exchangeInfo.total >= exchangeInfo.required ? 'text-emerald-300' : 'text-stone-400'">
              chosen {{ exchangeInfo.total }} / {{ exchangeInfo.required }}
            </p>
            <UButton size="sm" color="primary" class="w-full justify-center" icon="i-lucide-skull" @click="onSubmitExchange">
              Remove chosen units
            </UButton>
          </section>

          <section v-else-if="advanceInfo" class="p-3 border-b" style="border-color: var(--table-edge)">
            <p class="rail-label mb-2">Advance after combat — {{ advanceInfo.side }}</p>
            <p class="text-xs text-stone-300 mb-2">
              Hex <span class="font-mono">{{ advanceInfo.hexNames.join(", ") }}</span> was vacated — ONE victorious unit may advance [7.75].
            </p>
            <div class="flex flex-col gap-1.5">
              <template v-for="u in advanceInfo.candidateUnits" :key="u!.id">
                <UButton
                  v-for="(hex, hi) in advanceInfo.hexes"
                  :key="u!.id + hi"
                  size="xs"
                  color="primary"
                  variant="soft"
                  icon="i-lucide-move-up-right"
                  @click="G.advance(u!.id, hex)"
                >
                  Advance {{ u!.name }}<template v-if="advanceInfo.hexes.length > 1"> → {{ advanceInfo.hexNames[hi] }}</template>
                </UButton>
              </template>
              <UButton size="xs" color="neutral" variant="outline" @click="G.declineAdvance()">Decline</UButton>
            </div>
          </section>

          <!-- combat builder -->
          <section v-else-if="combatSel" class="p-3 border-b" style="border-color: var(--table-edge)">
            <p class="rail-label mb-2">{{ combatSel.chosenA.size === 0 && combatSel.chosenB.size > 0 ? "Bombardment" : "Attack" }}</p>
            <div class="text-xs text-stone-300">
              <p class="mb-1">
                Defending
                <span class="font-mono text-stone-200">{{ gate!.spec.hexKey(combatSel.defenders[0]!.col, combatSel.defenders[0]!.row) }}</span>:
                <b>{{ combatSel.defenders.map((d) => d!.name).join(", ") }}</b>
              </p>
              <template v-if="combatSel.eligible.length">
                <p class="rail-label !text-[9px] mt-2 mb-1">Adjacent attackers</p>
                <div class="flex flex-wrap gap-1">
                  <button
                    v-for="u in combatSel.eligible"
                    :key="u.id"
                    class="px-1.5 py-0.5 rounded text-[11px] border transition-colors"
                    :class="combatSel.chosenA.has(u.id)
                      ? 'border-amber-400/80 bg-amber-400/15 text-amber-100'
                      : 'border-stone-600 text-stone-400 hover:border-stone-400'"
                    @click="G.toggleAttacker(u.id)"
                  >
                    {{ u.name }} ({{ u.att }})
                  </button>
                </div>
              </template>
              <template v-if="combatSel.bombardiers.length">
                <p class="rail-label !text-[9px] mt-2 mb-1">Bombarding artillery [8.2]</p>
                <div class="flex flex-wrap gap-1">
                  <button
                    v-for="u in combatSel.bombardiers"
                    :key="u.id"
                    class="px-1.5 py-0.5 rounded text-[11px] border border-dashed transition-colors"
                    :class="combatSel.chosenB.has(u.id)
                      ? 'border-amber-400/80 bg-amber-400/15 text-amber-100'
                      : 'border-stone-600 text-stone-400 hover:border-stone-400'"
                    @click="G.toggleBombardier(u.id)"
                  >
                    {{ u.name }} ({{ u.att }})
                  </button>
                </div>
              </template>
              <div v-if="combatSel.odds" class="mt-3 flex items-center gap-2">
                <span class="font-mono text-lg text-amber-200">{{ declaredOdds ?? combatSel.odds.column }}</span>
                <span class="text-stone-400">
                  {{ combatSel.odds.att }} vs {{ combatSel.odds.def }}
                  <template v-if="combatSel.odds.mult > 1"> (doubled)</template>
                </span>
              </div>
              <p v-if="combatSel.odds?.reason" class="text-[10px] text-stone-500 mt-0.5">{{ combatSel.odds.reason }}</p>
              <div v-if="combatSel.declarable.length > 1" class="mt-1.5 flex items-center gap-1.5">
                <span class="rail-label !text-[9px]">Declare lower [7.9]</span>
                <select
                  class="bg-black/30 border border-stone-600 rounded text-[11px] px-1 py-0.5 text-stone-200"
                  :value="declaredOdds ?? combatSel.odds!.column"
                  @change="declaredOdds = ($event.target as HTMLSelectElement).value === combatSel!.odds!.column ? null : ($event.target as HTMLSelectElement).value"
                >
                  <option v-for="c in [...combatSel.declarable].reverse()" :key="c" :value="c">{{ c }}</option>
                </select>
              </div>
              <div v-if="akInfo && akInfo.supplies.length" class="mt-1.5 flex items-center gap-1.5">
                <span class="rail-label !text-[9px]">Sustaining supply [14.1]</span>
                <select
                  class="bg-black/30 border border-stone-600 rounded text-[11px] px-1 py-0.5 text-stone-200"
                  :value="akSupplyChoice ?? akInfo.supplies[0]?.id"
                  @change="akSupplyChoice = ($event.target as HTMLSelectElement).value"
                >
                  <option v-for="su in akInfo.supplies" :key="su.id" :value="su.id">{{ su.name }}</option>
                </select>
              </div>
              <p v-if="akInfo && !akInfo.supplies.length && combatSel.odds && combatSel.odds.column !== '1-3'" class="text-[10px] text-red-300/80 mt-1">
                No supply within the 5-hex route — attacks at 1-2 or better will be rejected [14.2]
              </p>
              <UButton
                v-if="akInfo?.defendersAllSupply"
                class="mt-2 w-full justify-center"
                size="sm"
                color="warning"
                icon="i-lucide-package"
                @click="onCapture"
              >
                Capture the supply [15.x]
              </UButton>
              <UButton
                v-else
                class="mt-2 w-full justify-center"
                size="sm"
                color="primary"
                icon="i-lucide-dices"
                :disabled="!combatSel.odds"
                @click="onResolve"
              >
                Resolve
              </UButton>
            </div>
          </section>

          <!-- unit inspector -->
          <section v-else class="p-3 border-b" style="border-color: var(--table-edge)">
            <template v-if="stackInfo.length > 1">
              <p class="rail-label mb-2">
                Stack at {{ stackHexName }} · {{ stackInfo.length }} counters
                · Σ {{ stackTotals.att }}-{{ stackTotals.dfn }}
              </p>
              <div class="flex flex-col gap-1 mb-3">
                <button
                  v-for="u in stackInfo"
                  :key="u.id"
                  class="flex items-center gap-2 px-2 py-1 rounded text-left text-xs border transition-colors"
                  :class="u.id === selectedId
                    ? 'border-amber-300/70 bg-amber-300/10 text-stone-100'
                    : 'border-stone-700 text-stone-300 hover:border-stone-500'"
                  @click="G.select(u.id === selectedId ? null : u.id)"
                >
                  <span class="inline-block w-3 h-3 rounded-[2px] border border-black/40 shrink-0" :style="{ background: sideColor(u.side) }" />
                  <span class="flex-1 truncate">{{ u.name }}</span>
                  <span class="font-mono text-stone-400">{{ u.att }}-{{ u.dfn }}-{{ u.ma }}</span>
                  <span v-if="u.spent" class="text-[9px] uppercase tracking-wide text-stone-500">{{ u.spent }}</span>
                </button>
              </div>
            </template>
            <p v-else class="rail-label mb-2">Unit</p>
            <div v-if="selectedInfo" class="text-stone-200">
              <div class="flex items-center gap-2">
                <span class="inline-block w-3.5 h-3.5 rounded-[3px] border border-black/40" :style="{ background: sideColor(selectedInfo.side) }" />
                <span class="font-medium text-sm">{{ selectedInfo.name }}</span>
              </div>
              <dl class="grid grid-cols-3 gap-1.5 mt-3 text-center">
                <div class="bg-black/25 rounded p-1.5">
                  <dt class="rail-label !text-[9px]">Attack</dt>
                  <dd class="text-lg font-semibold">{{ selectedInfo.att }}</dd>
                </div>
                <div class="bg-black/25 rounded p-1.5">
                  <dt class="rail-label !text-[9px]">Defense</dt>
                  <dd class="text-lg font-semibold">{{ selectedInfo.dfn }}</dd>
                </div>
                <div class="bg-black/25 rounded p-1.5">
                  <dt class="rail-label !text-[9px]">Move</dt>
                  <dd class="text-lg font-semibold">{{ selectedInfo.ma }}</dd>
                </div>
              </dl>
              <p class="mt-2.5 text-xs text-stone-400">
                Hex <span class="font-mono text-stone-300">{{ selectedInfo.hexname }}</span> · {{ selectedInfo.terrain }}
                <template v-if="selectedInfo.cls"> · {{ selectedInfo.cls }}</template>
              </p>
              <p v-if="flow?.phase === 'movement'" class="text-xs mt-1" :class="selectedInfo.moved ? 'text-stone-500' : 'text-amber-200/90'">
                {{ selectedInfo.moved ? "Already moved this phase" : `${selectedInfo.options} legal destinations lit` }}
              </p>
              <p v-if="selectedInfo.canBombard" class="text-xs mt-1 text-red-300/90">
                Bombardment targets ringed on the map — click one [8.1]
              </p>
              <UButton
                v-for="[k, cost] in selectedInfo.exits"
                :key="k"
                size="xs"
                color="primary"
                variant="soft"
                icon="i-lucide-log-out"
                class="mt-2"
                @click="G.exitMap(selectedInfo!.id, gate!.spec.grid.parseHexnum(k))"
              >
                Exit via {{ k }} ({{ cost }} MP) [16.1]
              </UButton>
            </div>
            <p v-else-if="stackInfo.length <= 1" class="text-xs text-stone-400">
              {{ flow?.phase === "combat" ? "Click an enemy counter to build an attack — or your artillery to bombard." : "Select a counter to inspect it." }}
            </p>
          </section>

          <!-- reinforcements tray -->
          <section v-if="reinforcements.length" class="p-3 border-b" style="border-color: var(--table-edge)">
            <p class="rail-label mb-2">Reinforcements due [15.0]</p>
            <div class="flex flex-wrap gap-1">
              <button
                v-for="r in reinforcements"
                :key="r.id"
                class="px-1.5 py-0.5 rounded text-[11px] border transition-colors"
                :class="pendingEntry?.unit === r.id
                  ? 'border-sky-400/80 bg-sky-400/15 text-sky-100'
                  : 'border-stone-600 text-stone-400 hover:border-stone-400'"
                @click="G.selectReserve(pendingEntry?.unit === r.id ? null : r.id)"
              >
                {{ r.slot }}
              </button>
            </div>
          </section>

          <section v-if="akInfo && flow?.phase === 'movement' && akInfo.poolCount > 0 && akInfo.ports.length" class="p-3 border-b" style="border-color: var(--table-edge)">
            <p class="rail-label mb-2">Supply convoy [12.4] · {{ akInfo.poolCount }} in the pool</p>
            <div class="flex flex-wrap gap-1.5">
              <UButton v-for="pt in akInfo.ports" :key="pt.name" size="xs" color="neutral" variant="soft" icon="i-lucide-anchor" @click="onLand(pt.hex)">
                Land at {{ pt.name }}
              </UButton>
            </div>
          </section>

          <section class="p-3 flex-1 min-h-0 overflow-y-auto">
            <p class="rail-label mb-2">The gate</p>
            <VerdictLog />
          </section>

          <section class="p-3 border-t" style="border-color: var(--table-edge)">
            <p class="rail-label mb-2">Terrain key</p>
            <div class="grid grid-cols-2 gap-x-3 gap-y-1">
              <div v-for="t in terrainKey" :key="t.label" class="flex items-center gap-2 text-xs text-stone-300">
                <span class="inline-block w-3 h-3 rounded-[2px] border border-black/30" :style="{ background: t.swatch }" />{{ t.label }}
              </div>
              <div v-for="l in lineKey" :key="l.label" class="flex items-center gap-2 text-xs text-stone-300">
                <svg width="14" height="6" class="shrink-0"><line x1="0" y1="3" x2="14" y2="3" :stroke="l.color" stroke-width="2.5" :stroke-dasharray="l.dash" /></svg>
                {{ l.label }}
              </div>
            </div>
          </section>
        </aside>
      </div>
    </div>

    <RulesPanel v-model:open="showRules" />

    <!-- resume prompt -->
    <UModal :open="savedLogAvailable" :dismissible="false" title="Saved game found">
      <template #body>
        <p class="text-sm text-stone-300">A saved game exists for this scenario. Resume it, or start fresh?</p>
      </template>
      <template #footer>
        <div class="flex gap-2 justify-end w-full">
          <UButton color="neutral" variant="outline" @click="G.newGame()">New game</UButton>
          <UButton color="primary" icon="i-lucide-play" @click="G.resumeSaved()">Resume (re-verified)</UButton>
        </div>
      </template>
    </UModal>

    <!-- opponent-mode change restarts the game -->
    <UModal :open="!!pendingMode" title="Start a new game?" @update:open="dismissModeChange()">
      <template #body>
        <p class="text-sm text-stone-300">
          Changing the opponent mode restarts the game from the beginning — the current game will be lost.
          (The log stays in your save file if you exported one.)
        </p>
      </template>
      <template #footer>
        <div class="flex gap-2 justify-end w-full">
          <UButton color="neutral" variant="outline" @click="dismissModeChange()">Keep playing</UButton>
          <UButton color="primary" icon="i-lucide-refresh-cw" @click="confirmModeChange()">
            Start new game
          </UButton>
        </div>
      </template>
    </UModal>

    <!-- victory -->
    <UModal v-model:open="showVictory" title="Game over">
      <template #body>
        <div v-if="flow?.result" class="text-sm text-stone-200">
          <p class="masthead text-amber-200 text-base mb-3">
            {{ flow.result.winner ? `${flow.result.winner} wins` : "A draw" }} —
            {{ flow.sides.map((s) => `${s} ${flow!.result!.vp[s]}`).join(" · ") }} VP
          </p>
          <div v-for="side in flow.sides" :key="side" class="mb-2">
            <p class="rail-label">{{ side }}</p>
            <ul class="text-xs text-stone-300">
              <li v-for="(v, what) in flow.result.breakdown[side]" :key="what">{{ what }}: {{ v }}</li>
            </ul>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="flex gap-2 justify-end w-full">
          <UButton color="neutral" variant="outline" icon="i-lucide-film" @click="showVictory = false; G.startReplay(0)">Watch replay</UButton>
          <UButton color="primary" icon="i-lucide-refresh-cw" @click="showVictory = false; G.newGame()">New game</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
