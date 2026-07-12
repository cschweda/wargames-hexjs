#!/usr/bin/env node
/**
 * wargame-ingest <path-to.vmod> [--name <slug>] [--out <dir>] [--staging <dir>]
 *
 * Bootstraps a game directory from a VASSAL module you downloaded yourself
 * (vassalengine.org hosts modules with the publishers' permission). Assets
 * land in ingest-staging/ (gitignored) — bring-your-own-module: extracted
 * third-party art stays out of the repo.
 */
import { ingestVmod } from "./src/ingest.mjs";

const args = process.argv.slice(2);
const vmod = args.find((a) => !a.startsWith("--"));
if (!vmod) {
  console.error("usage: wargame-ingest <path-to.vmod> [--name slug] [--out dir] [--staging dir]");
  process.exit(2);
}
const opt = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const report = ingestVmod(vmod, {
  name: opt("--name"),
  out: opt("--out"),
  staging: opt("--staging"),
  board: opt("--board"),
});
for (const s of report.steps) console.log("  +", s);
for (const p of report.problems) console.log("  !", p);
console.log(`\n${report.verdict}: ${report.module ?? vmod} -> ${report.out ?? "(nothing written)"}`);
process.exit(report.verdict === "FAIL" ? 1 : 0);
