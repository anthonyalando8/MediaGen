// packages/characters/src/lipsync.ts
//
// Audio-driven lip-sync, resolved at RENDER time.
//
// A character stores its speech as cue lists tied to AUDIO ASSETS, not to
// composition frames (`props.lipsync`, a JSON string — node props are
// scalars). Each frame the kind looks up where that asset's AudioTrack
// currently sits on the timeline (EvalCtx.audioTracks) and converts the
// composition frame into audio time. So moving, trimming or muting a
// voiceover clip in the editor keeps the mouth in sync with no re-bake, and
// preview and export (same evaluator, same tracks) are identical.
//
// Cue lists are produced by the Python pipeline (apps/python/src/lipsync.py)
// from Whisper word timings + espeak IPA phonemes, gated by the voice
// recording's RMS envelope so the mouth rests in real pauses.
//
// Format of props.lipsync:
//   [{ "a": "<audio asset id>", "c": "<t>:<viseme>[:<amp>],..." }, ...]
//   t   = seconds into the audio FILE (not the clip), ascending
//   amp = optional 0..1.5 openness scale (loudness), default 1
//
// Visemes are MediaGen's Preston Blair set (visemeLibrary.js), kept verbatim
// so its PHONEME_TO_VISEME table and any MediaGen-authored cue data carry over.

import type { AudioTrack } from "core";
import type { MouthParams } from "./art/face";

export const VISEMES = ["rest", "MBP", "F_V", "TH", "EE_IH", "AH_AA", "EH", "OH_OW", "WQ", "D_T_N"] as const;
export type Viseme = (typeof VISEMES)[number];

/** Viseme mouth shapes (speech layer). `open` is relative to the face's max mouth height. */
export const VISEME_SHAPES: Record<Viseme, Partial<MouthParams>> = {
  rest: { open: 0 },
  MBP: { open: 0, press: 1, w: 0.94 },
  F_V: { open: 0.2, teethU: 1, fv: 1, w: 1.02 },
  TH: { open: 0.24, teethU: 0.8, tongue: 0.9, w: 1.02 },
  EE_IH: { open: 0.3, w: 1.2, smile: 0.32, teethU: 0.9, teethL: 0.6 },
  AH_AA: { open: 0.9, w: 1.04, teethU: 0.55, tongue: 0.45 },
  EH: { open: 0.52, w: 1.1, teethU: 0.7, tongue: 0.3 },
  OH_OW: { open: 0.58, w: 0.86, round: 0.8 },
  WQ: { open: 0.3, w: 0.74, round: 1 },
  D_T_N: { open: 0.27, w: 1.06, teethU: 0.85, teethL: 0.6, tongue: 0.25 },
};

/** MediaGen's ARPAbet table (visemeLibrary.js PHONEME_TO_VISEME), verbatim. */
export const PHONEME_TO_VISEME: Record<string, Viseme> = {
  SIL: "rest", SP: "rest", "": "rest",
  M: "MBP", B: "MBP", P: "MBP", F: "F_V", V: "F_V", TH: "TH", DH: "TH",
  T: "D_T_N", D: "D_T_N", N: "D_T_N", L: "D_T_N",
  AA: "AH_AA", AO: "AH_AA", AH: "AH_AA", AW: "AH_AA",
  AE: "EE_IH", EY: "EH", EH: "EH", AY: "EH", AX: "EH", IH: "EE_IH", IY: "EE_IH",
  OW: "OH_OW", OY: "OH_OW", UH: "OH_OW", UW: "WQ", W: "WQ", Y: "EE_IH", HH: "AH_AA",
  S: "D_T_N", Z: "D_T_N", SH: "D_T_N", ZH: "D_T_N", CH: "D_T_N", JH: "D_T_N",
  K: "D_T_N", G: "D_T_N", NG: "D_T_N", R: "EH", ER: "EH",
};

export interface Cue { t: number; v: Viseme; amp: number }
export interface LipsyncSegment { assetId: string; cues: Cue[] }

const parseCache = new Map<string, LipsyncSegment[]>();

/** Parses props.lipsync. Malformed input degrades to "no speech" (never throws in render). */
export function parseLipsync(raw: unknown): LipsyncSegment[] {
  if (typeof raw !== "string" || raw.length < 2) return [];
  const hit = parseCache.get(raw);
  if (hit) return hit;
  let segs: LipsyncSegment[] = [];
  try {
    const arr = JSON.parse(raw) as unknown;
    if (Array.isArray(arr)) {
      segs = arr.flatMap((s): LipsyncSegment[] => {
        if (!s || typeof s !== "object") return [];
        const { a, c } = s as { a?: unknown; c?: unknown };
        if (typeof a !== "string" || typeof c !== "string") return [];
        return [{ assetId: a, cues: parseCues(c) }];
      });
    }
  } catch { segs = []; }
  if (parseCache.size > 256) parseCache.clear();
  parseCache.set(raw, segs);
  return segs;
}

export function parseCues(c: string): Cue[] {
  const out: Cue[] = [];
  for (const part of c.split(",")) {
    const [ts, vs, as] = part.split(":");
    const t = Number(ts);
    if (!Number.isFinite(t)) continue;
    const v = (VISEMES as readonly string[]).includes(vs) ? (vs as Viseme) : "rest";
    const amp = as === undefined ? 1 : Math.max(0, Math.min(1.5, Number(as) || 0));
    out.push({ t, v, amp });
  }
  out.sort((x, y) => x.t - y.t);
  return out;
}

export function formatCues(cues: readonly Cue[]): string {
  return cues.map((c) => `${+c.t.toFixed(3)}:${c.v}${c.amp !== 1 ? `:${+c.amp.toFixed(2)}` : ""}`).join(",");
}

/** The speech mouth at one instant: a blend of (up to) two visemes. */
export interface SpeechState { a: Viseme; b: Viseme; w: number; amp: number }

/** Mouth moves slightly BEFORE the sound (anticipation reads as in-sync). */
const LEAD = 0.04;
/** Viseme cross-fade length (s): mouths move continuously, never snap. */
const XFADE = 0.07;

/** Speech state at an audio-file time, or null when the character is silent. */
export function speechAt(cues: readonly Cue[], audioT: number): SpeechState | null {
  if (cues.length === 0) return null;
  const t = audioT + LEAD;
  if (t < cues[0].t - XFADE || t > cues[cues.length - 1].t + 0.3) return null;
  // Binary search: last cue with c.t <= t.
  let lo = 0, hi = cues.length - 1, i = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (cues[m].t <= t) { i = m; lo = m + 1; } else hi = m - 1; }
  if (i < 0) {
    // Before the first cue: ease out of rest into it.
    const w = smooth(1 - (cues[0].t - t) / XFADE);
    return { a: "rest", b: cues[0].v, w, amp: cues[0].amp };
  }
  const cur = cues[i], next = cues[i + 1];
  if (!next) return { a: cur.v, b: cur.v, w: 0, amp: cur.amp };
  // Hold each viseme for at least 60% of its slot so short closures (M/B/P,
  // F/V) actually read, then cross-fade into the next.
  const start = Math.max(cur.t, Math.min(Math.max(cur.t + 0.6 * (next.t - cur.t), next.t - XFADE), next.t - 0.05));
  const w = smooth((t - start) / Math.max(1e-4, next.t - start));
  return { a: cur.v, b: next.v, w, amp: cur.amp + (next.amp - cur.amp) * w };
}

const smooth = (x: number) => { const c = Math.max(0, Math.min(1, x)); return c * c * (3 - 2 * c); };

/**
 * Where is `assetId` playing at composition `frame`? Returns the audio-file
 * time, or null if no unmuted track of that asset covers the frame.
 */
export function audioTimeAt(tracks: readonly AudioTrack[] | undefined, assetId: string, frame: number, fps: number): number | null {
  if (!tracks) return null;
  for (const tr of tracks) {
    if (tr.assetId !== assetId || tr.muted) continue;
    if (frame < tr.startFrame) continue;
    if (tr.endFrame !== undefined && frame >= tr.endFrame) continue;
    const t = (frame - tr.startFrame) / fps + (tr.trimIn ?? 0);
    if (tr.trimOut !== undefined && t > tr.trimOut) continue;
    return t;
  }
  return null;
}

/** Resolves the speech state for a character at a composition frame. */
export function resolveSpeech(
  raw: unknown, frame: number, fps: number, tracks: readonly AudioTrack[] | undefined,
): SpeechState | null {
  for (const seg of parseLipsync(raw)) {
    const at = audioTimeAt(tracks, seg.assetId, frame, fps);
    if (at === null) continue;
    const s = speechAt(seg.cues, at);
    if (s) return s;
  }
  return null;
}

const KEYS: (keyof MouthParams)[] = ["w", "open", "smile", "round", "teethU", "teethL", "tongue", "press", "fv", "skew", "dy"];

/**
 * Combines the resting/expression mouth with speech.
 * `base` comes from the pose (expression channels); speech replaces the
 * opening/shape but keeps the expression's character (a smiling speaker
 * still smiles, a frowning one still frowns, a wide-mouthed laugh stays wide).
 */
export function combineMouth(base: MouthParams, speech: SpeechState | null, intensity = 1): MouthParams {
  if (!speech || intensity <= 0) return base;
  const va = VISEME_SHAPES[speech.a], vb = VISEME_SHAPES[speech.b];
  const pick = (k: keyof MouthParams, d: number) => {
    const a = va[k] ?? d, b = vb[k] ?? d;
    return a + (b - a) * speech.w;
  };
  const amp = speech.amp * intensity;
  const out: MouthParams = { ...base };
  out.open = Math.max(base.open * 0.35, pick("open", 0) * amp + base.open * 0.25);
  out.w = base.w * pick("w", 1);
  out.round = Math.max(base.round * 0.5, pick("round", 0));
  out.teethU = Math.max(pick("teethU", 0), base.teethU * 0.5);
  out.teethL = Math.max(pick("teethL", 0), base.teethL * 0.3);
  out.tongue = pick("tongue", 0);
  out.press = pick("press", 0);
  out.fv = pick("fv", 0);
  out.smile = base.smile * 0.75 + pick("smile", 0);
  for (const k of KEYS) if (!Number.isFinite(out[k])) out[k] = base[k];
  return out;
}
