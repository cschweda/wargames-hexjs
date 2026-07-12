<script setup lang="ts">
/** The game shelf: every encoded game in games/, with its earned tier. */
const { data: games } = await useFetch("/api/games");

useHead({ title: "Wargame Table" });

const tierBadge: Record<number, { label: string; color: "success" | "warning" | "neutral" }> = {
  2: { label: "Tier 2 · full rules", color: "success" },
  1: { label: "Tier 1 · movement", color: "warning" },
  0: { label: "Tier 0 · free play", color: "neutral" },
};
</script>

<template>
  <div class="min-h-screen flex flex-col items-center px-6 py-14" style="background: var(--table)">
    <h1 class="masthead text-2xl text-[#e5dcc3]">Wargame Table</h1>
    <p class="text-sm text-stone-400 mt-2 mb-10 max-w-lg text-center">
      Classic hex-and-counter wargames, enforced by a legality gate that cites the rulebook.
      A game earns its tier — nothing unvalidated is ever enforced.
    </p>

    <div class="grid gap-4 w-full max-w-3xl" style="grid-template-columns: repeat(auto-fill, minmax(320px, 1fr))">
      <NuxtLink
        v-for="g in games"
        :key="g.slug"
        :to="`/play/${g.slug}`"
        class="rounded-lg border p-4 transition-colors hover:border-amber-200/50"
        style="background: var(--table-raised); border-color: var(--table-edge)"
      >
        <div class="flex items-start justify-between gap-2">
          <h2 class="text-[15px] font-medium text-stone-100 leading-snug">{{ g.name }}</h2>
          <UBadge :color="tierBadge[g.tier]?.color ?? 'neutral'" variant="subtle" class="shrink-0 masthead !text-[9px]">
            {{ tierBadge[g.tier]?.label ?? `Tier ${g.tier}` }}
          </UBadge>
        </div>
        <p class="text-xs text-stone-400 mt-2">
          {{ g.units }} at-start units
          <template v-if="g.hasArt"> · map art staged</template>
          <template v-else> · data view (run tools/stage-assets.mjs for art)</template>
        </p>
      </NuxtLink>
    </div>

    <p class="text-[11px] text-stone-500 mt-10 max-w-lg text-center">
      Add a game: <span class="font-mono">pnpm ingest your-module.vmod</span> bootstraps Tier 0 from any
      VASSAL module — see the README for the encoding ladder.
    </p>
  </div>
</template>
