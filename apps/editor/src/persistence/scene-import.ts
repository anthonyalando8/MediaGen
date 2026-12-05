// apps/editor/src/persistence/scene-import.ts
//
// scene.json  →  Project  compiler. This is the bridge from the AI pipeline
// (script → scene.json, with per-word timing) into the editor: a scene is
// compiled to a normal `Project` (comps + nodes + audioTracks) that
// `loadProjectDocument` opens like any other document — fully editable.
//
// WHY WORDS ARE INDIVIDUAL NODES (not rich-text spans)
// ----------------------------------------------------
// The word-synced caption is the whole point of `word_times`. Rich-text
// `props.spans` could express it, BUT the persistence schema
// (packages/schema ProjectSchema) types a node's `props` as
// `z.record(ScalarSchema)` — arrays-of-span-objects are NOT scalars, so a
// project using `props.spans` fails validation the moment it's saved to a
// `.seabytes` file and re-opened. So each body word is compiled to its own
// `text` node with a first-class `props.fill` COLOR CHANNEL for the
// spoken-word highlight — schema-clean, round-trips through save/open, and
// happens to be more editable (every word is its own animatable layer).
//
// WHAT THIS v1 COMPILES (per beat, laid end-to-end on the timeline by
// `duration_ms`):
//   • a group node (organization + a future camera hook)
//   • HUD tag  (e.g. "// HOOK")           — small, accent
//   • keyword  (e.g. "UNPOPULAR LEADER")  — large display, fg/spike
//   • body     — one text node PER WORD, wrapped + aligned by this compiler
//                (no reliance on renderer align), each highlighting as it's
//                spoken (props.fill channel timed from word_times), emphasis
//                words (`*asterisks*` in body, or emphasis_times) held in the
//                spike accent
//   • brand    (e.g. "SeaBytes")          — small, accent
//
// DELIBERATELY v2 (documented in patches/scene-import/README.md, needs a few
// additive scene.json fields): voiceover audio track, b-roll visuals from
// `visual_query`, camera moves from `camera`/`entry_vector`, and
// per-transition effects. Kept out of v1 so every node it emits is
// schema-valid and renders predictably.

import { createId, toFrame } from "core";
import type { AssetRef, AudioTrack, ColorOKLCH, Composition, Frame, Node, Project } from "core";
import { CURRENT_SCHEMA_VERSION } from "schema";
import { kenBurnsPreset } from "motion";

// ── Shared text pipeline (extracted P0/P1 — see ./text and the Text
//    Architecture review). scene-import now owns COMPOSITION + MOTION + the
//    legacy word-caption path only; typography, fitting, measurement, node
//    factories and the representation library live under ./text, so those are
//    IMPORTED here, never redefined. ──
import type { SceneWordTime, SceneVisual, SceneLayerSource, SceneLayer, SceneBeat } from "./text/scene-types";
import { measureText, spaceWidth, normWord } from "./text/services/measure";
import { rolePx, floorPxFor } from "./text/services/type-scale";
import { LINE_H_BODY, fitTextToBox } from "./text/services/layout";
import { EASE_OUT, eased } from "./text/services/reveal";
import { textNode, lowerThirdNodes } from "./text/services/nodes";
import { buildTextRegion } from "./text/build-text-region";
import * as textRegistry from "./text/registry";
import { presenterShotChildren, presenterCharacterNode, presenterPlacement, type SceneCast } from "./presenter";
import { lectureHallChildren, hallBackdropSvg, hallFrontSvg } from "./lecture-hall";

// Back-compat: fitWrappedLines moved to ./text/services/layout. Re-exported
// here so existing importers (scene-import-text-fit.test.ts) keep resolving
// until they're repointed.
export { fitWrappedLines } from "./text/services/layout";

/**
 * P4 compat flag. `false` (default) = `text_over_dimmed` compiles through the
 * original `buildBeatGroup`, byte-for-byte as before. `true` = it routes
 * through the unified layer compiler (`buildBeatGroupFromLayers` + the
 * `word-caption` representation for the body + the legacy hud/keyword chrome
 * below). Flip to `true` only after golden-file parity is confirmed across a
 * few real generations; then `buildBeatGroup` + `fitWrappedLines` can be
 * deleted and this flag removed. NOTE: the layer path draws the background
 * from `layers[]` (one scrim, no second dim-band; no Ken Burns), so the look
 * is close but not pixel-identical — this is the intended consolidation, not a
 * silent swap. */
export const COMPILE_TEXT_OVER_DIMMED_VIA_LAYERS = true;

// ── scene.json shape (only the fields this compiler reads) ──────────────────

interface SceneAsset {
  id: string;
  kind: "image" | "video" | "audio";
  url: string;
  hash?: string;
  poster?: string;
  width?: number;
  height?: number;
}
interface ScenePalette {
  accent?: string;
  spike?: string;
  bg?: string;
  fg?: string;
}
export interface SceneDoc {
  video_id?: string;
  /** Contract version stamped by scene_export.py (e.g. "scene/2.0"). Not read
   * by the compiler, but present in every emitted scene.json — declared so
   * callers/tests can set it without a type error. */
  schema?: string;
  theme?: string;
  fps?: number;
  width?: number;
  height?: number;
  palette?: ScenePalette;
  brand?: string;
  assets?: SceneAsset[];                 // NEW (v2): resolved media library
  beats?: SceneBeat[];
  /** Background music (see assets/bgm/README.md — entirely opt-in
   * server-side, absent unless a bgm file matched). */
  bgm?: { asset_id: string; volume?: number };
  /** Gain-over-time keyframes for ducking `bgm` under narration
   * (audio_mix.py's compute_ducking_envelope). Compiled directly into the
   * bgm AudioTrack's `gainAutomation` (core's AudioTrack — {atMs, gainDb},
   * same shape, no conversion needed) — see the bgm track construction
   * below. */
  music_automation?: { at_ms: number; gain_db: number }[];
  /** Optional character presenter (apps/python/src/presenter.py). Absent =
   * no character anywhere; per-beat staging lives in `beat.presenter`. */
  cast?: SceneCast;
}

/** A beat's visual after its asset kind has been resolved against `assets[]`. */
interface ResolvedVisual {
  assetId: string;
  kind: "image" | "video";
  fit: "cover" | "contain" | "fill";
  opacity: number;
}

// ── Transitions (slice 2) ────────────────────────────────────────────────────

interface TransitionDef { preset: string; props: Record<string, unknown>; }

/** Whip-pan angle (radians) from the previous beat's camera exit vector. */
function whipAngle(v?: { x: number; y: number }): number {
  if (!v || (v.x === 0 && v.y === 0)) return 0;
  return Math.atan2(v.y, v.x);
}

/**
 * Map a scene `transition` name to a registered editor transition preset
 * (packages/effects/src/transitions). Returns null for `cut`/unknown → a hard
 * cut with no overlap. `bg` colours the dip; `entry` aims the whip.
 */
function mapTransition(name: string | undefined, bg: ColorOKLCH, entry?: { x: number; y: number }): TransitionDef | null {
  switch ((name ?? "").toLowerCase()) {
    case "slam_cut":
    case "slam":
      return { preset: "slam", props: { zoomStart: 1.4, flashIntensity: 0.8 } };
    case "dip_black":
    case "dip":
      return { preset: "dip", props: { color: bg } };
    case "flash":
      return { preset: "dip", props: { color: { l: 1, c: 0, h: 0 } } }; // dip to white
    case "whip_pan":
    case "whip":
      return { preset: "whip", props: { angle: whipAngle(entry), blurAmount: 0.06 } };
    case "blur_wipe":
    case "wipe":
      return { preset: "wipe-linear", props: { angle: 0, feather: 0.09 } };
    case "fade":
      return { preset: "cross-dissolve", props: {} };
    default:
      return null; // cut / unknown → hard cut
  }
}

// ── Camera moves + effects (slice 3) ─────────────────────────────────────────

/** Linear-interpolates a channel's own value at an arbitrary absolute frame
 * — ignores bezier easing, which is an acceptable approximation for the
 * short (~150-600ms) pattern-interrupt bursts below; the difference from
 * true bezier interpolation is imperceptible over a window that small. */
function lerpValue(a: any, b: any, t: number): any {
  if (typeof a === "number") return a + (b - a) * t;
  const out: any = {};
  for (const key of Object.keys(a)) out[key] = a[key] + ((b[key] ?? a[key]) - a[key]) * t;
  return out;
}

function valueAtFrame(keys: any[], frame: number): any {
  if (keys.length === 0) return undefined;
  if (frame <= keys[0].frame) return keys[0].value;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (frame >= a.frame && frame <= b.frame) {
      const t = b.frame === a.frame ? 0 : (frame - a.frame) / (b.frame - a.frame);
      return lerpValue(a.value, b.value, t);
    }
  }
  return keys[keys.length - 1].value;
}

/** Layers a brief multiplicative scale punch onto an EXISTING vec2
 * transform.scale channel's own natural progression, instead of returning a
 * second channel for the same path (a node is only expected to carry one
 * channel per path — see MotionPanel's own "replace channels on the same
 * path" convention; two independent transform.scale channels on one node is
 * unspecified/fights itself). Used by cameraChannels' "slam" handling. */
function withScalePunch(ch: any, start: number, peakF: number, burstF: number, punch: number): any {
  const at = (f: number) => valueAtFrame(ch.keys, f) as { x: number; y: number };
  const base0 = at(start), base1 = at(start + peakF), base2 = at(start + burstF);
  const punchKeys = [
    { frame: toFrame(start), value: base0, interp: "linear" as const },
    { frame: toFrame(start + peakF), value: { x: base1.x * punch, y: base1.y * punch }, interp: "linear" as const },
    { frame: toFrame(start + burstF), value: base2, interp: "linear" as const },
  ];
  return { ...ch, keys: [...ch.keys, ...punchKeys].sort((a: any, b: any) => a.frame - b.frame) };
}

/** Holds a motion channel flat across [freezeStart, freezeEnd] — the
 * "freeze" pattern interrupt's actual mechanism: there's no separate
 * "paused" playback state in this evaluator, so a flat plateau spliced into
 * the keyframe curve reads the same way as motion genuinely pausing. */
function withFreezeHold(ch: any, freezeStart: number, freezeEnd: number): any {
  const v = valueAtFrame(ch.keys, freezeStart);
  const holdKeys = [
    { frame: toFrame(freezeStart), value: v, interp: "linear" as const },
    { frame: toFrame(freezeEnd), value: v, interp: "linear" as const },
  ];
  return { ...ch, keys: [...ch.keys, ...holdKeys].sort((a: any, b: any) => a.frame - b.frame) };
}

/** Small deterministic string hash (FNV-1a, 32-bit) — used to pick a
 * beat's Ken Burns direction/drift-sign from its OWN content (id, falling
 * back to keyword/body) instead of `beatIndex % 2`. Deterministic (the same
 * beat always drifts the same way, so re-generating/re-importing the same
 * scene.json is reproducible) but not a mechanical left-right-left-right
 * alternation — two adjacent beats with unrelated content are just as
 * likely to drift the same way as opposite ways, which reads as directed
 * rather than metronomic. */
function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Camera move → group transform channels. Applied to the beat GROUP so the
 * whole beat (text + b-roll) moves together. Uses the same proven keyframed
 * `channels` mechanism as the word-sync/Ken Burns work — no effect uniforms.
 *
 * `pi` (the beat's `pattern_interrupt`) is threaded in only for "slam": a
 * slam punch is a transform.scale burst too, so it's layered onto whatever
 * scale channel this function already returns (push_in/pull_out/snap_zoom)
 * rather than returned as a second, competing transform.scale channel — see
 * `withScalePunch`.
 */
function cameraChannels(camera: string | undefined, pi: string | null | undefined, start: number, dur: number, W: number, H: number, k: number): any[] {
  // Node visibility ends at start+duration EXCLUSIVELY.
  const end = start + Math.max(1, dur - 1);
  const scaleCh = (v0: number, v1: number, fast = false) => ({
    id: createId(),
    path: "transform.scale",
    type: "vec2" as const,
    keys: fast
      // snap+hold: fast ease-out feels like the intended "snap", not a linear ramp
      ? [
          { frame: toFrame(start), value: { x: v0, y: v0 }, interp: "bezier" as const, ...EASE_OUT },
          { frame: toFrame(start + Math.min(6, Math.floor(dur * 0.3))), value: { x: v1, y: v1 }, interp: "linear" as const },
        ]
      : [
          { frame: toFrame(start), value: { x: v0, y: v0 }, interp: "bezier" as const },
          { frame: toFrame(end), value: { x: v1, y: v1 }, interp: "linear" as const },
        ],
  });
  const posY = (y0: number, y1: number) => ({
    id: createId(),
    path: "transform.position",
    type: "vec3" as const,
    keys: [
      { frame: toFrame(start), value: { x: 0, y: y0, z: 0 }, interp: "bezier" as const },
      { frame: toFrame(end), value: { x: 0, y: y1, z: 0 }, interp: "linear" as const },
    ],
  });
  const moves: any[] = (() => {
    switch ((camera ?? "").toLowerCase()) {
      case "push_in":
        return [scaleCh(1.0, 1.0 + 0.05 * k)];
      case "pull_out":
        return [scaleCh(1.0 + 0.06 * k, 1.0)];
      case "snap_zoom":
        return [scaleCh(1.0 + 0.12 * k, 1.0, true)];
      case "tilt_up":
        return [posY(Math.round(H * 0.03 * k), 0)];
      case "handheld":
      case "micro_shake": {
        const amp = Math.max(2, Math.round(W * 0.006 * k));
        const fr = [0, 0.14, 0.29, 0.43, 0.57, 0.71, 0.86, 1];
        const pat = [[0, 0], [1, -1], [-1, 1], [1, 1], [-1, -1], [1, 0], [0, 1], [0, 0]];
        return [
          {
            id: createId(),
            path: "transform.position",
            type: "vec3" as const,
            // bezier per segment — a purely linear jitter pattern reads as a
            // mechanical zigzag; easing each hop softens it into something
            // closer to organic handheld motion.
            keys: fr.map((f, i) => ({
              frame: toFrame(start + Math.min(dur - 1, Math.round(dur * f))),
              value: { x: pat[i][0] * amp, y: pat[i][1] * amp, z: 0 },
              interp: i < fr.length - 1 ? ("bezier" as const) : ("linear" as const),
            })),
          },
        ];
      }
      default:
        return [];
    }
  })();

  if ((pi ?? "").toLowerCase() === "slam") {
    const burstF = Math.max(3, Math.min(Math.round(dur * 0.15), 9));
    const peakF = Math.max(1, Math.round(burstF * 0.35));
    const punch = 1 + (0.08 + 0.06 * k);
    const scaleIdx = moves.findIndex((c) => c.path === "transform.scale");
    if (scaleIdx !== -1) {
      moves[scaleIdx] = withScalePunch(moves[scaleIdx], start, peakF, burstF, punch);
    } else {
      moves.push({
        id: createId(), path: "transform.scale", type: "vec2" as const,
        keys: [
          { frame: toFrame(start), value: { x: 1, y: 1 }, interp: "linear" as const },
          { frame: toFrame(start + peakF), value: { x: punch, y: punch }, interp: "linear" as const },
          { frame: toFrame(start + burstF), value: { x: 1, y: 1 }, interp: "linear" as const },
        ],
      });
    }
  }

  return moves;
}

type GeneratedMotionRole = "media" | "primary" | "text" | "support" | "scrim" | "group";

/** Deterministic role inference for the current scene/3.0 contract. Exact
 * keyframes stay compiler-owned; the LLM never writes renderer details. */
function motionRole(layer: SceneLayer): GeneratedMotionRole {
  if (layer.role === "background") return "media";
  if (layer.role === "foreground") return layer.slot === "pip" ? "support" : "primary";
  if (layer.role === "text" || layer.role === "lower_third") return "text";
  if (layer.role === "scrim") return "scrim";
  return "support";
}

function lifecycleOpacity(start: number, dur: number, delay: number, exit: boolean): any {
  const entry = Math.max(3, Math.min(8, Math.round(dur * 0.08)));
  const exitF = Math.max(3, Math.min(7, Math.round(dur * 0.07)));
  const keys: any[] = [
    { frame: toFrame(start), value: 0, interp: "bezier" as const, ...EASE_OUT },
    { frame: toFrame(Math.min(start + dur - 1, start + delay + entry)), value: 1, interp: "linear" as const },
  ];
  if (exit && dur > entry + exitF + delay + 2) {
    keys.push(
      { frame: toFrame(start + dur - exitF), value: 1, interp: "bezier" as const },
      { frame: toFrame(start + dur - 1), value: 0, interp: "linear" as const },
    );
  }
  return { id: createId(), path: "opacity", type: "scalar" as const, keys };
}

/** Motion lifecycle for generated media/support layers. Camera intent is
 * applied here, not to the beat group, so captions remain readable and parent
 * and child transforms cannot double-apply the same move. */
function layerMotionChannels(
  layer: SceneLayer,
  beat: SceneBeat,
  layerIndex: number,
  start: number,
  dur: number,
  fps: number,
  W: number,
  H: number,
  k: number,
  transitionHandoff: boolean,
): any[] {
  const role = motionRole(layer);
  if (role === "scrim" || role === "text") return [];
  const requested = layer.animation?.camera ?? layer.animation?.motion ?? beat.camera;
  const camera = (requested ?? "").toLowerCase();
  const intentionalHold = layer.animation?.intentional_hold || beat.intentional_hold;
  const delay = role === "support" ? Math.min(6, 2 + layerIndex * 2) : 0;
  const channels = [lifecycleOpacity(start, dur, delay, !transitionHandoff)];
  if (intentionalHold) return channels;

  const move = cameraChannels(camera, null, start, dur, W, H, k);
  if (move.length) channels.push(...move);
  else if (dur > 6 * fps) {
    // Calm/static long-form still gets one subtle, visible media-only breath.
    channels.push({
      id: createId(), path: "transform.scale", type: "vec2" as const,
      keys: [
        { frame: toFrame(start), value: { x: 1, y: 1 }, interp: "bezier" as const, ...EASE_OUT },
        { frame: toFrame(start + dur - 1), value: { x: 1.035, y: 1.035 }, interp: "linear" as const },
      ],
    });
  }
  return channels;
}

/** Background treatment → a static effect on the b-roll media node (plain uniforms, no time animation needed). */
function bgEffect(bg: string | undefined): any | null {
  switch ((bg ?? "").toLowerCase()) {
    case "glow":
      return { id: createId(), effect: "glow", enabled: true, props: { threshold: 0.55, intensity: 0.35, radius: 5 } };
    case "noise":
      return { id: createId(), effect: "film-grain", enabled: true, props: { amount: 0.08, seed: 7 } };
    default:
      return null;
  }
}

/** Background types that get a synthesized full-bleed pattern (when the beat has no photo b-roll). */
function wantsBgImage(bg: string | undefined): boolean {
  return ["grid", "lines", "gradient", "abstract"].includes((bg ?? "").toLowerCase());
}

/** Generate a comp-sized SVG background (grid/lines/gradient) as a data: URL, tinted from the palette. */
function bgSvgDataUrl(type: string, W: number, H: number, accent: string, bg: string): string {
  const t = type.toLowerCase();
  // Exposé lecture hall (./lecture-hall.ts): its own vector set, with and
  // without a presenter's podium.
  if (t === "hall" || t === "hall_np") return hallBackdropSvg(W, H, accent, t === "hall");
  if (t === "hall_front" || t === "hall_front_np") return hallFrontSvg(W, H, accent, t === "hall_front");
  // "studio" is an overlay (transparent base) — it sits over the presenter
  // shot's blurred footage; the comp background shows through otherwise.
  const base = t === "studio" ? "" : `<rect width="${W}" height="${H}" fill="${bg}"/>`;
  let inner = "";
  if (t === "studio") {
    // Presenter-shot backdrop: soft accent glow behind the presenter + a
    // darker floor band, so the character reads as standing in a set.
    const land = W > H * 1.05;
    const cx = land ? 0.79 : 0.5, cy = land ? 0.55 : 0.74;
    inner = `<defs><radialGradient id="r" cx="${cx}" cy="${cy}" r="${land ? 0.5 : 0.62}"><stop offset="0" stop-color="${accent}" stop-opacity="0.55"/><stop offset="0.45" stop-color="${accent}" stop-opacity="0.22"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.35"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#r)"/><rect width="${W}" height="${H}" fill="url(#f)"/>`;
  } else if (t === "grid") {
    inner = `<defs><pattern id="p" width="80" height="80" patternUnits="userSpaceOnUse"><path d="M80 0H0V80" fill="none" stroke="${accent}" stroke-opacity="0.12" stroke-width="2"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#p)"/>`;
  } else if (t === "lines") {
    inner = `<defs><pattern id="p" width="46" height="46" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="23" height="46" fill="${accent}" fill-opacity="0.06"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#p)"/>`;
  } else {
    // gradient / abstract: soft accent wash from a corner
    inner = `<defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="${accent}" stop-opacity="0.28"/><stop offset="1" stop-color="${bg}" stop-opacity="0"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#g)"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${base}${inner}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

interface PatternInterruptResult {
  /** GLSL effect refs to push onto the beat group's effects[] — chroma/invert/flash/iris. */
  effects: any[];
  /** Channels safe to push directly onto the group's channels[] as-is —
   * currently only "tilt"'s rotation burst, since nothing else the group
   * emits ever animates transform.rotation, so there's no path collision. */
  extraChannels: any[];
  /** "freeze" only — an absolute-frame window during which any transform.*
   * channel already animating this beat (the group's own camera move, and,
   * in buildBeatGroup's per-visual path, the b-roll's own Ken Burns) should
   * hold flat instead of progressing. */
  freeze: { start: number; end: number } | null;
}

/**
 * Resolves a beat's `pattern_interrupt` into concrete render effects. Covers
 * every value the prompts authorize (prompts/formats/*\/prompt.txt:
 * "", slam, chroma, iris, tilt, flash, freeze, invert). Previously only
 * chroma/invert/flash were implemented here — slam/iris/tilt/freeze fell
 * through to a silent no-op despite being LLM-legal, and "slam" specifically
 * is both the prompts' own worked hook-beat example AND visuals.py's
 * default/hook auto-pick value (`_PI_BY_SCENE`), so it's very likely the
 * single most common pattern-interrupt value the pipeline actually produces.
 *
 * chroma/invert/flash render as a brief GLSL uniform ramp (0→peak→0, the
 * original mechanism, using the `fx.<ref.id>.<prop>` channel convention the
 * evaluator's sampleEffectProps reads). iris is the same shape against the
 * registered `vignette` effect. slam/tilt are camera-level disruptions (a
 * scale punch, a rotation jitter) rather than shader effects, so they come
 * back as channels instead of effect refs — slam specifically is resolved
 * by `cameraChannels` itself (see its own doc), not here, since it needs to
 * layer onto an existing transform.scale channel rather than compete with
 * one. freeze has no effect/channel of its own: it returns a hold window the
 * caller applies to whatever motion is already animating this beat.
 */
function resolvePatternInterrupt(pi: string | null | undefined, start: number, dur: number, fps: number, k: number): PatternInterruptResult | null {
  const name = (pi ?? "").toLowerCase();
  if (!name) return null;
  const burstF = Math.max(3, Math.min(Math.round(fps * 0.3), Math.floor(dur * 0.4)));
  const peakF = Math.max(1, Math.round(burstF * 0.35));
  const id = createId();
  const ramp = (prop: string, peak: number) => ({
    id: createId(),
    path: `fx.${id}.${prop}`,
    type: "scalar" as const,
    keys: [
      { frame: toFrame(start), value: 0, interp: "linear" as const },
      { frame: toFrame(start + peakF), value: peak, interp: "linear" as const },
      { frame: toFrame(start + burstF), value: 0, interp: "linear" as const },
    ],
  });
  const none: PatternInterruptResult = { effects: [], extraChannels: [], freeze: null };
  switch (name) {
    case "chroma":
      return { ...none, effects: [{ id, effect: "chromatic-aberration", enabled: true, props: { amount: 0 }, channels: [ramp("amount", 4 + 8 * k)] }] };
    case "glitch": // not in any prompt's vocabulary, but harmless to keep as an alias of "invert"'s treatment
    case "invert":
      return {
        ...none,
        effects: [{
          id,
          effect: "glitch",
          enabled: true,
          props: { intensity: 0, speed: 3, time: 0 },
          channels: [
            ramp("intensity", 8 + 14 * k),
            {
              id: createId(),
              path: `fx.${id}.time`,
              type: "scalar" as const,
              keys: [
                { frame: toFrame(start), value: 0, interp: "linear" as const },
                { frame: toFrame(start + burstF), value: 20, interp: "linear" as const },
              ],
            },
          ],
        }],
      };
    case "flash":
      return { ...none, effects: [{ id, effect: "glow", enabled: true, props: { threshold: 0.4, intensity: 0, radius: 6 }, channels: [ramp("intensity", 1.0 + 0.8 * k)] }] };
    case "iris":
      // Vignette "tightens": amount ramps up and radius pulls in, then both
      // release. packages/effects/src/effects/vignette.ts's amount/radius
      // are both 0..1 (defaults 0.5/0.75) — 0 amount = no vignette at rest.
      return {
        ...none,
        effects: [{
          id, effect: "vignette", enabled: true, props: { radius: 0.75, softness: 0.45, amount: 0 },
          channels: [
            ramp("amount", Math.min(1, 0.35 + 0.35 * k)),
            {
              id: createId(), path: `fx.${id}.radius`, type: "scalar" as const,
              keys: [
                { frame: toFrame(start), value: 0.75, interp: "linear" as const },
                { frame: toFrame(start + peakF), value: 0.42, interp: "linear" as const },
                { frame: toFrame(start + burstF), value: 0.75, interp: "linear" as const },
              ],
            },
          ],
        }],
      };
    case "tilt": {
      // 1.5deg rotation jitter — brief dutch-angle snap, back to level. Safe
      // as a standalone channel: nothing else this compiler emits animates
      // transform.rotation (a STATIC composition:"tilt" frame rotation, if
      // present on the same beat, only sets the group's base rotation value
      // — see buildBeatGroup — not a channel, so no path collision there
      // either). Node.transform.rotation is in DEGREES, not radians
      // (packages/core/src/evaluator/compose-transform.ts converts
      // internally) — this value is a plain degree count, unconverted.
      const deg = 1.5 * (0.6 + 0.6 * k);
      return {
        ...none,
        extraChannels: [{
          id: createId(), path: "transform.rotation", type: "scalar" as const,
          keys: [
            { frame: toFrame(start), value: 0, interp: "linear" as const },
            { frame: toFrame(start + peakF), value: deg, interp: "linear" as const },
            { frame: toFrame(start + burstF), value: 0, interp: "linear" as const },
          ],
        }],
      };
    }
    case "slam":
      // Handled by cameraChannels() — it needs to layer onto (or stand in
      // for) whatever transform.scale channel a push_in/pull_out/snap_zoom
      // camera already produces for this beat. Nothing further to do here.
      return none;
    case "freeze": {
      const holdF = Math.max(6, Math.min(Math.round(fps * 0.6), Math.floor(dur * 0.5)));
      const holdStart = start + Math.round(dur * 0.15);
      const holdEnd = Math.min(holdStart + holdF, start + dur);
      return { ...none, freeze: { start: holdStart, end: holdEnd } };
    }
    default:
      return null;
  }
}

interface ThemeGrade { effect: string; props: Record<string, unknown>; }

/**
 * Maps the scene's global `theme` (one value for the whole video, LLM-
 * chosen in `global.theme`) to ONE restrained color-grade effect, applied
 * once per beat via an adjustment layer (see `gradeNode`) rather than
 * stacked per-beat effects — a colorist grades a whole piece consistently,
 * they don't pile filters onto individual shots. Deliberately conservative:
 * "clean_modern" gets no grade at all. Closes a real gap the audit
 * identified (40 of 44 registered effects — everything except
 * glow/film-grain/chromatic-aberration/glitch — were unreachable from
 * generation), but "more effects reachable" isn't the goal by itself; every
 * mapping below stays subtle enough to read as a consistent look across the
 * whole video, not a per-shot filter.
 */
function themeGrade(theme: string | undefined): ThemeGrade | null {
  switch ((theme ?? "").toLowerCase()) {
    case "dark_kinetic":
      return { effect: "teal-orange", props: { strength: 0.25, shadowShift: 0.4, highlightShift: 0.4, splitPoint: 0.4 } };
    case "luxury_minimal":
      return { effect: "vignette", props: { radius: 0.8, softness: 0.5, amount: 0.22 } };
    case "tech_hud":
      return { effect: "halation", props: { threshold: 0.7, radius: 10, intensity: 0.35, color: { l: 0.72, c: 0.15, h: 220 } } };
    case "cinematic_grain":
      return { effect: "film-grain", props: { amount: 0.06, seed: 11 } };
    case "documentary_gritty":
      return { effect: "bleach-bypass", props: { strength: 0.35, contrast: 1.12, shadows: -0.03 } };
    case "warm_amber":
      return { effect: "teal-orange", props: { strength: 0.3, shadowShift: 0.15, highlightShift: 0.5, splitPoint: 0.5 } };
    case "editorial_white":
      return { effect: "bleach-bypass", props: { strength: 0.15, contrast: 1.05, shadows: 0 } };
    case "tech_blue":
      return { effect: "day-for-night", props: { exposure: 1.0, coolness: 0.35, desaturate: 0.15, shadowLift: 0 } };
    case "cyber_noir":
      return { effect: "day-for-night", props: { exposure: 1.1, coolness: 0.55, desaturate: 0.3, shadowLift: 0.02 } };
    case "clean_modern":
    default:
      return null; // "clean" means restraint — no grade earns its place here
  }
}

/**
 * An invisible "shape" adjustment layer — same node shape the manual
 * editor's Menubar "Add Adjustment Layer" action creates
 * (appendNodeOp(..., "shape", { isAdjustment: true })) — wrapping every
 * sibling below it in this beat's own children[] with the theme's grade
 * effect (packages/core/evaluator/adjustments.ts's AE-style model). MUST be
 * the LAST element pushed into `children` — an adjustment node only affects
 * siblings earlier in the same array. Scoped to THIS beat's own children,
 * never to `comp.root` — a top-level (whole-composition) adjustment layer
 * would flip evaluateComposition's global adjustment-vs-transition choice
 * and silently disable every beat-to-beat transition in the video.
 */
function gradeNode(grade: ThemeGrade, start: number, duration: number): Node {
  return {
    id: createId(),
    kind: "shape",
    name: "Grade",
    isAdjustment: true,
    transform: { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 } },
    opacity: 1,
    blend: "normal",
    time: { start: toFrame(start), duration: toFrame(duration) },
    origin: "user",
    props: { shape: "rect", width: 1, height: 1, radius: 0, fill: { l: 0, c: 0, h: 0 } },
    channels: [],
    effects: [{ id: createId(), effect: grade.effect, enabled: true, props: grade.props }],
  } as unknown as Node;
}

export class SceneFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SceneFileError";
  }
}

// ── Color: hex → OKLCH (the renderer's color space) ─────────────────────────

const WHITE: ColorOKLCH = { l: 1, c: 0, h: 0 };

/** Convert `#rrggbb` (or `#rgb`) to ColorOKLCH { l, c, h } used throughout core/renderer. */
export function hexToOklch(hex: string, fallback: ColorOKLCH = WHITE): ColorOKLCH {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return fallback;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const R = lin(r), G = lin(g), B = lin(b);
  const l = 0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B;
  const m2 = 0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B;
  const s = 0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B;
  const l_ = Math.cbrt(l), m_ = Math.cbrt(m2), s_ = Math.cbrt(s);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const Bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const C = Math.sqrt(A * A + Bb * Bb);
  let H = (Math.atan2(Bb, A) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { l: L, c: C, h: H };
}

interface DisplayWord {
  text: string;
  emphasis: boolean;
}

/** Parse a beat body into display words, marking `*emphasis*` runs and normalizing smart quotes. */
function parseBody(body: string): DisplayWord[] {
  const clean = body.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  const tokens = clean.split(/\s+/).filter(Boolean);
  const out: DisplayWord[] = [];
  for (const tok of tokens) {
    const emphasis = /^\*.*\*$/.test(tok) || tok.startsWith("*") || tok.endsWith("*");
    out.push({ text: tok.replace(/\*/g, ""), emphasis });
  }
  return out;
}

/**
 * Full-bleed b-roll node (image or video) placed behind a beat's text.
 * Asset dimensions are intentionally omitted upstream so the renderer's
 * `imageBox` returns the whole comp frame; with `fit: "cover"` the media
 * fills the vertical frame (letterbox-free) — the right default for TikTok-
 * style backgrounds.
 */
/** Fractional (0..1) sub-region of the comp frame a media node should occupy
 * instead of the full frame — read by `imageBox()` (packages/nodekinds/src/
 * image.ts) via `props.boxX/boxY/boxW/boxH`. Absent → today's full-bleed
 * behavior, unchanged. Used for split_screen (scene/3.0). */
interface BoxRect { x: number; y: number; w: number; h: number; }

function mediaNode(
  opts: {
    assetId: string;
    kind: "image" | "video";
    fit: "cover" | "contain" | "fill";
    opacity: number;
    start: number;
    duration: number;
    /** Ken Burns / motion channels (scale vec2, position vec3). */
    channels?: any[];
    /** Static effects (background treatment). */
    effects?: any[];
  },
  box?: BoxRect
): Node {
  const props: Record<string, unknown> = opts.kind === "video" ? { fit: opts.fit, volume: 0 } : { fit: opts.fit };
  if (box) {
    props.boxX = box.x;
    props.boxY = box.y;
    props.boxW = box.w;
    props.boxH = box.h;
  }
  return {
    id: createId(),
    kind: opts.kind,
    name: opts.kind === "video" ? "B-roll (video)" : "B-roll (image)",
    transform: { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 } },
    opacity: opts.opacity,
    blend: "normal",
    time: { start: toFrame(opts.start), duration: toFrame(opts.duration) },
    origin: "user",
    props,
    channels: opts.channels ?? [],
    ...(opts.effects && opts.effects.length ? { effects: opts.effects } : {}),
    source: { assetId: opts.assetId },
  } as unknown as Node;
}

/** slot → fractional box (see `BoxRect`). `undefined` slot = full-bleed (no box override). */
function slotRect(slot: SceneLayer["slot"]): BoxRect | undefined {
  switch (slot) {
    case "left": return { x: 0, y: 0, w: 0.5, h: 1 };
    case "right": return { x: 0.5, y: 0, w: 0.5, h: 1 };
    case "top": return { x: 0, y: 0, w: 1, h: 0.5 };
    case "bottom": return { x: 0, y: 0.5, w: 1, h: 0.5 };
    // Picture-in-picture inset — bottom-right corner, ~38% width. A fixed
    // fraction regardless of orientation (PiP framing reads the same way on
    // portrait or landscape — it's a corner overlay, not a frame split).
    case "pip": return { x: 0.58, y: 0.60, w: 0.38, h: 0.24 };
    default: return undefined;
  }
}

/** Which axis a set of layer slots splits the frame on — used to orient a
 * "divider" shape layer (comparison) at the actual boundary between the two
 * panels, whatever slots they used. */
function splitAxis(layers: SceneLayer[]): "horizontal" | "vertical" | undefined {
  const slots = layers.map((l) => l.slot).filter(Boolean);
  if (slots.includes("top") || slots.includes("bottom")) return "horizontal";
  if (slots.includes("left") || slots.includes("right")) return "vertical";
  return undefined;
}

// ── Beat → layer group ──────────────────────────────────────────────────────

function buildBeatGroup(
  beat: SceneBeat,
  beatIndex: number,
  startFrame: number,
  durationFrames: number,
  fps: number,
  size: { width: number; height: number },
  palette: { accent: ColorOKLCH; spike: ColorOKLCH; fg: ColorOKLCH },
  brand: string,
  visual: ResolvedVisual | undefined,
  bgAssetId: string | undefined,
  lingerFrames: number,
  transitionIn: { preset: string; durationF: Frame; props: Record<string, unknown> } | undefined,
  grade: ThemeGrade | null
): Node {
  // Extend the visual tail so this beat's timespan OVERLAPS the next one — the
  // evaluator only renders a transition across an actual overlap window. Audio
  // stays sequential (tracks aren't extended) and word-sync keyframes use
  // absolute frames, so nothing desyncs.
  durationFrames = durationFrames + lingerFrames;
  const W = size.width;
  const intensity = typeof beat.intensity === "number" ? Math.max(0, Math.min(1, beat.intensity)) : 0.65;
  const k = 0.6 + 0.8 * intensity; // master magnitude knob for moves + effect bursts
  const margin = Math.round(W * 0.08);
  const colWidth = W - margin * 2;
  const children: Node[] = [];
  // Off-grid layout override — see prompts/formats/*/prompt.txt's
  // COMPOSITION section ("" | crop-low | tilt | corner | sparse). Previously
  // written into every scene.json beat and never read anywhere in this
  // compiler. "tilt" is a STATIC frame rotation set on the returned group
  // node below; crop-low/corner/sparse adjust the keyword's position/width
  // where it's built further down.
  const composition = (beat.composition ?? "").toLowerCase();
  // Resolved once and reused for both the b-roll's Ken Burns (needs "freeze"
  // to hold it) and the group-level channels/effects further down.
  const pi = resolvePatternInterrupt(beat.pattern_interrupt, startFrame, durationFrames, fps, k);

  // Synthesized full-bleed background (grid/lines/gradient) when there's no photo.
  if (!visual && bgAssetId) {
    children.push(
      mediaNode({ assetId: bgAssetId, kind: "image", fit: "cover", opacity: 1, start: startFrame, duration: durationFrames })
    );
  }

  // B-roll visual behind the text (z-order 0 = bottom of the group).
  if (visual) {
    // Direction/parity from the beat's OWN content, not beatIndex%2 — see
    // hashString's doc. Reused for both the zoom direction and the drift
    // sign, same as the coupling the original hand-rolled version had.
    const seed = beat.id || beat.keyword || beat.body || String(beatIndex);
    const even = hashString(seed) % 2 === 0;

    // Motion tier — NOT every beat gets the same full Ken Burns treatment
    // (previously unconditional on every single b-roll visual, the single
    // most repetitive element the audit identified). A "static"-cammed beat
    // at low intensity (a calm/insight/breath beat, per every format's own
    // intensity-curve guidance) holds genuinely still — zero motion
    // channels. "static" at ordinary intensity gets a faint breathing zoom
    // instead of a jarring dead-still cut next to moving beats. Everything
    // else gets the normal, intensity-scaled Ken Burns.
    const cameraName = (beat.camera ?? "").toLowerCase();
    const tier: "static" | "subtle" | "normal" =
      cameraName === "static" ? (intensity <= 0.5 ? "static" : "subtle") : "normal";

    let kenBurns: any[] = [];
    if (tier !== "static") {
      // Reuses packages/motion's own kenBurns preset (previously bypassed
      // entirely by a hand-rolled duplicate) instead of re-implementing the
      // same curve shape a second time. `mag` scales both the zoom range
      // and the drift magnitude down for the "subtle" tier.
      const mag = tier === "subtle" ? 0.5 : 1;
      const zoomScale = 1 + (0.06 + 0.1 * k) * mag; // ends at exactly 1.0 (no permanent over-crop) at the curve's flat end
      const driftX = (even ? 1 : -1) * Math.round(W * 0.02 * mag);
      const driftY = (even ? 1 : -1) * Math.round(size.height * 0.012 * mag);
      kenBurns = kenBurnsPreset.build({
        scale: zoomScale,
        direction: even ? "in" : "out",
        easing: "ease-in-out",
        driftX,
        driftY,
      })({
        nodeId: createId(),
        span: { start: toFrame(startFrame), duration: toFrame(durationFrames) },
        fps,
        size: { width: W, height: size.height },
        transform: { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 } },
      });
      // "freeze" pattern interrupt — hold the Ken Burns drift flat across
      // the interrupt's window instead of leaving it running underneath it.
      if (pi?.freeze) {
        kenBurns = kenBurns.map((c) => withFreezeHold(c, pi.freeze!.start, pi.freeze!.end));
      }
    }
    children.push(
      mediaNode({
        assetId: visual.assetId,
        kind: visual.kind,
        fit: visual.fit,
        opacity: visual.opacity,
        start: startFrame,
        duration: durationFrames,
        channels: kenBurns,
        effects: bgEffect(beat.background) ? [bgEffect(beat.background)] : undefined,
      })
    );
  }

  // Dim scrim over the b-roll — text_over_dimmed's whole premise. Without it
  // the caption/keyword wash out over bright or busy footage (see the reported
  // "Isotope Hint" render). Strength tracks `intensity` (same formula the
  // scene/3.0 scrim layer uses). A bottom-weighted second band darkens the
  // caption area more without crushing the top of the image. Only when a
  // photo/video is actually present.
  if (visual || bgAssetId) {
    const globalDim = Math.round((0.22 + 0.14 * intensity) * 100) / 100;
    const bandDim = Math.round((0.22 + 0.14 * intensity) * 100) / 100;
    children.push({
      id: createId(), kind: "shape", name: `${beat.id ?? "beat"} · dim`,
      transform: { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 } },
      opacity: globalDim, blend: "normal",
      time: { start: toFrame(startFrame), duration: toFrame(durationFrames) },
      origin: "user",
      props: { shape: "rect", width: W, height: size.height, radius: 0, fill: { l: 0, c: 0, h: 0 } },
      channels: [],
    } as unknown as Node);
    const bandY = Math.round(size.height * 0.5);
    children.push({
      id: createId(), kind: "shape", name: `${beat.id ?? "beat"} · dim-band`,
      transform: { position: { x: 0, y: bandY, z: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 } },
      opacity: bandDim, blend: "normal",
      time: { start: toFrame(startFrame), duration: toFrame(durationFrames) },
      origin: "user",
      props: { shape: "rect", width: W, height: size.height - bandY, radius: 0, fill: { l: 0, c: 0, h: 0 } },
      channels: [],
    } as unknown as Node);
  }

  // "corner" composition forces bottom-right regardless of the beat's own
  // layout — "text in bottom-right, max negative space" per the prompt spec.
  const align: "left" | "center" | "right" =
    composition === "corner"
      ? "right"
      : beat.layout === "center" || beat.layout === "full" ? "center" : beat.layout === "right" ? "right" : "left";
  const alignX = (lineWidth: number): number =>
    align === "center" ? (W - lineWidth) / 2 : align === "right" ? W - margin - lineWidth : margin;

  // HUD tag (top)
  if (beat.hud_tag) {
    const fs = rolePx("hud", W, size.height);
    const w = measureText(beat.hud_tag, fs, 700);
    const hx = alignX(w);
    const hy = Math.round(size.height * 0.12);
    const entF = Math.min(8, Math.max(3, Math.round(durationFrames * 0.1)));
    const rise = Math.round(size.height * 0.02);
    children.push(
      textNode({
        name: `${beat.id ?? "beat"} · hud`,
        text: beat.hud_tag,
        x: hx,
        y: hy,
        fontSize: fs,
        weight: 700,
        align,
        fill: palette.accent,
        start: startFrame,
        duration: durationFrames,
        tracking: 2,
        posKeys: [
          { frame: startFrame, value: { x: hx, y: hy + rise, z: 0 } },
          { frame: startFrame + entF, value: { x: hx, y: hy, z: 0 } },
        ],
      })
    );
  }

  // Keyword (large display)
  if (beat.keyword) {
    let fs = rolePx("keyword", W, size.height);
    const keywordFill = beat.accent_override === "spike" ? palette.spike : palette.fg;
    // "sparse" composition: "keyword takes 35% width, rest empty" — shrink
    // to a much narrower target than the full column even if the natural
    // text would fit wider.
    const keywordMaxW = composition === "sparse" ? colWidth * 0.35 : colWidth;
    // Shrink to fit the column width if the keyword would overflow.
    let w = measureText(beat.keyword, fs, 800);
    if (w > keywordMaxW) {
      fs = Math.max(floorPxFor("display", W, size.height), Math.floor((fs * keywordMaxW) / w));
      w = measureText(beat.keyword, fs, 800);
    }
    const kx = alignX(Math.min(w, keywordMaxW));
    // "crop-low"/"corner" compositions push the keyword down toward the
    // bottom of the frame ("text sits at bottom 30% of frame" / "max
    // negative space") — kept above the 0.58H caption band start so it
    // doesn't collide with a beat's word-synced body captions.
    const ky = composition === "crop-low" || composition === "corner"
      ? Math.round(size.height * 0.46)
      : Math.round(size.height * 0.2);
    const entF = Math.min(10, Math.max(4, Math.round(durationFrames * 0.12)));
    const rise = Math.round(size.height * 0.03);
    children.push(
      textNode({
        name: `${beat.id ?? "beat"} · keyword`,
        text: beat.keyword,
        x: kx,
        y: ky,
        fontSize: fs,
        weight: 800,
        align,
        fill: keywordFill,
        start: startFrame,
        duration: durationFrames,
        posKeys: [
          { frame: startFrame, value: { x: kx, y: ky + rise, z: 0 } },
          { frame: startFrame + entF, value: { x: kx, y: ky, z: 0 } },
        ],
        scaleKeys: [
          { frame: startFrame, value: { x: 0.94, y: 0.94 } },
          { frame: startFrame + entF, value: { x: 1, y: 1 } },
        ],
      })
    );
  }

  // Body — one node per word, wrapped + aligned + spoken-word highlight.
  if (beat.body) {
    const words = parseBody(beat.body);

    // Word-synced caption band — bottom 0.58–0.90 of the frame — sized by the
    // shared aspect-aware fitter (rolePx/fitTextToBox). Replaces the old
    // width-only W*0.05 start + ratio floor that clipped long bodies at
    // landscape aspect and in calm_narrative (long word-counts). Keying off
    // min(W,H) keeps caption size consistent across portrait/landscape.
    const bandTop = Math.round(size.height * 0.58);
    const bandBottom = Math.round(size.height * 0.90);
    const bodyBox = { x: margin, y: bandTop, w: colWidth, h: bandBottom - bandTop };
    const bodyPlain = words.map((dw) => dw.text).join(" ");
    const bodyFit = fitTextToBox(
      bodyPlain, bodyBox.w, bodyBox.h, 600,
      rolePx("caption", W, size.height), floorPxFor("caption", W, size.height), LINE_H_BODY,
    );
    const fs = bodyFit.fs;
    const lineH = bodyFit.lineH;
    const bodyTop = bodyBox.y;
    if (!bodyFit.fits) {
      console.warn(`[scene-import] caption body overflow on ${beat.id ?? `beat ${beatIndex + 1}`} — fit at floor ${fs}px`);
    }
    const space = spaceWidth(fs, 600);

    // Match display words to word_times (advance a pointer, skipping spillover).
    const wt = beat.word_times ?? [];
    let wtPtr = 0;
    const emphasisSet = new Set((beat.emphasis_times ?? []).map((e) => normWord(e.text)));

    // Wrap into lines of {word, width, emphasis, timing}.
    interface WordBox { text: string; width: number; emphasis: boolean; startAbs?: number; endAbs?: number; }
    const lines: WordBox[][] = [];
    let line: WordBox[] = [];
    let lineWidth = 0;
    for (const dw of words) {
      const wWidth = measureText(dw.text, fs, dw.emphasis ? 700 : 600);
      if (line.length > 0 && lineWidth + space + wWidth > colWidth) {
        lines.push(line);
        line = [];
        lineWidth = 0;
      }
      // find timing
      const norm = normWord(dw.text);
      let startAbs: number | undefined;
      let endAbs: number | undefined;
      for (let p = wtPtr; p < wt.length; p++) {
        if (normWord(wt[p].text) === norm) {
          startAbs = startFrame + Math.round(wt[p].start_s * fps);
          endAbs = startFrame + Math.round(wt[p].end_s * fps);
          wtPtr = p + 1;
          break;
        }
      }
      const emphasis = dw.emphasis || emphasisSet.has(norm);
      line.push({ text: dw.text, width: wWidth, emphasis, startAbs, endAbs });
      lineWidth += (line.length > 1 ? space : 0) + wWidth;
    }
    if (line.length > 0) lines.push(line);

    lines.forEach((ln, li) => {
      const totalW = ln.reduce((sum, w, i) => sum + w.width + (i > 0 ? space : 0), 0);
      let x = alignX(totalW);
      const y = bodyTop + li * lineH;
      for (const w of ln) {
        const baseFill = w.emphasis ? palette.spike : palette.fg;
        // Spoken-word colour highlight: fg → spike flash → fg, timed to the word.
        const fillChannel =
          !w.emphasis && w.startAbs !== undefined && w.endAbs !== undefined
            ? {
                keys: [
                  { frame: w.startAbs, value: palette.fg },
                  { frame: w.startAbs + 2, value: palette.spike },
                  { frame: Math.max(w.startAbs + 3, w.endAbs), value: palette.fg },
                ],
              }
            : undefined;
        // Word-sync reveal: dim until spoken, then full (past words stay readable).
        const opacityKeys =
          w.startAbs !== undefined
            ? [
                { frame: startFrame, value: 0.45 },
                { frame: Math.max(startFrame, w.startAbs - 1), value: 0.45 },
                { frame: w.startAbs + 2, value: 1 },
              ]
            : undefined;
        // Emphasis words get a scale pop as they land.
        const scaleKeys =
          w.emphasis && w.startAbs !== undefined
            ? [
                { frame: w.startAbs, value: { x: 1, y: 1 } },
                { frame: w.startAbs + 2, value: { x: 1.08, y: 1.08 } },
                { frame: w.startAbs + 9, value: { x: 1, y: 1 } },
              ]
            : undefined;
        children.push(
          textNode({
            name: `${beat.id ?? "beat"} · ${w.text}`,
            text: w.text,
            x,
            y,
            fontSize: fs,
            weight: w.emphasis ? 700 : 600,
            align: "left",
            fill: baseFill,
            start: startFrame,
            duration: durationFrames,
            fillChannel,
            opacityKeys,
            scaleKeys,
          })
        );
        x += w.width + space;
      }
    });
  }

  // Brand (bottom)
  if (brand) {
    const fs = rolePx("brand", W, size.height);
    children.push(
      textNode({
        name: `${beat.id ?? "beat"} · brand`,
        text: brand,
        x: margin,
        y: Math.round(size.height * 0.94),
        fontSize: fs,
        weight: 600,
        align: "left",
        fill: palette.accent,
        start: startFrame,
        duration: durationFrames,
        tracking: 3,
      })
    );
  }

  // Group fade-IN only, and ONLY when no real transition handles the entrance
  // (a transitionIn already brings the beat on — a fade-in on top double-dips).
  const fadeF = Math.min(6, Math.max(2, Math.round(durationFrames * 0.08)));
  const groupChannels: any[] = [];
  // Fade-in on every beat EXCEPT the first: beat 0 must be fully opaque at
  // frame 0, otherwise the paused reset-frame after an import/generate is
  // transparent and the renderer leaves the PREVIOUS project's pixels on
  // screen (stale canvas). A transitionIn already handles the entrance, so
  // skip the plain fade there too.
  if (!transitionIn && beatIndex > 0) {
    groupChannels.push({
      id: createId(),
      path: "opacity",
      type: "scalar" as const,
      keys: [
        { frame: toFrame(startFrame), value: 0, interp: "bezier" as const, ...EASE_OUT },
        { frame: toFrame(startFrame + fadeF), value: 1, interp: "linear" as const },
      ],
    });
  }
  // Legacy documents without layers[] have no role metadata to target. Keep
  // their historical group camera/pattern behavior as an isolated compatibility
  // fallback; all modern scene/3.0 layer documents use independent media motion.
  groupChannels.push(...cameraChannels(beat.camera, beat.pattern_interrupt, startFrame, durationFrames, W, size.height, k));

  // Pattern-interrupt: GLSL effect bursts (chroma/invert/flash/iris) go on
  // groupEffects; "tilt"'s rotation burst is safe to append directly; slam
  // was already folded into the camera channel above; "freeze" holds every
  // transform.* channel already on the group flat across its window (the
  // b-roll's own Ken Burns, if any, was already held earlier — see above).
  const groupEffects: any[] = pi ? [...pi.effects] : [];
  if (pi?.extraChannels.length) groupChannels.push(...pi.extraChannels);
  if (pi?.freeze) {
    for (let i = 0; i < groupChannels.length; i++) {
      if (typeof groupChannels[i].path === "string" && groupChannels[i].path.startsWith("transform.")) {
        groupChannels[i] = withFreezeHold(groupChannels[i], pi.freeze.start, pi.freeze.end);
      }
    }
  }

  // Theme grade — one restrained color-grade effect for the whole video
  // (scene.theme), applied per-beat via an adjustment layer wrapping
  // everything else in this beat. MUST be pushed last (adjustment nodes
  // only affect earlier siblings in the same children[] array).
  if (grade) children.push(gradeNode(grade, startFrame, durationFrames));

  return {
    id: createId(),
    kind: "group",
    name: `Beat ${beatIndex + 1}${beat.keyword ? ` · ${beat.keyword}` : ""}`,
    // "tilt" composition — a STATIC -2deg dutch-angle frame rotation (not a
    // channel/burst — that's pattern_interrupt's own, different, "tilt"
    // value, a brief jitter handled above). transform.rotation is degrees,
    // not radians (compose-transform.ts converts internally) — plain -2 here.
    transform: { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1 }, rotation: composition === "tilt" ? -2 : 0, anchor: { x: 0, y: 0 } },
    opacity: 1,
    blend: "normal",
    time: { start: toFrame(startFrame), duration: toFrame(durationFrames) },
    origin: "user",
    props: {},
    channels: groupChannels,
    children,
    ...(groupEffects.length ? { effects: groupEffects } : {}),
    ...(transitionIn ? { transitionIn } : {}),
  } as Node;
}

// ── scene/3.0: layer-based beat compiler ─────────────────────────────────────
// Only reached for archetype !== "text_over_dimmed" (see compileSceneToProject's
// dispatch) — `buildBeatGroup` above is untouched and keeps handling every
// beat generated before `layers[]` existed, byte-for-byte.

/** A scrim: a full-frame (or slotted) rect that fades in, holds, and fades
 * out at the layer's own in/out — the "dim panel disappears once the text's
 * been read" composition a static background/dim field couldn't express. */
function scrimNode(layer: SceneLayer, start: number, dur: number, W: number, H: number): Node {
  const target = layer.opacity ?? 0.4;
  const fadeF = Math.min(6, Math.max(2, Math.round(dur * 0.15)));
  const box = slotRect(layer.slot);
  const keys = eased([
    { frame: start, value: 0 },
    { frame: start + fadeF, value: target },
    { frame: Math.max(start + fadeF + 1, start + dur - fadeF - 1), value: target },
    { frame: start + Math.max(1, dur - 1), value: 0 },
  ]).map((k) => ({ frame: toFrame(k.frame), value: k.value, interp: k.interp }));
  return {
    id: createId(),
    kind: "shape",
    name: "Scrim",
    transform: {
      position: { x: box ? box.x * W : 0, y: box ? box.y * H : 0, z: 0 },
      scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 },
    },
    opacity: 0,
    blend: "normal",
    time: { start: toFrame(start), duration: toFrame(dur) },
    origin: "user",
    props: { shape: "rect", width: box ? box.w * W : W, height: box ? box.h * H : H, radius: 0, fill: { l: 0, c: 0, h: 0 } },
    channels: [{ id: createId(), path: "opacity", type: "scalar" as const, keys }],
  } as unknown as Node;
}

/** A thin accent bar at the exact boundary between two split/comparison
 * panels — the visual cue that reads as "these are being weighed against
 * each other," not just "two clips, stacked." Orientation comes from
 * whichever axis the OTHER layers in the beat actually split on
 * (`splitAxis`), so it's correct regardless of portrait/landscape slot
 * choice upstream. */
function dividerNode(axis: "horizontal" | "vertical", start: number, dur: number, W: number, H: number, accent: ColorOKLCH): Node {
  const thickness = Math.max(2, Math.round(Math.min(W, H) * 0.006));
  const horizontal = axis === "horizontal";
  const width = horizontal ? W : thickness;
  const height = horizontal ? thickness : H;
  const x = horizontal ? 0 : W / 2 - thickness / 2;
  const y = horizontal ? H / 2 - thickness / 2 : 0;
  const fadeF = Math.min(8, Math.max(3, Math.round(dur * 0.1)));
  return {
    id: createId(),
    kind: "shape",
    name: "Divider",
    transform: { position: { x, y, z: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 } },
    opacity: 0,
    blend: "normal",
    time: { start: toFrame(start), duration: toFrame(dur) },
    origin: "user",
    props: { shape: "rect", width, height, radius: 0, fill: accent },
    channels: [{
      id: createId(), path: "opacity", type: "scalar" as const,
      keys: eased([
        { frame: start, value: 0 },
        { frame: start + fadeF, value: 1 },
      ]).map((k) => ({ frame: toFrame(k.frame), value: k.value, interp: k.interp })),
    }],
  } as unknown as Node;
}

function buildBeatGroupFromLayers(
  beat: SceneBeat,
  archetype: string,
  beatIndex: number,
  startFrame: number,
  durationFrames: number,
  fps: number,
  size: { width: number; height: number },
  palette: { accent: ColorOKLCH; spike: ColorOKLCH; fg: ColorOKLCH },
  brand: string,
  ensureBgAsset: (type: string) => string,
  lingerFrames: number,
  transitionIn: { preset: string; durationF: Frame; props: Record<string, unknown> } | undefined,
  grade: ThemeGrade | null
): Node {
  durationFrames = durationFrames + lingerFrames;
  const W = size.width, H = size.height;
  const margin = Math.round(W * 0.08);
  const intensity = typeof beat.intensity === "number" ? Math.max(0, Math.min(1, beat.intensity)) : 0.65;
  const k = 0.6 + 0.8 * intensity;
  const children: Node[] = [];
  const layers = beat.layers ?? [];
  const axis = splitAxis(layers);   // undefined unless this beat actually has left/right/top/bottom panels

  for (const [layerIndex, layer] of layers.entries()) {
    const layerStart = startFrame + Math.round(((layer.in ?? 0) / 1000) * fps);
    const layerEnd = layer.out != null ? startFrame + Math.round((layer.out / 1000) * fps) : startFrame + durationFrames;
    const layerDur = Math.max(1, layerEnd - layerStart);

    if (layer.role === "shape" && layer.shape === "divider") {
      if (axis) children.push(dividerNode(axis, layerStart, layerDur, W, H, palette.accent));
    } else if (layer.role === "background" || layer.role === "foreground") {
      if (layer.asset_id && (layer.kind === "image" || layer.kind === "video")) {
        children.push(
          mediaNode(
            {
              assetId: layer.asset_id, kind: layer.kind, fit: layer.fit ?? "cover", opacity: layer.opacity ?? 1,
              start: layerStart, duration: layerDur,
              channels: layerMotionChannels(layer, beat, layerIndex, layerStart, layerDur, fps, W, H, k, !!transitionIn),
            },
            slotRect(layer.slot)
          )
        );
      } else if (!layer.source?.query) {
        // No source to resolve at all (e.g. quote_card's typographic
        // background) — a generated gradient wash, same asset every such
        // beat reuses (see compileSceneToProject's `ensureBgAsset`).
        children.push(mediaNode({
          assetId: ensureBgAsset("gradient"), kind: "image", fit: "cover", opacity: 1,
          start: layerStart, duration: layerDur,
          channels: layerMotionChannels(layer, beat, layerIndex, layerStart, layerDur, fps, W, H, k, !!transitionIn),
        }));
      }
      // else: had a query but scene_export.py couldn't resolve/embed it — no
      // node rather than a broken asset reference.
    } else if (layer.role === "scrim") {
      children.push(scrimNode(layer, layerStart, layerDur, W, H));
    } else if (layer.role === "text") {
      // Text layers are rendered together AFTER this loop (see below) so
      // stat_callout / poster_card can stack their two blocks by MEASURED
      // height instead of two colliding fixed anchor_y values.
      continue;
    } else if (layer.role === "lower_third" && layer.text) {
      children.push(...lowerThirdNodes(layer.text, layerStart, layerDur, W, H, palette.fg, palette.accent));
    }
  }

  // ── Text region: the selected representation owns typesetting + reveal +
  // fit (see ./text). Composition + motion stay in this file. The variety
  // guard can be enabled by threading a scene-level `used` id list through
  // buildTextRegion — omitted here so behavior matches the legacy routing. ──
  // ── Legacy chrome for text_over_dimmed on the layer path (P4) ──────────
  // buildBeatGroupFromLayers renders only layers[]; text_over_dimmed also
  // carries flat hud_tag/keyword that its layers[] omit. When
  // COMPILE_TEXT_OVER_DIMMED_VIA_LAYERS routes it here, re-emit those two
  // (lifted verbatim from buildBeatGroup) so the beat keeps its tag + headline.
  // Guarded to this archetype so no other archetype — which consumes
  // `keyword` AS its hero text layer — draws it twice.
  // The text region is built first: when its representation typesets the
  // keyword itself (a "title" intent → hero-title / accent-headline /
  // editorial-lede), the chrome headline is skipped so the keyword isn't
  // drawn twice.
  const { nodes: textRegionNodes, representationId } = buildTextRegion({
    beat, archetype, size,
    startFrame, durationFrames, fps, palette,
  });
  const regionDrawsKeyword = !!representationId && (textRegistry.get(representationId)?.fields ?? []).includes("keyword");
  if (archetype === "text_over_dimmed") {
    const colWidth = W - margin * 2;
    const align: "left" | "center" | "right" =
      beat.layout === "center" || beat.layout === "full" ? "center" : beat.layout === "right" ? "right" : "left";
    const alignX = (lineWidth: number): number =>
      align === "center" ? (W - lineWidth) / 2 : align === "right" ? W - margin - lineWidth : margin;
    if (beat.hud_tag) {
      const fs = rolePx("hud", W, H);
      const w = measureText(beat.hud_tag, fs, 700);
      const hx = alignX(w);
      const hy = Math.round(H * 0.12);
      const entF = Math.min(8, Math.max(3, Math.round(durationFrames * 0.1)));
      const rise = Math.round(H * 0.02);
      children.push(textNode({
        name: `${beat.id ?? "beat"} · hud`, text: beat.hud_tag,
        x: hx, y: hy, fontSize: fs, weight: 700, align, fill: palette.accent,
        start: startFrame, duration: durationFrames, tracking: 2,
        posKeys: [
          { frame: startFrame, value: { x: hx, y: hy + rise, z: 0 } },
          { frame: startFrame + entF, value: { x: hx, y: hy, z: 0 } },
        ],
      }));
    }
    if (beat.keyword && !regionDrawsKeyword) {
      let fs = rolePx("keyword", W, H);
      const keywordFill = beat.accent_override === "spike" ? palette.spike : palette.fg;
      let w = measureText(beat.keyword, fs, 800);
      if (w > colWidth) {
        fs = Math.max(floorPxFor("display", W, H), Math.floor((fs * colWidth) / w));
        w = measureText(beat.keyword, fs, 800);
      }
      const kx = alignX(Math.min(w, colWidth));
      const ky = Math.round(H * 0.2);
      const entF = Math.min(10, Math.max(4, Math.round(durationFrames * 0.12)));
      const rise = Math.round(H * 0.03);
      children.push(textNode({
        name: `${beat.id ?? "beat"} · keyword`, text: beat.keyword,
        x: kx, y: ky, fontSize: fs, weight: 800, align, fill: keywordFill,
        start: startFrame, duration: durationFrames,
        posKeys: [
          { frame: startFrame, value: { x: kx, y: ky + rise, z: 0 } },
          { frame: startFrame + entF, value: { x: kx, y: ky, z: 0 } },
        ],
        scaleKeys: [
          { frame: startFrame, value: { x: 0.94, y: 0.94 } },
          { frame: startFrame + entF, value: { x: 1, y: 1 } },
        ],
      }));
    }
  }

  children.push(...textRegionNodes);

  if (brand) {
    const fs = rolePx("brand", W, H);
    children.push(
      textNode({
        name: `${beat.id ?? "beat"} · brand`, text: brand,
        x: margin, y: Math.round(H * 0.94),
        fontSize: fs, weight: 600, align: "left", fill: palette.accent,
        start: startFrame, duration: durationFrames, tracking: 3,
      })
    );
  }

  const fadeF = Math.min(6, Math.max(2, Math.round(durationFrames * 0.08)));
  const groupChannels: any[] = [];
  if (!transitionIn && beatIndex > 0) {
    groupChannels.push({
      id: createId(), path: "opacity", type: "scalar" as const,
      keys: [
        { frame: toFrame(startFrame), value: 0, interp: "bezier" as const, ...EASE_OUT },
        { frame: toFrame(startFrame + fadeF), value: 1, interp: "linear" as const },
      ],
    });
  }
  // Camera motion is owned by media/primary/support children above. The group
  // only carries entry opacity, pattern-interrupt transforms, and transition
  // handoff, preventing text/background lockstep and transform doubling.
  if ((beat.pattern_interrupt ?? "").toLowerCase() === "slam") {
    groupChannels.push(...cameraChannels("static", beat.pattern_interrupt, startFrame, durationFrames, W, H, k));
  }

  // Same pattern-interrupt resolution as buildBeatGroup — see its own
  // comment. The layer compiler has no per-visual Ken Burns of its own to
  // freeze (see the "no per-shot motion on layer-based archetypes" note in
  // §19/§23 of the audit), so "freeze" only holds the group's own camera
  // channels here.
  const pi = resolvePatternInterrupt(beat.pattern_interrupt, startFrame, durationFrames, fps, k);
  const groupEffects: any[] = pi ? [...pi.effects] : [];
  if (pi?.extraChannels.length) groupChannels.push(...pi.extraChannels);
  if (pi?.freeze) {
    for (let i = 0; i < groupChannels.length; i++) {
      if (typeof groupChannels[i].path === "string" && groupChannels[i].path.startsWith("transform.")) {
        groupChannels[i] = withFreezeHold(groupChannels[i], pi.freeze.start, pi.freeze.end);
      }
    }
  }

  // Theme grade — same adjustment-layer mechanism as buildBeatGroup; see
  // its own comment. Must be pushed last.
  if (grade) children.push(gradeNode(grade, startFrame, durationFrames));

  return {
    id: createId(),
    kind: "group",
    name: `Beat ${beatIndex + 1} · ${archetype}`,
    transform: { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 } },
    opacity: 1,
    blend: "normal",
    time: { start: toFrame(startFrame), duration: toFrame(durationFrames) },
    origin: "user",
    props: {},
    channels: groupChannels,
    children,
    ...(groupEffects.length ? { effects: groupEffects } : {}),
    ...(transitionIn ? { transitionIn } : {}),
  } as Node;
}

// ── Presenter shot (character-led beat) ─────────────────────────────────────

/** The beat's footage for a presenter shot's screen panel: its resolved
 * legacy visual, else the first resolved background/foreground layer. */
function footageFor(beat: SceneBeat, visual: ResolvedVisual | undefined): { assetId: string; kind: "image" | "video" } | undefined {
  if (visual) return { assetId: visual.assetId, kind: visual.kind };
  const l = (beat.layers ?? []).find((x) => (x.role === "background" || x.role === "foreground") && x.asset_id && (x.kind === "image" || x.kind === "video"));
  return l ? { assetId: l.asset_id!, kind: l.kind! } : undefined;
}

function buildPresenterBeatGroup(
  beat: SceneBeat,
  beatIndex: number,
  startFrame: number,
  durationFrames: number,
  fps: number,
  size: { width: number; height: number },
  palette: { accent: ColorOKLCH; spike: ColorOKLCH; fg: ColorOKLCH },
  brand: string,
  variant: string,
  footage: { assetId: string; kind: "image" | "video" } | undefined,
  voAssetId: string | undefined,
  enter: boolean,
  ensureBgAsset: (type: string) => string,
  lingerFrames: number,
  transitionIn: { preset: string; durationF: Frame; props: Record<string, unknown> } | undefined,
  grade: ThemeGrade | null
): Node {
  durationFrames = durationFrames + lingerFrames;
  const W = size.width, H = size.height;
  const intensity = typeof beat.intensity === "number" ? Math.max(0, Math.min(1, beat.intensity)) : 0.65;
  const k = 0.6 + 0.8 * intensity;
  const children = presenterShotChildren({
    beat, beatIndex, presenter: beat.presenter!, variant, start: startFrame, duration: durationFrames, fps, size, palette, brand,
    footage, backdropAssetId: ensureBgAsset("studio"), voAssetId, enter,
    media: (o, box) => mediaNode(o, box),
  });
  const fadeF = Math.min(6, Math.max(2, Math.round(durationFrames * 0.08)));
  const groupChannels: any[] = [];
  if (!transitionIn && beatIndex > 0) {
    groupChannels.push({
      id: createId(), path: "opacity", type: "scalar" as const,
      keys: [
        { frame: toFrame(startFrame), value: 0, interp: "bezier" as const, ...EASE_OUT },
        { frame: toFrame(startFrame + fadeF), value: 1, interp: "linear" as const },
      ],
    });
  }
  if ((beat.pattern_interrupt ?? "").toLowerCase() === "slam") {
    groupChannels.push(...cameraChannels("static", beat.pattern_interrupt, startFrame, durationFrames, W, H, k));
  }
  const pi = resolvePatternInterrupt(beat.pattern_interrupt, startFrame, durationFrames, fps, k);
  const groupEffects: any[] = pi ? [...pi.effects] : [];
  if (pi?.extraChannels.length) groupChannels.push(...pi.extraChannels);
  if (grade) children.push(gradeNode(grade, startFrame, durationFrames));
  return {
    id: createId(),
    kind: "group",
    name: `Beat ${beatIndex + 1} · presenter`,
    transform: { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 } },
    opacity: 1,
    blend: "normal",
    time: { start: toFrame(startFrame), duration: toFrame(durationFrames) },
    origin: "user",
    props: {},
    channels: groupChannels,
    children,
    ...(groupEffects.length ? { effects: groupEffects } : {}),
    ...(transitionIn ? { transitionIn } : {}),
  } as Node;
}

// ── Lecture hall (Exposé) ────────────────────────────────────────────────────

function buildLectureHallBeatGroup(
  beat: SceneBeat,
  beatIndex: number,
  startFrame: number,
  durationFrames: number,
  fps: number,
  size: { width: number; height: number },
  palette: { accent: ColorOKLCH; spike: ColorOKLCH; fg: ColorOKLCH },
  brand: string,
  presenter: { variant: string; plan: NonNullable<SceneBeat["presenter"]>; voAssetId?: string } | undefined,
  ensureBgAsset: (type: string) => string,
  lingerFrames: number,
  transitionIn: { preset: string; durationF: Frame; props: Record<string, unknown> } | undefined,
  grade: ThemeGrade | null
): Node {
  durationFrames = durationFrames + lingerFrames;
  const np = presenter ? "" : "_np";
  const children = lectureHallChildren({
    beat, beatIndex, start: startFrame, duration: durationFrames, fps, size, palette, brand,
    backdropAssetId: ensureBgAsset(`hall${np}`), frontAssetId: ensureBgAsset(`hall_front${np}`),
    media: (o, box) => mediaNode(o, box),
    presenter,
  });
  if (grade) children.push(gradeNode(grade, startFrame, durationFrames));
  return {
    id: createId(),
    kind: "group",
    name: `Beat ${beatIndex + 1} · lecture hall`,
    transform: { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 } },
    opacity: 1,
    blend: "normal",
    time: { start: toFrame(startFrame), duration: toFrame(durationFrames) },
    origin: "user",
    props: {},
    channels: [],
    children,
    ...(transitionIn ? { transitionIn } : {}),
  } as Node;
}

// ── Compile ─────────────────────────────────────────────────────────────────

/** Compiles a validated `SceneDoc` into an editable `Project`. */
export function compileSceneToProject(scene: SceneDoc): Project {
  const fps = scene.fps && scene.fps > 0 ? scene.fps : 30;
  const size = { width: scene.width ?? 1080, height: scene.height ?? 1920 };
  const pal = scene.palette ?? {};
  const palette = {
    accent: hexToOklch(pal.accent ?? "#d8d0c0"),
    spike: hexToOklch(pal.spike ?? "#e8a020"),
    fg: hexToOklch(pal.fg ?? "#f4f2ef"),
  };
  const background = hexToOklch(pal.bg ?? "#080808");
  const brand = scene.brand ?? "";
  const beats = scene.beats ?? [];
  const grade = themeGrade(scene.theme);

  // Resolved media library (dedup by id) + a kind lookup for beat visuals/audio.
  const sceneAssets = scene.assets ?? [];
  const assetKind = new Map<string, SceneAsset["kind"]>();
  const projectAssets: AssetRef[] = [];
  const seenAsset = new Set<string>();
  for (const a of sceneAssets) {
    if (!a.id || !a.url || seenAsset.has(a.id)) continue;
    seenAsset.add(a.id);
    assetKind.set(a.id, a.kind);
    projectAssets.push({
      id: a.id,
      hash: a.hash ?? a.id,
      kind: a.kind,
      master: a.url,
      proxy: a.url,
      poster: a.poster,
      // width/height intentionally omitted so image/video boxes fill the frame
      // (full-bleed b-roll); include them upstream only if you want true aspect.
      ...(a.width && a.height ? { width: a.width, height: a.height } : {}),
      provenance: "stock",
    } as unknown as AssetRef);
  }

  const root: Node[] = [];
  const audioTracks: AudioTrack[] = [];

  // Synthesized backgrounds (grid/lines/gradient) — one asset per type, reused
  // across beats. Only used on beats without a resolved photo b-roll.
  const palHex = (scene.palette ?? {}) as { accent?: string; bg?: string };
  const accentHex = palHex.accent ?? "#4ab0f5";
  const bgHex = palHex.bg ?? "#09090b";
  const bgAssetIds = new Map<string, string>();
  const ensureBgAsset = (type: string): string => {
    const key = type.toLowerCase();
    const existing = bgAssetIds.get(key);
    if (existing) return existing;
    const id = `bg_${key}`;
    projectAssets.push({
      id,
      hash: id,
      kind: "image",
      master: bgSvgDataUrl(key, size.width, size.height, accentHex, bgHex),
      provenance: "generated",
    } as unknown as AssetRef);
    bgAssetIds.set(key, id);
    return id;
  };

  // Pre-pass: per-beat frame durations, the transition INTO each beat, and the
  // overlap window each boundary needs (transition length, clamped to half of
  // the shorter neighbouring beat so it never swallows a whole beat).
  const durs = beats.map((b) => Math.max(1, Math.round(((b.duration_ms ?? 4000) / 1000) * fps)));
  const transDefs = beats.map((b, i) => (i === 0 ? null : mapTransition(b.transition, background, beats[i - 1].entry_vector)));
  const overlaps = beats.map((b, i) => {
    if (i === 0 || !transDefs[i]) return 0;
    return Math.max(2, Math.min(Math.round(fps * 0.4), Math.floor(durs[i] * 0.5), Math.floor(durs[i - 1] * 0.5)));
  });

  let cursor = 0;
  for (let i = 0; i < beats.length; i++) {
    const beat = beats[i];
    const durFrames = durs[i];

    // Resolve this beat's visual against the asset library.
    let visual: ResolvedVisual | undefined;
    const vid = beat.visual?.asset_id;
    const vkind = vid ? assetKind.get(vid) : undefined;
    if (vid && (vkind === "image" || vkind === "video")) {
      visual = {
        assetId: vid,
        kind: vkind,
        fit: beat.visual?.fit ?? "cover",
        opacity: beat.visual?.opacity ?? 1,
      };
    }

    const bgAssetId = !visual && wantsBgImage(beat.background) ? ensureBgAsset(beat.background as string) : undefined;

    // Linger into the next beat by that boundary's overlap; transition in from
    // the previous beat using this beat's own transition.
    const linger = i < beats.length - 1 ? overlaps[i + 1] : 0;
    const def = transDefs[i];
    const transitionIn =
      def && overlaps[i] > 0
        ? { preset: def.preset, durationF: toFrame(overlaps[i]) as Frame, props: def.props }
        : undefined;

    // scene/3.0 dispatch: only an archetype OTHER than "text_over_dimmed"
    // with a populated `layers[]` takes the new layer compiler. Every beat
    // generated before archetypes existed (and every "text_over_dimmed"
    // beat, which is still the default) keeps compiling via the exact same
    // `buildBeatGroup` call as before this feature existed — parity is
    // structural, not incidental.
    const archetype = beat.archetype ?? "text_over_dimmed";
    // P4: text_over_dimmed stays on buildBeatGroup unless the compat flag opts
    // it into the unified layer path. Every other archetype with layers[]
    // always uses the layer compiler (unchanged).
    const viaLayers =
      !!(beat.layers && beat.layers.length > 0) &&
      (archetype !== "text_over_dimmed" || COMPILE_TEXT_OVER_DIMMED_VIA_LAYERS);
    // Character presenter (opt-in via scene.cast; see ./presenter.ts).
    const castVariant = scene.cast?.presenter ? (scene.cast.presenter.variant ?? "presenter") : undefined;
    const pres = castVariant ? beat.presenter : undefined;
    const voId = beat.audio?.asset_id && assetKind.get(beat.audio.asset_id) === "audio" ? beat.audio.asset_id : undefined;
    const node = archetype === "lecture_hall"
      ? buildLectureHallBeatGroup(beat, i, cursor, durFrames, fps, size, palette, brand,
          pres && pres.shot !== "off" ? { variant: castVariant!, plan: pres, voAssetId: voId } : undefined,
          ensureBgAsset, linger, transitionIn, grade)
      : pres?.shot === "presenter"
      ? buildPresenterBeatGroup(beat, i, cursor, durFrames, fps, size, palette, brand, castVariant!, footageFor(beat, visual), voId,
          beats[i - 1]?.presenter?.shot !== "presenter", ensureBgAsset, linger, transitionIn, grade)
      : viaLayers
        ? buildBeatGroupFromLayers(beat, archetype, i, cursor, durFrames, fps, size, palette, brand, ensureBgAsset, linger, transitionIn, grade)
        : buildBeatGroup(beat, i, cursor, durFrames, fps, size, palette, brand, visual, bgAssetId, linger, transitionIn, grade);
    if (pres?.shot === "corner" && node.children) {
      // Inset presenter above the footage, below any adjustment (grade) layer.
      const ch = presenterCharacterNode({
        beat, beatIndex: i, presenter: { ...pres, intensity: pres.intensity ?? 0.75 }, variant: castVariant!,
        start: cursor, duration: durFrames + linger, fps, place: presenterPlacement("corner", size, true),
        voAssetId: voId, enter: beats[i - 1]?.presenter?.shot !== "presenter",
      });
      const gi = node.children.findIndex((c) => (c as { isAdjustment?: boolean }).isAdjustment);
      node.children.splice(gi < 0 ? node.children.length : gi, 0, ch);
    }
    root.push(node);

    // One voiceover AudioTrack per beat, placed at the beat's start (sequential;
    // NOT extended by linger, so voiceovers never overlap).
    const aid = beat.audio?.asset_id;
    if (aid && assetKind.get(aid) === "audio") {
      audioTracks.push({
        id: createId(),
        assetId: aid,
        name: `VO ${i + 1}`,
        startFrame: cursor,
        endFrame: cursor + durFrames,
        trimIn: 0,
        trimOut: undefined,
        volume: 1,
        fadeIn: 0,
        fadeOut: 0,
        loop: false,
        muted: false,
        solo: false,
        lane: 0,
      });
    }

    cursor += durFrames;
  }
  const totalFrames = Math.max(1, cursor);

  // Background music (see assets/bgm/README.md — entirely opt-in
  // server-side; `scene.bgm` is absent unless a file matched). Looped across
  // the whole composition — `loop: true` because a several-minute-long
  // generated video will usually outlast a shorter music bed.
  if (scene.bgm?.asset_id && assetKind.get(scene.bgm.asset_id) === "audio") {
    audioTracks.push({
      id: createId(),
      assetId: scene.bgm.asset_id,
      name: "Background music",
      startFrame: 0,
      endFrame: totalFrames,
      trimIn: 0,
      trimOut: undefined,
      volume: scene.bgm.volume ?? 0.1,
      fadeIn: 0,
      fadeOut: 0,
      loop: true,
      muted: false,
      solo: false,
      lane: 1,
      // Ducking under narration — audio_mix.py's compute_ducking_envelope,
      // finally consumed end-to-end (audio-engine.ts for live preview,
      // packages/export/audio-render.ts for export). `at_ms`/`gain_db` map
      // directly onto AudioTrack's `atMs`/`gainDb`, no conversion.
      ...(scene.music_automation && scene.music_automation.length > 0
        ? { gainAutomation: scene.music_automation.map((k) => ({ atMs: k.at_ms, gainDb: k.gain_db })) }
        : {}),
    });
  }

  const comp: Composition = {
    id: createId(),
    name: "Main",
    size,
    fps,
    duration: toFrame(totalFrames) as Frame,
    background,
    root,
    audioTracks,
  };

  return {
    id: createId(),
    schema: CURRENT_SCHEMA_VERSION,
    name: scene.video_id ? `Scene ${scene.video_id}` : "Imported Scene",
    comps: { [comp.id]: comp },
    rootCompId: comp.id,
    assets: projectAssets,
    opLog: [],
  };
}

// ── File parse / pick ───────────────────────────────────────────────────────

/** Parses scene JSON text and compiles it. Throws `SceneFileError` on bad input. */
export function parseSceneJson(text: string): Project {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SceneFileError("This file isn't valid JSON — expected a scene.json.");
  }
  if (typeof raw !== "object" || raw === null || !Array.isArray((raw as SceneDoc).beats)) {
    throw new SceneFileError("This doesn't look like a scene.json (no `beats` array).");
  }
  try {
    return compileSceneToProject(raw as SceneDoc);
  } catch (err) {
    throw new SceneFileError(`Could not compile scene: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function readSceneFile(file: File): Promise<Project> {
  let text: string;
  try {
    text = await file.text();
  } catch {
    throw new SceneFileError("Could not read the file.");
  }
  return parseSceneJson(text);
}

/** Opens the OS picker for a scene JSON file, resolving with the chosen `File` or `null`. */
export function pickSceneFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.style.display = "none";
    input.onchange = () => resolve(input.files?.[0] ?? null);
    document.body.appendChild(input);
    input.addEventListener("change", () => input.remove(), { once: true });
    input.click();
  });
}
