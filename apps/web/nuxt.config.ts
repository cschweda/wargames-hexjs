import { fileURLToPath } from "node:url";
import { readdirSync, existsSync } from "node:fs";

// one /play/<slug> route per encoded game — the whole site prerenders static
const gamesDir = fileURLToPath(new URL("../../games", import.meta.url));
const gameSlugs = existsSync(gamesDir)
  ? readdirSync(gamesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(`${gamesDir}/${d.name}/game.json`))
      .map((d) => d.name)
  : [];

export default defineNuxtConfig({
  compatibilityDate: "2026-07-12",
  devtools: { enabled: false },
  modules: ["@nuxt/ui"],
  css: ["~/assets/css/main.css"],
  colorMode: {
    preference: "dark",
    fallback: "dark",
  },
  nitro: {
    // canonical game data lives at the repo root (framework-independent);
    // served here as static assets: /games/<slug>/game.json etc.
    publicAssets: [
      {
        dir: gamesDir,
        baseURL: "/games",
        maxAge: 0,
      },
    ],
    prerender: {
      crawlLinks: true,
      routes: ["/", ...gameSlugs.map((s) => `/play/${s}`)],
    },
  },
  routeRules: {
    // baked at build time — deploys have no games/ tree at runtime
    "/api/games": { prerender: true },
  },
  vite: {
    server: {
      fs: {
        // allow importing @wargame/engine TS source from the workspace
        allow: [fileURLToPath(new URL("../..", import.meta.url))],
      },
    },
  },
});
