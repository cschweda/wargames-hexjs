#!/usr/bin/env node
/** crop-png.mjs <in.png> <out.png> <x> <y> <w> <h> [scale] — map-reading helper. */
import { readFileSync, writeFileSync } from "node:fs";
import pkg from "pngjs";
const { PNG } = pkg;

const [inFile, outFile, x, y, w, h, scale] = process.argv.slice(2);
const src = PNG.sync.read(readFileSync(inFile));
const X = Math.max(0, +x);
const Y = Math.max(0, +y);
const W = Math.min(+w, src.width - X);
const H = Math.min(+h, src.height - Y);
const s = +(scale ?? 1);
const out = new PNG({ width: Math.round(W * s), height: Math.round(H * s) });
for (let oy = 0; oy < out.height; oy++) {
  for (let ox = 0; ox < out.width; ox++) {
    const sx = X + Math.min(W - 1, Math.floor(ox / s));
    const sy = Y + Math.min(H - 1, Math.floor(oy / s));
    const si = (sy * src.width + sx) << 2;
    const oi = (oy * out.width + ox) << 2;
    out.data[oi] = src.data[si];
    out.data[oi + 1] = src.data[si + 1];
    out.data[oi + 2] = src.data[si + 2];
    out.data[oi + 3] = 255;
  }
}
writeFileSync(outFile, PNG.sync.write(out));
console.log(`${outFile}: ${out.width}x${out.height} from (${X},${Y})`);
