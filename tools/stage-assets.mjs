#!/usr/bin/env node
/**
 * stage-assets.mjs <game-dir> <extracted-module-dir>
 *
 * Copies the board image and every counter image a game's scenario uses
 * from an ingested module extraction into games/<slug>/assets/ — exactly
 * the paths game.json already references. assets/ is gitignored: module
 * art is bring-your-own, it never enters the repo.
 *
 *   node tools/stage-assets.mjs games/blue-and-gray-chickamauga ingest-staging/bg-complete/extracted
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const [gameDir, extractedDir] = process.argv.slice(2);
if (!gameDir || !extractedDir) {
  console.error("usage: node tools/stage-assets.mjs <game-dir> <extracted-module-dir>");
  process.exit(2);
}

const game = JSON.parse(readFileSync(join(gameDir, "game.json"), "utf-8"));
const imagesDir = join(extractedDir, "images");
let copied = 0;
let missing = 0;

function stage(srcName, destRel) {
  const src = join(imagesDir, srcName);
  if (!existsSync(src)) {
    console.error(`  ! missing in module: ${srcName}`);
    missing++;
    return;
  }
  const dest = join(gameDir, destRel);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
  copied++;
}

// the board image, at the exact path game.json declares
if (game.assets?.map) {
  stage(basename(game.assets.map), game.assets.map);
  console.log(`  + map: ${game.assets.map}`);
}

// every counter image the scenario mentions (units + reserve)
if (game.scenario && game.assets?.counters_dir) {
  const scenario = JSON.parse(readFileSync(join(gameDir, game.scenario), "utf-8"));
  const all = [...(scenario.units ?? []), ...(scenario.reserve ?? [])];
  const imgs = [...new Set(all.map((u) => u.img).filter(Boolean))];
  for (const img of imgs) stage(img, join(game.assets.counters_dir, img));
  console.log(`  + counters: ${imgs.length} images -> ${game.assets.counters_dir}`);
}

console.log(`staged ${copied} file(s)${missing ? `, ${missing} MISSING` : ""}`);
process.exit(missing ? 1 : 0);
