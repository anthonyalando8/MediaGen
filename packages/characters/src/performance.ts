// packages/characters/src/performance.ts
//
// Performance -> timeline channels.
//
// A PerformanceSpec is a small, serialisable description of what a
// character does over time (per-beat expression, gestures, speaking
// intervals, idle set, entrance). `bakePerformance` turns it into ordinary
// SeaBytes keyframe channels on the character node's `props.*` params:
//
//   • deterministic (seeded) — the same spec always bakes the same keys, so
//     a saved scene reproduces exactly;
//   • editable — the result is plain keyframes the timeline can show, move
//     and edit; nothing is hidden in a runtime;
//   • compact — sampled per frame then simplified (Ramer–Douglas–Peucker,
//     per-param tolerance) to linear keys.
//
// Layering (all additive on top of the rest pose):
//   idle loops (MediaGen idles) + expression (cross-faded per beat)
//   + actions (one-shots) + procedural blinks/eye darts + speech motion
//   (small head nods / brow lifts on word onsets).
// Lip-sync itself is NOT baked — it is resolved from audio at render time
// (lipsync.ts) so it follows the voiceover clip when edited.

import type { Channel, Frame, Id, Keyframe } from "core";
import { PARAMS, PARAM_NAMES, restPose, type ParamName, type Pose } from "./pose";
import {
  DEFAULT_IDLES, IDLES, resolveAction, resolveExpression, sampleTrack, type Clip,
} from "./presets";

export interface PerfAction {
  name: string;
  /** Seconds from performance start. */
  at: number;
  speed?: number;
  /** Amplitude multiplier (energy). */
  amp?: number;
}

export interface PerfBeat {
  /** Seconds from performance start. */
  start: number;
  end: number;
  expression?: string;
  /** 0..1.2 expression strength. */
  intensity?: number;
  actions?: PerfAction[];
  /** Speaking word intervals [start, end] in seconds from performance start (drives head/brow motion). */
  words?: [number, number][];
}

export interface PerformanceSpec {
  fps: number;
  /** Absolute composition frame of t = 0. */
  startFrame: number;
  /** Seconds. */
  duration: number;
  beats: PerfBeat[];
  idle?: string[];
  seed?: number;
  /** 0.4..1.4 global motion energy. */
  energy?: number;
  /** One-shot entrance at t=0 ("walk_in" | "pop_in" | "fade_in"). */
  enter?: string;
}

export interface PoseSample { pose: Pose; opacity: number }

const EXPR_XFADE = 0.32;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (x: number) => { const c = Math.max(0, Math.min(1, x)); return c * c * (3 - 2 * c); };

interface Prepared {
  spec: PerformanceSpec;
  energy: number;
  idles: Clip[];
  actions: { clip: Clip; at: number; speed: number; amp: number; holdEnd: boolean }[];
  blinks: number[];
  darts: { t: number; x: number; y: number }[];
  words: { s: number; e: number; k: number }[];
}

function prepare(spec: PerformanceSpec): Prepared {
  const rnd = mulberry32(spec.seed ?? 1);
  const energy = Math.max(0.4, Math.min(1.4, spec.energy ?? 1));
  const idles = (spec.idle ?? DEFAULT_IDLES).map((n) => IDLES[n]).filter((c): c is Clip => !!c);
  const actions: Prepared["actions"] = [];
  const push = (name: string, at: number, speed = 1, amp = 1) => {
    const clip = resolveAction(name);
    if (!clip) return;
    const holdEnd = Object.values(clip.tracks).some((v) => v && Math.abs(v[v.length - 1]) > 1e-3 && name !== "fade_in" && name !== "pop_in");
    actions.push({ clip, at, speed: Math.max(0.25, Math.min(3, speed)), amp, holdEnd });
  };
  if (spec.enter && spec.enter !== "none") push(spec.enter, 0);
  for (const b of spec.beats) for (const a of b.actions ?? []) push(a.name, a.at, a.speed, (a.amp ?? 1) * (0.75 + 0.25 * energy));

  // Procedural blinks: 2.2–5 s apart, 20% doubles, plus a blink at most expression changes.
  const blinks: number[] = [];
  for (let t = 0.6 + rnd() * 1.5; t < spec.duration; t += 2.2 + rnd() * 2.8) {
    blinks.push(t);
    if (rnd() < 0.2) blinks.push(t + 0.24);
  }
  for (const b of spec.beats.slice(1)) if (rnd() < 0.7) blinks.push(Math.max(0, b.start - 0.05));
  blinks.sort((a, b) => a - b);

  // Small gaze darts (saccades) — presenters glance, they don't stare.
  const darts: Prepared["darts"] = [{ t: 0, x: 0, y: 0 }];
  for (let t = 1.2 + rnd() * 2; t < spec.duration; t += 1.4 + rnd() * 2.6) {
    const away = rnd() < 0.35;
    darts.push({ t, x: away ? (rnd() - 0.5) * 0.5 : (rnd() - 0.5) * 0.12, y: away ? (rnd() - 0.6) * 0.3 : 0 });
    if (away) darts.push({ t: t + 0.5 + rnd() * 0.5, x: 0, y: 0 });
  }

  const words: Prepared["words"] = [];
  for (const b of spec.beats) for (const [s, e] of b.words ?? []) words.push({ s, e, k: rnd() < 0.5 ? -1 : 1 });
  words.sort((a, b) => a.s - b.s);
  return { spec, energy, idles, actions, blinks, darts, words };
}

function exprBlend(spec: PerformanceSpec, t: number): { target: Partial<Record<ParamName, number>>; intensity: number } {
  const beats = spec.beats;
  if (beats.length === 0) return { target: resolveExpression("neutral"), intensity: 1 };
  let i = 0;
  while (i < beats.length - 1 && t >= beats[i + 1].start - EXPR_XFADE * 0.4) i++;
  const cur = beats[i];
  const curT = resolveExpression(cur.expression);
  const curI = cur.intensity ?? 1;
  if (i === 0) return { target: curT, intensity: curI };
  const prev = beats[i - 1];
  const start = cur.start - EXPR_XFADE * 0.4;
  const w = smooth((t - start) / EXPR_XFADE);
  if (w >= 1) return { target: curT, intensity: curI };
  const prevT = resolveExpression(prev.expression);
  const prevI = prev.intensity ?? 1;
  const out: Partial<Record<ParamName, number>> = {};
  const keys = new Set([...Object.keys(curT), ...Object.keys(prevT)]) as Set<ParamName>;
  for (const k of keys) {
    const r = PARAMS[k].rest;
    const a = r + ((prevT[k] ?? r) - r) * prevI;
    const b = r + ((curT[k] ?? r) - r) * curI;
    out[k] = a + (b - a) * w;
  }
  return { target: out, intensity: 1 };
}

const pulse = (x: number, peak: number) => (x <= 0 ? 0 : (x / peak) * Math.exp(1 - x / peak));

function sampleAt(P: Prepared, t: number): PoseSample {
  const pose = restPose();
  let opacity = 1;
  // 1) idle loops (offsets)
  for (const c of P.idles) {
    for (const [p, v] of Object.entries(c.tracks)) {
      if (p === "opacity" || !v) continue;
      pose[p as ParamName] += sampleTrack(v, t, true, c.duration) - (p === "torsoSY" || p === "rootScale" || p === "shadowSX" ? 1 : 0);
    }
  }
  // 2) expression (absolute face targets -> offsets from rest)
  const { target, intensity } = exprBlend(P.spec, t);
  for (const [p, v] of Object.entries(target)) {
    const r = PARAMS[p as ParamName].rest;
    pose[p as ParamName] += (v! - r) * intensity;
  }
  // 3) actions (offsets), hand shapes
  for (const a of P.actions) {
    const local = (t - a.at) * a.speed;
    if (local < 0) continue;
    if (local > a.clip.duration && !a.holdEnd) continue;
    const lt = Math.min(local, a.clip.duration);
    for (const [p, v] of Object.entries(a.clip.tracks)) {
      if (!v) continue;
      const val = sampleTrack(v, lt);
      if (p === "opacity") { opacity *= Math.max(0, Math.min(1, val)); continue; }
      const isScale = p === "torsoSY" || p === "rootScale" || p === "shadowSX";
      const amp = p === "rootX" || p === "rootY" ? 1 : a.amp; // don't scale locomotion distance
      pose[p as ParamName] += (isScale ? val - 1 : val) * amp;
    }
    const h = a.clip.hands;
    if (h && lt > a.clip.duration * 0.08 && lt < a.clip.duration * 0.88) {
      if (h.l !== undefined) pose.handPoseL = h.l;
      if (h.r !== undefined) pose.handPoseR = h.r;
    }
  }
  // 4) speech motion: a small nod/tilt at each word onset, brow lift on long words
  let nod = 0, tilt = 0, brow = 0;
  for (const w of P.words) {
    if (w.s > t) break;
    if (t - w.s > 1.2) continue;
    const pu = pulse(t - w.s, 0.13);
    nod += pu;
    tilt += pu * w.k;
    if (w.e - w.s > 0.38) brow += pu;
  }
  const e = P.energy;
  pose.headY += Math.min(1.6, nod) * 5 * e;
  pose.headRot += Math.max(-1.5, Math.min(1.5, tilt)) * 1.6 * e;
  pose.browLY -= Math.min(1, brow) * 7 * e;
  pose.browRY -= Math.min(1, brow) * 7 * e;
  pose.torsoRot += Math.max(-1, Math.min(1, tilt)) * 0.5 * e;
  // 5) blinks (multiplicative on eye openness)
  let lid = 1;
  for (const b of P.blinks) {
    const x = t - b;
    if (x < 0 || x > 0.18) continue;
    lid = Math.min(lid, x < 0.06 ? 1 - x / 0.06 : (x - 0.06) / 0.12);
  }
  const close = Math.max(0.05, lid);
  pose.eyeLOpen *= close;
  pose.eyeROpen *= close;
  // 6) gaze darts (fast 80 ms moves, holds between)
  let gx = 0, gy = 0;
  for (let i = 0; i < P.darts.length; i++) {
    const d = P.darts[i];
    if (d.t > t) break;
    const prev = P.darts[i - 1] ?? d;
    const w = smooth((t - d.t) / 0.08);
    gx = prev.x + (d.x - prev.x) * w;
    gy = prev.y + (d.y - prev.y) * w;
  }
  pose.lookX = Math.max(-1, Math.min(1, pose.lookX + gx));
  pose.lookY = Math.max(-1, Math.min(1, pose.lookY + gy));
  return { pose, opacity };
}

/** Pose at time t (seconds from performance start) — un-baked, for previews/tests. */
export function performanceAt(spec: PerformanceSpec, t: number): PoseSample {
  return sampleAt(prepare(spec), t);
}

/** Ramer–Douglas–Peucker on a uniformly sampled series; returns kept indices. */
export function simplify(values: readonly number[], tol: number): number[] {
  const n = values.length;
  if (n <= 2) return n === 0 ? [] : n === 1 ? [0] : [0, n - 1];
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const lin = values[a] + ((values[b] - values[a]) * (i - a)) / (b - a);
      const d = Math.abs(values[i] - lin);
      if (d > worst) { worst = d; idx = i; }
    }
    if (worst > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/**
 * Bakes a performance into channels. Channel ids are `${idPrefix}:<param>`
 * (deterministic). Params that never leave rest get no channel.
 */
export function bakePerformance(spec: PerformanceSpec, idPrefix: string): Channel[] {
  const P = prepare(spec);
  const n = Math.max(2, Math.ceil(spec.duration * spec.fps) + 1);
  const series: Record<string, number[]> = {};
  for (const p of PARAM_NAMES) series[p] = new Array(n);
  series.opacity = new Array(n);
  for (let f = 0; f < n; f++) {
    const s = sampleAt(P, f / spec.fps);
    for (const p of PARAM_NAMES) series[p][f] = s.pose[p];
    series.opacity[f] = s.opacity;
  }
  const channels: Channel[] = [];
  const frameOf = (i: number) => (spec.startFrame + i) as Frame;
  for (const [name, vals] of Object.entries(series)) {
    const isOpacity = name === "opacity";
    const def = isOpacity ? { rest: 1, tol: 0.01, discrete: false } : PARAMS[name as ParamName];
    if (vals.every((v) => Math.abs(v - def.rest) < 1e-4)) continue;
    let keys: Keyframe<number>[];
    if ("discrete" in def && def.discrete) {
      keys = [];
      vals.forEach((v, i) => {
        if (i === 0 || v !== vals[i - 1]) keys.push({ frame: frameOf(i), value: v, interp: "hold" });
      });
    } else {
      keys = simplify(vals, def.tol).map((i) => ({ frame: frameOf(i), value: +vals[i].toFixed(4), interp: "linear" as const }));
    }
    channels.push({
      id: `${idPrefix}:${name}` as Id,
      path: isOpacity ? "opacity" : `props.${name}`,
      type: "scalar",
      keys,
    });
  }
  return channels;
}
