<script setup lang="ts">
/**
 * The gate speaks: renders the tail of the append-only log — actions with
 * verdicts, auto events (forced retreats, eliminations), and game over.
 * Rejected proposals can be hidden from DISPLAY (one by one, or all at once);
 * the log itself is append-only and keeps everything.
 */
import type { LogEntry, TurnGate } from "@wargame/engine";

const { gate, version } = useGame();

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const withCites = (s: string) =>
  esc(s).replace(/\[[0-9][0-9.]*[a-zA-Z/. 0-9]*\]/g, (m) => `<span class="cite">${m}</span>`);

interface AnyAction {
  type: string;
  unit?: string;
  dest?: [number, number];
  via?: [number, number];
  port?: [number, number];
  attackers?: string[];
  defenders?: string[];
  bombarding?: string[];
  units?: string[];
  supply?: string;
  defender?: string;
  sub?: string;
}

function summarize(g: TurnGate, e: LogEntry): string {
  const a = e.action as unknown as AnyAction;
  const name = (id: string) => g.unit(id)?.name ?? id;
  const hex = (h: [number, number]) => g.spec.hexKey(h[0], h[1]);
  switch (a.type) {
    case "move":
      return `${name(a.unit!)} → ${hex(a.dest!)}`;
    case "enter":
      return `${name(a.unit!)} arrives at ${hex(a.via!)}${a.dest ? ` → ${hex(a.dest)}` : ""}`;
    case "exit":
      return `${name(a.unit!)} exits the map via ${hex(a.via!)}`;
    case "attack": {
      const kind = a.attackers!.length === 0 ? "bombard" : a.bombarding?.length ? "attack (+arty)" : "attack";
      return `${a.attackers!.concat(a.bombarding ?? []).map(name).join(", ")} ${kind} ${a.defenders!.map(name).join(", ")}`;
    }
    case "battle":
      return `${a.attackers!.map(name).join(", ")} attack ${a.defenders!.map(name).join(", ")}${a.supply ? ` · supply ${name(a.supply)}` : ""}`;
    case "declare_av":
      return `AUTOMATIC VICTORY declared on ${name(a.defender!)}`;
    case "land_supply":
      return `${e.side} lands a supply at ${hex(a.port!)}`;
    case "destroy_supply":
      return `${name(a.unit!)} destroyed by its owner`;
    case "capture_supply":
      return `${name(a.unit!)} takes ${name(a.supply!)}`;
    case "forced_elim":
      return `${name(a.unit!)} cannot attack at legal odds — removed`;
    case "replace":
      return `${name(a.unit!)} returns as a replacement at ${hex(a.port!)}`;
    case "substitute":
      return `${a.units!.map(name).join(" + ")} → substitute counter`;
    case "breakdown":
      return `${a.sub ? name(a.sub) : "substitute"} breaks down into components`;
    case "retreat_to":
      return `${name(a.unit!)} retreats to ${hex(a.dest!)}`;
    case "exchange_losses":
      return `exchange losses: ${a.units!.map(name).join(", ")}`;
    case "advance":
      return `${name(a.unit!)} advances after combat`;
    case "decline_advance":
      return `${e.side} declines the advance`;
    case "end_movement":
      return `${e.side} ends movement`;
    case "end_combat":
      return `${e.side} ends combat`;
    default:
      return JSON.stringify(a);
  }
}

// display-only filters — the underlying log keeps every entry
const dismissed = ref<Set<number>>(new Set());
const hideRejected = ref(false);
onMounted(() => {
  hideRejected.value = localStorage.getItem("wargame:hideRejected") === "1";
});
function toggleHideRejected() {
  hideRejected.value = !hideRejected.value;
  localStorage.setItem("wargame:hideRejected", hideRejected.value ? "1" : "0");
}
function dismiss(n: number) {
  dismissed.value.add(n);
  dismissed.value = new Set(dismissed.value);
}

const all = computed(() => {
  void version.value;
  const g = gate.value;
  if (!g) return [];
  return g.log
    .slice(-60)
    .filter((e) => e.action || e.event === "auto" || e.event === "game_over")
    .reverse()
    .map((e) => ({
      n: e.n,
      event: e.event,
      note: e.note,
      score: e.score,
      verdict: e.verdict,
      summary: e.action ? summarize(g, e) : (e.note ?? ""),
    }));
});
const rejectedCount = computed(() => all.value.filter((e) => e.verdict && !e.verdict.legal).length);
const entries = computed(() =>
  all.value.filter((e) => {
    const rejected = e.verdict && !e.verdict.legal;
    if (!rejected) return true;
    return !hideRejected.value && !dismissed.value.has(e.n);
  }),
);
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <div v-if="rejectedCount > 0" class="flex items-center justify-between">
      <span class="text-[10px] uppercase tracking-wider text-stone-500">{{ rejectedCount }} rejected</span>
      <UButton
        size="xs"
        variant="ghost"
        color="neutral"
        :icon="hideRejected ? 'i-lucide-eye' : 'i-lucide-eye-off'"
        @click="toggleHideRejected"
      >
        {{ hideRejected ? "Show" : "Hide" }}
      </UButton>
    </div>
    <p v-if="entries.length === 0 && rejectedCount === 0" class="text-xs text-stone-400">
      Every proposal — accepted or rejected — prints here with the gate's verdict.
    </p>
    <TransitionGroup name="chit">
      <div
        v-for="e in entries"
        :key="e.n"
        class="chit"
        :class="{
          'chit-rejected': e.verdict && !e.verdict.legal,
          'chit-auto': e.event === 'auto',
          'chit-final': e.event === 'game_over',
        }"
      >
        <template v-if="e.event === 'game_over'">
          <b>GAME OVER — {{ e.score?.winner ? `${e.score.winner} wins` : "a draw" }}</b>
          <div v-for="(vp, side) in e.score?.vp" :key="side">{{ side }}: {{ vp }} VP</div>
        </template>
        <template v-else-if="e.event === 'auto'">
          <span>⚙</span> <span v-html="withCites(e.note ?? '')" />
        </template>
        <template v-else>
          <button
            v-if="!e.verdict!.legal"
            class="chit-dismiss"
            title="Hide this message (it stays in the log)"
            @click="dismiss(e.n)"
          >
            ✕
          </button>
          <span>{{ e.verdict!.legal ? "✓" : "✗" }} {{ e.summary }}</span>
          <span v-if="e.verdict!.legal && e.verdict!.cost !== undefined"> · {{ e.verdict!.cost }} MP</span>
          <div v-if="e.verdict!.combat" class="mt-0.5">
            <b>{{ e.verdict!.combat.declared ?? e.verdict!.combat.odds }}</b>
            <template v-if="e.verdict!.combat.declared"> (declared, true {{ e.verdict!.combat.odds }})</template>
            ({{ e.verdict!.combat.attTotal }} vs {{ e.verdict!.combat.defTotal }})
            · die <b>{{ e.verdict!.combat.die }}</b> → <b>{{ e.verdict!.combat.result }}</b>
            <div class="opacity-80" v-html="withCites(e.verdict!.combat.resultText)" />
            <div v-if="e.verdict!.combat.eliminated.length" class="opacity-80">
              eliminated: {{ e.verdict!.combat.eliminated.length }} unit(s)
            </div>
          </div>
          <div v-if="!e.verdict!.legal" v-html="withCites(e.verdict!.reasons.join(' '))" />
        </template>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.chit-enter-active {
  transition: all 0.18s ease-out;
}
.chit-enter-from {
  opacity: 0;
  transform: translateY(-4px);
}
.chit-auto {
  border-left-color: #7a6b9d;
  background: color-mix(in srgb, #7a6b9d 12%, transparent);
}
.chit-final {
  border-left-color: #e8b04b;
  background: color-mix(in srgb, #e8b04b 14%, transparent);
  font-size: 12.5px;
}
.chit-rejected {
  position: relative;
  padding-right: 22px;
}
.chit-dismiss {
  position: absolute;
  top: 4px;
  right: 6px;
  font-size: 10px;
  line-height: 1;
  color: color-mix(in srgb, currentColor 55%, transparent);
  cursor: pointer;
}
.chit-dismiss:hover {
  color: currentColor;
}
</style>
