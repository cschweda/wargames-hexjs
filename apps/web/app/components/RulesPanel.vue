<script setup lang="ts">
/**
 * The Rules panel: what this encoding enforces (tier), who made the printed
 * game and the module (credits — rendering these is part of the deal), and
 * the source-defect register (bugs found in the PRINTED game, with the
 * enforced resolution and its authority).
 */
const open = defineModel<boolean>("open", { default: false });
const { gameJson, gate, version } = useGame();

const tierLabel: Record<number, string> = {
  0: "Tier 0 — free play: no rules enforced, you are the umpire",
  1: "Tier 1 — movement, ZOC and stacking enforced",
  2: "Tier 2 — full gate: movement and combat enforced with citations",
};

const info = computed(() => {
  void version.value;
  const g = gameJson.value as Record<string, any> | null;
  if (!g) return null;
  const defects = g.source_defects?.list ?? (Array.isArray(g.source_defects) ? g.source_defects : []);
  return {
    name: g.name,
    tier: gate.value?.tier ?? g.tier ?? 2,
    tierNote: g.tier_note,
    credits: g.credits ?? null,
    defects,
    defectsNote: g.source_defects?.note,
    scope: gate.value?.scenario.rules_scope,
  };
});

const creditRows = computed(() => {
  const c = info.value?.credits;
  if (!c) return [];
  const rows: Array<[string, string]> = [];
  const walk = (obj: Record<string, unknown>, prefix = "") => {
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "string") rows.push([prefix ? `${prefix} ${k}` : k, v]);
      else if (v && typeof v === "object") walk(v as Record<string, unknown>, k);
    }
  };
  walk(c);
  return rows;
});
</script>

<template>
  <UModal v-model:open="open" :title="info?.name ?? 'Rules'" :ui="{ content: 'max-w-2xl' }">
    <template #body>
      <div v-if="info" class="text-sm text-stone-200 space-y-4 max-h-[60vh] overflow-y-auto pr-1">
        <div>
          <p class="rail-label mb-1">Enforcement</p>
          <UBadge :color="info.tier === 2 ? 'success' : info.tier === 1 ? 'warning' : 'neutral'" variant="subtle">
            {{ tierLabel[info.tier] }}
          </UBadge>
          <p v-if="info.tierNote" class="text-xs text-stone-400 mt-1.5">{{ info.tierNote }}</p>
          <p v-if="info.scope" class="text-xs text-stone-400 mt-1.5">Rules scope: {{ info.scope }}</p>
        </div>

        <div v-if="creditRows.length">
          <p class="rail-label mb-1">Credits</p>
          <dl class="text-xs space-y-0.5">
            <div v-for="[k, v] in creditRows" :key="k" class="flex gap-2">
              <dt class="text-stone-500 shrink-0 w-36 capitalize">{{ k.replaceAll("_", " ") }}</dt>
              <dd class="text-stone-300">{{ v }}</dd>
            </div>
          </dl>
        </div>

        <div v-if="info.defects.length">
          <p class="rail-label mb-1">Source-defect register — bugs in the printed game</p>
          <p v-if="info.defectsNote" class="text-[11px] text-stone-500 mb-2">{{ info.defectsNote }}</p>
          <div v-for="d in info.defects" :key="d.id" class="chit mb-1.5">
            <b>{{ d.id }}</b> <span class="opacity-70">({{ d.kind }}<template v-if="d.rules?.length"> · {{ d.rules.join(", ") }}</template>)</span>
            <div class="mt-0.5">{{ d.defect }}</div>
            <div class="mt-0.5 text-emerald-200/90">→ {{ d.resolution }}</div>
            <div v-if="d.authority" class="opacity-70">authority: {{ d.authority }}</div>
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>
