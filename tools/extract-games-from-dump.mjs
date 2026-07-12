#!/usr/bin/env node
/**
 * extract-games-from-dump.mjs — slice game-data JSON out of the vsav-engine
 * repo dump in docs/ and write it into games/<slug>/.
 *
 * The dump is a gitingest-style flattening: sections are delimited by
 *   ================================================
 *   FILE: <path>
 *   ================================================
 * followed by the file body, up to the next delimiter.
 *
 * Usage:
 *   node tools/extract-games-from-dump.mjs            # extract the default set
 *   node tools/extract-games-from-dump.mjs --list     # list every FILE in the dump
 *   node tools/extract-games-from-dump.mjs --file <dump-path> <out-path>
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOCS = join(ROOT, "docs");

// The four self-contained Blue & Gray files (games_bundled = shippable set).
const DEFAULT_SET = {
  "games_bundled/blue-and-gray-chickamauga/game.json":
    "games/blue-and-gray-chickamauga/game.json",
  "games_bundled/blue-and-gray-chickamauga/rules_transcription.json":
    "games/blue-and-gray-chickamauga/rules_transcription.json",
  "games_bundled/blue-and-gray-chickamauga/scenario_chickamauga.json":
    "games/blue-and-gray-chickamauga/scenario_chickamauga.json",
  "games_bundled/blue-and-gray-chickamauga/terrain.json":
    "games/blue-and-gray-chickamauga/terrain.json",
};

function findDump() {
  const cand = readdirSync(DOCS).filter((f) => f.endsWith(".txt"));
  if (cand.length !== 1) {
    throw new Error(`expected exactly one .txt dump in docs/, found: ${cand.join(", ")}`);
  }
  return join(DOCS, cand[0]);
}

function parseDump(text) {
  // Split into FILE sections. The delimiter line is exactly 48 '='.
  const re = /^={48}\r?\nFILE: (.+?)\r?\n={48}\r?\n/gm;
  const sections = new Map();
  let match = re.exec(text);
  while (match) {
    const path = match[1].trim();
    const bodyStart = re.lastIndex;
    const next = re.exec(text);
    const bodyEnd = next ? next.index : text.length;
    sections.set(path, text.slice(bodyStart, bodyEnd).replace(/\s+$/, "") + "\n");
    match = next;
  }
  return sections;
}

const dumpPath = findDump();
const sections = parseDump(readFileSync(dumpPath, "utf-8"));

const args = process.argv.slice(2);
if (args[0] === "--list") {
  for (const p of sections.keys()) console.log(p);
  process.exit(0);
}

const jobs =
  args[0] === "--file" && args.length === 3
    ? { [args[1]]: args[2] }
    : DEFAULT_SET;

let failures = 0;
for (const [dumpFile, outRel] of Object.entries(jobs)) {
  const body = sections.get(dumpFile);
  if (!body) {
    console.error(`MISSING in dump: ${dumpFile}`);
    failures++;
    continue;
  }
  if (outRel.endsWith(".json")) {
    try {
      JSON.parse(body);
    } catch (e) {
      console.error(`INVALID JSON: ${dumpFile}: ${e.message}`);
      failures++;
      continue;
    }
  }
  const outPath = join(ROOT, outRel);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, body);
  console.log(`wrote ${outRel} (${body.length.toLocaleString()} bytes)`);
}
process.exit(failures ? 1 : 0);
