// packages/characters/scripts/bake-mediagen-presets.mjs
//
// One-off MIGRATION tool: bakes MediaGen's choreography-engine presets
// (GSAP timelines over a DOM SVG puppet) into plain sampled tracks that
// SeaBytes stores as data (src/presets/mediagen-presets.json).
//
// GSAP tweens plain JS objects exactly like DOM nodes, so each preset is run
// UNCHANGED against a rig of plain objects and the resulting timeline is
// sampled at a fixed rate. That ports the original animation vocabulary
// (timings, eases, overshoot, follow-through) verbatim, without GSAP or React
// becoming SeaBytes runtime dependencies.
//
// Usage (from the repo root):
//   node packages/characters/scripts/bake-mediagen-presets.mjs D:/Projects/MediaGen/choreography-engine
//
// Re-run only if the MediaGen presets change; the JSON output is checked in.

import { writeFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const engineRoot = process.argv[2];
if (!engineRoot) {
  console.error("usage: bake-mediagen-presets.mjs <path to MediaGen/choreography-engine>");
  process.exit(1);
}
const load = (rel) => import(pathToFileURL(path.join(engineRoot, rel)).href);

const SAMPLE_HZ = 60;
const PARTS = [
  "root", "shadow", "hip", "torso", "head",
  "leg_l", "leg_r", "foot_l", "foot_r",
  "upper_arm_l", "lower_arm_l", "hand_l",
  "upper_arm_r", "lower_arm_r", "hand_r",
  "brow_l", "brow_r", "eye_l", "eye_r",
];
const PROPS = ["x", "y", "rotation", "scaleX", "scaleY", "scale", "opacity"];
const REST = { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, scale: 1, opacity: 1 };

function makeRig() {
  const rig = {};
  for (const p of PARTS) rig[p] = { ...REST };
  // Expressions address rig.mouth.el / upperLip / lowerLip.
  rig.mouth = { el: { ...REST }, upperLip: { ...REST }, lowerLip: { ...REST } };
  // turn_around reads rig.root.style.transform.
  rig.root.style = { transform: "" };
  return rig;
}

function targets(rig) {
  const t = {};
  for (const p of PARTS) t[p] = rig[p];
  t.mouth = rig.mouth.el;
  t.mouth_upper = rig.mouth.upperLip;
  t.mouth_lower = rig.mouth.lowerLip;
  return t;
}

/** Sample a timeline into { part: { prop: number[] } }, keeping only channels that move. */
function sample(tl, rig, duration) {
  const t = targets(rig);
  const n = Math.max(2, Math.round(duration * SAMPLE_HZ) + 1);
  const raw = {};
  for (let i = 0; i < n; i++) {
    tl.totalTime(Math.min(duration, i / SAMPLE_HZ), false);
    for (const [part, obj] of Object.entries(t)) {
      for (const prop of PROPS) {
        ((raw[part] ??= {})[prop] ??= []).push(+Number(obj[prop] ?? REST[prop]).toFixed(3));
      }
    }
  }
  const tracks = {};
  for (const [part, props] of Object.entries(raw)) {
    for (const [prop, values] of Object.entries(props)) {
      if (values.every((v) => Math.abs(v - REST[prop]) < 1e-3)) continue;
      (tracks[part] ??= {})[prop] = values;
    }
  }
  return tracks;
}

function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const { gsap } = await load("node_modules/gsap/index.js");
gsap.ticker.sleep(); // we drive time manually
const { MOTION_PRESETS } = await load("src/actions/motionPresets.js");
const { EXPRESSION_PRESETS } = await load("src/actions/expressionPresets.js");
const { IDLE_PRESETS } = await load("src/actions/idlePresets.js");

const out = { source: "MediaGen choreography-engine (motion/expression/idle presets)", sampleHz: SAMPLE_HZ, actions: {}, expressions: {}, idles: {} };

for (const [name, factory] of Object.entries(MOTION_PRESETS)) {
  const rig = makeRig();
  const tl = factory(rig, {});
  tl.pause();
  const duration = tl.totalDuration();
  out.actions[name] = { duration: +duration.toFixed(3), tracks: sample(tl, rig, duration) };
}

for (const [name, factory] of Object.entries(EXPRESSION_PRESETS)) {
  const rig = makeRig();
  const tl = factory(rig, {});
  tl.pause();
  const duration = tl.totalDuration();
  out.expressions[name] = { duration: +duration.toFixed(3), tracks: sample(tl, rig, duration) };
}

const realRandom = Math.random;
Math.random = seeded(7);
for (const [name, factory] of Object.entries(IDLE_PRESETS)) {
  const rig = makeRig();
  const tl = factory(rig, {});
  tl.pause();
  // One full loop: yoyo timelines take two passes; repeatDelay is part of the loop.
  const pass = tl.duration();
  const period = (tl.yoyo() ? 2 * pass : pass) + Math.max(0, tl.repeatDelay());
  out.idles[name] = { duration: +period.toFixed(3), loop: true, tracks: sample(tl, rig, period) };
}
Math.random = realRandom;

const dest = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/presets/mediagen-presets.json");
writeFileSync(dest, JSON.stringify(out));
console.log(`baked ${Object.keys(out.actions).length} actions, ${Object.keys(out.expressions).length} expressions, ${Object.keys(out.idles).length} idles -> ${dest}`);
