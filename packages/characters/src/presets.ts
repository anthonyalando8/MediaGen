// packages/characters/src/presets.ts
//
// The performance vocabulary: expressions, actions (gestures / body moves)
// and idle loops, all expressed in this rig's params (pose.ts).
//
// MIGRATED: every MediaGen motion/expression/idle preset, baked from the
// original GSAP timelines (scripts/bake-mediagen-presets.mjs) and converted
// here from MediaGen's puppet units to this rig's:
//   • body offsets  × BODY_K  (MediaGen figure ≈ 400 u tall, ours ≈ 1040 u)
//   • face offsets  × FACE_K  (MediaGen head 80 u, our face ≈ 270 u)
//   • rotations / scales unchanged (same clockwise-degrees convention).
// NEW in SeaBytes: presenter gestures (explain, present, count, emphasize,
// open_arms, lean_in, facepalm, react), presenter expressions (thinking,
// worried, laughing, excited, skeptical, curious, proud) and richer face
// targets for the ported ones (smile curve, smiling eyes, teeth, blush,
// gaze) that MediaGen's simple sprite face could not express.

import baked from "./presets/mediagen-presets.json";
import { PARAMS, type ParamName, type Pose } from "./pose";

export const SAMPLE_HZ = 60;
const BODY_K = 2.6;
const FACE_K = 3.3;

/** A sampled clip: per-param value arrays at SAMPLE_HZ (absolute values for
 *  expressions, offsets-from-rest for actions/idles). `opacity` drives the
 *  node's own opacity channel (fade_in / pop_in). */
export interface Clip {
  duration: number;
  loop?: boolean;
  tracks: Partial<Record<ParamName | "opacity", number[]>>;
  /** Hand shapes held while the clip plays (discrete params). */
  hands?: { l?: number; r?: number };
}

type BakedTracks = Record<string, Record<string, number[]>>;
type BakedClip = { duration: number; loop?: boolean; tracks: BakedTracks };

// MediaGen part.prop -> [param, unit factor]
const MAP: Record<string, [ParamName | "opacity", number]> = {
  "root.x": ["rootX", BODY_K], "root.y": ["rootY", BODY_K], "root.rotation": ["rootRot", 1],
  "root.scale": ["rootScale", 1], "root.opacity": ["opacity", 1],
  "shadow.scaleX": ["shadowSX", 1],
  "hip.x": ["hipX", BODY_K], "hip.y": ["hipY", BODY_K], "hip.rotation": ["hipRot", 1],
  "torso.x": ["torsoX", BODY_K], "torso.y": ["torsoY", BODY_K], "torso.rotation": ["torsoRot", 1], "torso.scaleY": ["torsoSY", 1],
  "head.x": ["headX", BODY_K], "head.y": ["headY", BODY_K], "head.rotation": ["headRot", 1],
  "leg_l.rotation": ["legL", 1], "leg_r.rotation": ["legR", 1], "foot_l.rotation": ["footL", 1], "foot_r.rotation": ["footR", 1],
  "upper_arm_l.rotation": ["armUL", 1], "lower_arm_l.rotation": ["armLL", 1], "hand_l.rotation": ["handL", 1],
  "upper_arm_r.rotation": ["armUR", 1], "lower_arm_r.rotation": ["armLR", 1], "hand_r.rotation": ["handR", 1],
  "brow_l.rotation": ["browLRot", 1], "brow_l.y": ["browLY", FACE_K], "brow_l.scaleX": ["browLSX", 1],
  "brow_r.rotation": ["browRRot", 1], "brow_r.y": ["browRY", FACE_K], "brow_r.scaleX": ["browRSX", 1],
  "eye_l.scaleY": ["eyeLOpen", 1], "eye_r.scaleY": ["eyeROpen", 1], "eye_l.y": ["eyeLY", FACE_K], "eye_r.y": ["eyeRY", FACE_K],
  "mouth.scaleX": ["mouthW", 1], "mouth.scaleY": ["mouthH", 1], "mouth.y": ["mouthY", FACE_K],
  // MediaGen opened its mouth by dropping the lower lip (≈3 u = wide open).
  "mouth_lower.y": ["jaw", 1 / 6],
};

function convert(c: BakedClip): Clip {
  const tracks: Clip["tracks"] = {};
  for (const [part, props] of Object.entries(c.tracks)) {
    for (const [prop, values] of Object.entries(props)) {
      const m = MAP[`${part}.${prop}`];
      if (!m) continue; // e.g. turn_around's root.scaleX flip, shadow opacity
      const [param, k] = m;
      if (param === "jaw") { tracks.jaw = values.map((v) => Math.max(0, v * k)); continue; }
      tracks[param] = values.map((v) => v * k);
    }
  }
  return { duration: c.duration, loop: c.loop, tracks };
}

// ── Authoring helper for new clips: keyed poses, eased, sampled ─────────────

type Key = { t: number; v: Partial<Record<ParamName, number>>; ease?: "inOut" | "out" | "back" };
const easeFns = {
  inOut: (x: number) => x * x * (3 - 2 * x),
  out: (x: number) => 1 - (1 - x) * (1 - x),
  back: (x: number) => { const s = 1.6; const y = x - 1; return 1 + y * y * ((s + 1) * y + s); },
};
/** Keys are offsets from rest; params absent from a key hold their previous value (start: 0). */
function keyed(keys: Key[], hands?: Clip["hands"]): Clip {
  const duration = keys[keys.length - 1].t;
  const params = new Set<ParamName>();
  keys.forEach((k) => Object.keys(k.v).forEach((p) => params.add(p as ParamName)));
  const n = Math.round(duration * SAMPLE_HZ) + 1;
  const tracks: Clip["tracks"] = {};
  for (const p of params) {
    // Resolve per-key values with hold-forward semantics.
    const vals: number[] = [];
    let last = 0;
    for (const k of keys) { if (p in k.v) last = k.v[p]!; vals.push(last); }
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_HZ;
      let j = 0;
      while (j < keys.length - 2 && t > keys[j + 1].t) j++;
      const a = keys[j], b = keys[j + 1];
      const span = Math.max(1e-6, b.t - a.t);
      const x = Math.min(1, Math.max(0, (t - a.t) / span));
      const e = easeFns[b.ease ?? "inOut"](x);
      out.push(vals[j] + (vals[j + 1] - vals[j]) * e);
    }
    tracks[p] = out;
  }
  return { duration, tracks, hands };
}

// ── Actions ────────────────────────────────────────────────────────────────

const BAKED = baked as unknown as { actions: Record<string, BakedClip>; expressions: Record<string, BakedClip>; idles: Record<string, BakedClip> };

const HAND_HINTS: Record<string, Clip["hands"]> = {
  point_forward: { r: 1 }, wave: { r: 2 }, shrug: { l: 2, r: 2 }, hands_up: { l: 2, r: 2 },
  celebrate: { l: 2, r: 2 }, panic: { l: 2, r: 2 }, taunt: { r: 1 }, recoil: { l: 2, r: 2 },
};

// MediaGen's presets are not self-consistent about arm sides: `wave` and
// `point_forward` raise the screen-right arm with NEGATIVE rotation (the
// rig's convention), but these symmetric presets were authored with the
// signs swapped, which crosses both arms over the head on a proper FK rig.
// Migration fix: mirror their arm tracks.
const MIRROR_ARMS = new Set(["hands_up", "celebrate", "panic", "jump"]);
const ARM_PARAMS = ["armUL", "armLL", "handL", "armUR", "armLR", "handR"] as const;

const ported: Record<string, Clip> = {};
for (const [name, c] of Object.entries(BAKED.actions)) {
  const clip: Clip = { ...convert(c), hands: HAND_HINTS[name] };
  if (MIRROR_ARMS.has(name)) for (const p of ARM_PARAMS) if (clip.tracks[p]) clip.tracks[p] = clip.tracks[p]!.map((v) => -v);
  ported[name] = clip;
}

const NEW_ACTIONS: Record<string, Clip> = {
  // Front hand comes up, palm open, two small "beats" — the bread-and-butter talking gesture.
  explain: keyed([
    { t: 0, v: {} },
    { t: 0.32, v: { armUR: -24, armLR: -72, handR: -8, torsoRot: -1.2, headRot: -1.5 }, ease: "back" },
    { t: 0.62, v: { armUR: -20, armLR: -62, handR: 4 } },
    { t: 0.92, v: { armUR: -26, armLR: -76, handR: -6 } },
    { t: 1.24, v: { armUR: -21, armLR: -64, handR: 2 } },
    { t: 1.7, v: { armUR: 0, armLR: 0, handR: 0, torsoRot: 0, headRot: 0 } },
  ], { r: 2 }),
  // Both hands, palms up, measured.
  emphasize: keyed([
    { t: 0, v: {} },
    { t: 0.3, v: { armUL: 22, armLL: 70, handL: 10, armUR: -22, armLR: -70, handR: -10, torsoY: -6, headRot: 0 }, ease: "back" },
    { t: 0.55, v: { armUL: 26, armLL: 64, armUR: -26, armLR: -64, headY: 4, torsoY: 3 } },
    { t: 1.05, v: { armUL: 24, armLL: 68, armUR: -24, armLR: -68, headY: 0, torsoY: 0 } },
    { t: 1.55, v: { armUL: 0, armLL: 0, handL: 0, armUR: 0, armLR: 0, handR: 0 } },
  ], { l: 2, r: 2 }),
  // Sweep the front arm out to the side: "look at this" (content beside the presenter).
  present: keyed([
    { t: 0, v: {} },
    { t: 0.42, v: { armUR: -62, armLR: -28, handR: -14, torsoRot: -3, headRot: -4, lookX: 0.6 }, ease: "back" },
    { t: 1.5, v: { armUR: -58, armLR: -24, handR: -10, torsoRot: -2.5, headRot: -3, lookX: 0.4 } },
    { t: 2.0, v: { armUR: 0, armLR: 0, handR: 0, torsoRot: 0, headRot: 0, lookX: 0 } },
  ], { r: 2 }),
  // Index finger up: "number one" / "here's the thing".
  count: keyed([
    { t: 0, v: {} },
    { t: 0.3, v: { armUR: -10, armLR: -128, handR: 6, headRot: 2 }, ease: "back" },
    { t: 0.8, v: { armUR: -12, armLR: -134, handR: 2, headRot: 1 } },
    { t: 1.3, v: { armUR: 0, armLR: 0, handR: 0, headRot: 0 } },
  ], { r: 1 }),
  // Welcoming open arms.
  open_arms: keyed([
    { t: 0, v: {} },
    { t: 0.38, v: { armUL: 48, armLL: 26, handL: 12, armUR: -48, armLR: -26, handR: -12, torsoSY: 1.02, headRot: 0 }, ease: "back" },
    { t: 1.2, v: { armUL: 44, armLL: 22, armUR: -44, armLR: -22, torsoSY: 1.01 } },
    { t: 1.7, v: { armUL: 0, armLL: 0, handL: 0, armUR: 0, armLR: 0, handR: 0, torsoSY: 1 } },
  ], { l: 2, r: 2 }),
  // Conspiratorial lean toward camera.
  lean_in: keyed([
    { t: 0, v: {} },
    { t: 0.4, v: { torsoRot: 4, headRot: 5, headY: 8, hipRot: 1, torsoY: 4 } },
    { t: 1.3, v: { torsoRot: 3.5, headRot: 4, headY: 8 } },
    { t: 1.8, v: { torsoRot: 0, headRot: 0, headY: 0, hipRot: 0, torsoY: 0 } },
  ]),
  // Hand to the forehead (elbow raised out to the side, forearm back toward the face).
  facepalm: keyed([
    { t: 0, v: {} },
    { t: 0.4, v: { armUR: -143, armLR: -75, handR: -12, headRot: 9, headY: 10, torsoRot: 2 }, ease: "out" },
    { t: 1.3, v: { armUR: -141, armLR: -77, handR: -14, headRot: 11, headY: 12, torsoRot: 2 } },
    { t: 1.8, v: { armUR: 0, armLR: 0, handR: 0, headRot: 0, headY: 0, torsoRot: 0 } },
  ], { r: 2 }),
  // Replaces MediaGen's `think` (its hand stopped at the shoulder on a
  // connected FK arm): upper arm across the chest, forearm up, hand at chin.
  think: keyed([
    { t: 0, v: {} },
    { t: 0.45, v: { armUR: 42, armLR: 133, handR: -6, headRot: 5, headY: 3, lookX: 0.45, lookY: -0.5, torsoRot: -1.5 }, ease: "out" },
    { t: 1.7, v: { armUR: 44, armLR: 131, handR: -4, headRot: 6, headY: 3, lookX: 0.5, lookY: -0.55, torsoRot: -1.5 } },
    { t: 2.2, v: { armUR: 0, armLR: 0, handR: 0, headRot: 0, headY: 0, lookX: 0, lookY: 0, torsoRot: 0 } },
  ]),
  // Quick surprised flinch (lighter than MediaGen's combat recoil).
  react: keyed([
    { t: 0, v: {} },
    { t: 0.12, v: { torsoRot: -4, headRot: -6, headY: -10, armUL: 14, armLL: 30, armUR: -14, armLR: -30, rootY: -10 }, ease: "out" },
    { t: 0.5, v: { torsoRot: -2, headRot: -3, headY: -4, armUL: 8, armLL: 18, armUR: -8, armLR: -18, rootY: 0 } },
    { t: 1.0, v: { torsoRot: 0, headRot: 0, headY: 0, armUL: 0, armLL: 0, armUR: 0, armLR: 0 } },
  ], { l: 2, r: 2 }),
};

export const ACTIONS: Record<string, Clip> = { ...ported, ...NEW_ACTIONS };

/** Friendly names used by the generator / spec ("pointing", "nodding", ...). */
export const ACTION_ALIASES: Record<string, string> = {
  walking_in: "walk_in", walk: "walk_cycle", walking: "walk_cycle", waving: "wave", point: "point_forward",
  pointing: "point_forward", nodding: "nod", shrugging: "shrug", thinking: "think", laughing: "laugh",
  reacting: "react", talking: "explain", gesture: "explain", presenting: "present",
};
export function resolveAction(name: string): Clip | undefined {
  return ACTIONS[name] ?? ACTIONS[ACTION_ALIASES[name] ?? ""];
}

// ── Expressions (absolute face targets + small body attitude) ───────────────

export type ExpressionTarget = Partial<Record<ParamName, number>>;

function endState(name: string): ExpressionTarget {
  const c = convert(BAKED.expressions[name]);
  const o: ExpressionTarget = {};
  for (const [p, v] of Object.entries(c.tracks)) if (p !== "opacity") o[p as ParamName] = v![v!.length - 1];
  return o;
}

const EXTRA: Record<string, ExpressionTarget> = {
  neutral: { smile: 0.15 },
  happy: { smile: 0.8, lidLower: 0.45, eyeLOpen: 0.82, eyeROpen: 0.82, mouthH: 1, jaw: 0.2, teeth: 0.85, blush: 0.35, headRot: -2 },
  joyful: { smile: 1, lidLower: 0.8, jaw: 0.42, teeth: 0.9, blush: 0.6, eyeLOpen: 0.3, eyeROpen: 0.3 },
  angry: { smile: -0.55, browLY: 12, eyeLOpen: 0.72, eyeROpen: 0.72, headY: 6, torsoRot: 1.5 },
  // MediaGen's sad/hurt brows used the ANGRY direction (inner ends down);
  // sadness and pain raise the inner ends.
  sad: { browLRot: -14, browRRot: 14, browLY: 2, browRY: 2, smile: -0.6, eyeLOpen: 0.78, eyeROpen: 0.78, lookY: 0.45, headRot: 4, headY: 8, torsoSY: 0.985 },
  scared: { smile: -0.35, jaw: 0.3, teeth: 0.5, lookX: -0.2 },
  surprised: { smile: 0, jaw: 0.6, mouthRound: 0.45, headY: -6 },
  smug: { smile: 0.45, mouthSkew: 0.6, lidLower: 0.25, headRot: -3 },
  determined: { smile: -0.15, mouthW: 0.9 },
  evil_grin: { smile: 0.9, teeth: 1, jaw: 0.15, lidLower: 0.4 },
  confused: { smile: -0.25, mouthSkew: -0.5, headRot: 6, lookX: 0.3 },
  wink: { smile: 0.55, eyeLOpen: 0.12, lidLower: 0.3 },
  focused: { smile: 0, lidLower: 0.15 },
  embarrassed: { smile: 0.3, blush: 1, lookY: 0.5, lookX: -0.3, headRot: 5 },
  sigh: { smile: -0.15, eyeLOpen: 0.6, eyeROpen: 0.6, lookY: 0.3 },
  hurt: { browLRot: -16, browRRot: 16, smile: -0.7, jaw: 0.25, teeth: 0.8 },
};

/** Expressions MediaGen didn't have (absolute targets). */
const NEW_EXPRESSIONS: Record<string, ExpressionTarget> = {
  thinking: { browLRot: -6, browLY: -14, browRRot: 10, browRY: 6, eyeLOpen: 0.95, eyeROpen: 0.85, lookX: 0.55, lookY: -0.55, mouthSkew: 0.55, smile: -0.05, mouthW: 0.85, headRot: 5 },
  worried: { browLRot: -14, browLY: -12, browRRot: 14, browRY: -12, eyeLOpen: 1.12, eyeROpen: 1.12, smile: -0.45, mouthW: 0.85, lookX: -0.25, headY: 4, torsoSY: 0.99 },
  panicked: { browLRot: -16, browLY: -24, browRRot: 16, browRY: -24, eyeLOpen: 1.35, eyeROpen: 1.35, smile: -0.5, jaw: 0.5, teeth: 0.8, mouthRound: 0.2, headY: -4 },
  laughing: { browLRot: -10, browLY: -14, browRRot: 10, browRY: -14, eyeLOpen: 0.1, eyeROpen: 0.1, eyeLY: 8, eyeRY: 8, lidLower: 1, smile: 1, jaw: 0.6, teeth: 1, blush: 0.7, mouthW: 1.2, headRot: -4 },
  excited: { browLRot: -6, browLY: -18, browRRot: 6, browRY: -18, eyeLOpen: 1.15, eyeROpen: 1.15, smile: 0.9, jaw: 0.3, teeth: 0.9, mouthW: 1.15, blush: 0.35, headY: -4 },
  skeptical: { browLRot: 8, browLY: 6, browRRot: -16, browRY: -16, eyeLOpen: 0.7, eyeROpen: 0.95, smile: -0.1, mouthSkew: -0.6, mouthW: 0.85, headRot: -4 },
  curious: { browLRot: -5, browLY: -10, browRRot: 5, browRY: -10, eyeLOpen: 1.08, eyeROpen: 1.08, smile: 0.3, headRot: 6, lookX: 0.2 },
  proud: { browLY: -4, browRY: -4, eyeLOpen: 0.85, eyeROpen: 0.85, lidLower: 0.3, smile: 0.6, headRot: -3, headY: -6, torsoSY: 1.015 },
};

export const EXPRESSIONS: Record<string, ExpressionTarget> = {};
for (const name of Object.keys(BAKED.expressions)) EXPRESSIONS[name] = { ...endState(name), ...EXTRA[name] };
Object.assign(EXPRESSIONS, NEW_EXPRESSIONS);

export const EXPRESSION_ALIASES: Record<string, string> = {
  excitement: "excited", happiness: "happy", joy: "joyful", fear: "scared", anxious: "worried", nervous: "worried",
  curiosity: "curious", surprise: "surprised", anger: "angry", sadness: "sad", calm: "neutral", serious: "focused",
  confident: "proud", urgent: "worried", shocked: "surprised", amazed: "surprised", playful: "smug", inspiring: "proud",
  humor: "laughing", funny: "laughing", mysterious: "skeptical", dramatic: "focused", panic: "panicked", laugh: "laughing",
  think: "thinking", thoughtful: "thinking", sarcastic: "skeptical", warm: "happy",
};
export function resolveExpression(name: string | undefined): ExpressionTarget {
  if (!name) return EXPRESSIONS.neutral;
  const k = name.toLowerCase().trim();
  return EXPRESSIONS[k] ?? EXPRESSIONS[EXPRESSION_ALIASES[k] ?? ""] ?? EXPRESSIONS.neutral;
}
export function expressionName(name: string | undefined): string {
  const k = (name ?? "").toLowerCase().trim();
  return EXPRESSIONS[k] ? k : EXPRESSIONS[EXPRESSION_ALIASES[k] ?? ""] ? EXPRESSION_ALIASES[k] : "neutral";
}

// ── Idles ──────────────────────────────────────────────────────────────────

export const IDLES: Record<string, Clip> = {};
for (const [name, c] of Object.entries(BAKED.idles)) IDLES[name] = convert(c);
/** MediaGen's default idle set minus blink/look (procedural, seeded — see performance.ts). */
export const DEFAULT_IDLES = ["breathe", "sway", "idle_look", "finger_twitch", "weight_shift"];

/** Value of a clip track at time t (seconds), clamped (or wrapped when looping). */
export function sampleTrack(values: readonly number[], t: number, loop?: boolean, duration?: number): number {
  if (values.length === 0) return 0;
  let tt = t;
  if (loop && duration && duration > 0) tt = ((t % duration) + duration) % duration;
  const x = Math.max(0, Math.min(values.length - 1, tt * SAMPLE_HZ));
  const i = Math.floor(x), f = x - i;
  return i + 1 < values.length ? values[i] + (values[i + 1] - values[i]) * f : values[i];
}

/** Params a clip moves (for tests / inspection). */
export function clipParams(c: Clip): string[] {
  return Object.keys(c.tracks);
}

export function isRotation(p: ParamName): boolean {
  return PARAMS[p].tol === 0.15;
}

export type { Pose };
