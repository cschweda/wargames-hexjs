import { fileURLToPath } from "node:url";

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
        dir: fileURLToPath(new URL("../../games", import.meta.url)),
        baseURL: "/games",
        maxAge: 0,
      },
    ],
  },
  routeRules: {
    // baked at build time — serverless deploys have no games/ tree at runtime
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
