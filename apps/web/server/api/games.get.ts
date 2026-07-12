/**
 * Game manifest: scans the repo's games/ directory (the canonical game-data
 * home) and returns each game's identity + tier for the picker.
 *
 * Prerendered at build time (see routeRules in nuxt.config), so deploys
 * serve it as a static file — the games/ tree only has to exist on the
 * build machine.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

export default defineEventHandler(() => {
  const gamesDir = [resolve(process.cwd(), "../../games"), resolve(process.cwd(), "games")].find(existsSync);
  if (!gamesDir) return [];
  const out: Array<{
    slug: string;
    name: string;
    tier: number;
    scenario: string | null;
    hasArt: boolean;
    units: number;
  }> = [];
  for (const slug of readdirSync(gamesDir)) {
    const gameFile = join(gamesDir, slug, "game.json");
    if (!existsSync(gameFile)) continue;
    try {
      const g = JSON.parse(readFileSync(gameFile, "utf-8"));
      const tier = g.tier ?? (g.combat?.crt ? 2 : 1);
      let units = 0;
      const scenarioFile = g.scenario ? join(gamesDir, slug, g.scenario) : null;
      if (scenarioFile && existsSync(scenarioFile)) {
        units = (JSON.parse(readFileSync(scenarioFile, "utf-8")).units ?? []).length;
      }
      out.push({
        slug,
        name: g.name ?? slug,
        tier,
        scenario: g.scenario ?? null,
        hasArt: !!g.assets?.map && existsSync(join(gamesDir, slug, g.assets.map)),
        units,
      });
    } catch {
      // unreadable game dir: skip it rather than break the menu
    }
  }
  return out.sort((a, b) => b.tier - a.tier || a.name.localeCompare(b.name));
});
