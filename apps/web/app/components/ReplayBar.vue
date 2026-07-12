<script setup lang="ts">
/** VCR controls over the append-only log — pure TurnGate.replay. */
const { replayGate, replayCursor, actionIndices, stepReplay, stopReplay, version } = useGame();

const total = computed(() => {
  void version.value;
  return actionIndices().length;
});
const label = computed(() => {
  void version.value;
  const g = replayGate.value;
  if (!g) return "";
  return `GT ${Math.min(g.s.turn, g.s.turns)} · ${g.s.mover} ${g.s.phase}`;
});

function onSlider(e: Event) {
  const v = Number((e.target as HTMLInputElement).value);
  stepReplay(v - replayCursor.value);
}
</script>

<template>
  <div
    v-if="replayGate"
    class="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 px-3 py-2 rounded-lg border shadow-lg"
    style="background: var(--table-raised); border-color: var(--table-edge)"
  >
    <span class="masthead text-[10px] text-amber-200">Replay</span>
    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-skip-back" aria-label="To start" @click="stepReplay(-total)" />
    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-chevron-left" aria-label="Back" @click="stepReplay(-1)" />
    <input
      type="range"
      :min="0"
      :max="total"
      :value="replayCursor"
      class="w-48 accent-amber-400"
      @input="onSlider"
    />
    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-chevron-right" aria-label="Forward" @click="stepReplay(1)" />
    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-skip-forward" aria-label="To end" @click="stepReplay(total)" />
    <span class="text-[11px] text-stone-300 font-mono w-28">{{ replayCursor }}/{{ total }} · {{ label }}</span>
    <UButton size="xs" color="primary" variant="soft" icon="i-lucide-x" aria-label="Close replay" @click="stopReplay()">Live</UButton>
  </div>
</template>
