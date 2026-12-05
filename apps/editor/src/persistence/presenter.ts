// apps/editor/src/persistence/presenter.ts
//
// scene.json presenter -> character nodes (the editor half of the
// generator's presenter integration; the plan comes from
// apps/python/src/presenter.py).
//
//   scene.cast.presenter = { variant, mode }
//   beat.presenter       = { shot, expression, energy, intensity, actions[], lipsync }
//
// shot "presenter": the beat is restaged as a presenter shot — the beat's
//   footage in a framed panel, its headline, and the character in a medium
//   shot (portrait: footage on top, presenter below; landscape: footage left,
//   presenter right).
// shot "corner": a small presenter inset on a text-free footage beat.
// shot "off" / no cast: nothing here runs — the beat compiles exactly as before.
//
// The character is an ordinary `character` node: its performance is baked
// into props.* keyframe channels (deterministic per beat id), and its mouth
// is driven at render time by `props.lipsync` against the beat's VO track —
// so moving/trimming that VO clip keeps the lip-sync aligned.

import { createId, toFrame } from "core";
import type { ColorOKLCH, Frame, Node } from "core";
import { bakePerformance, CHARACTER_KIND, REST_BOUNDS, type PerformanceSpec } from "characters";
import type { SceneBeat } from "./text/scene-types";
import { measureText } from "./text/services/measure";
import { rolePx, floorPxFor } from "./text/services/type-scale";
import { EASE_OUT } from "./text/services/reveal";
import { textNode, rectNode, centeredTextNodes } from "./text/services/nodes";

export interface ScenePresenter {
  /** "stage": on a lecture-hall beat the presenter is part of the set for the
   *  whole beat (see ./lecture-hall.ts). */
  shot: "presenter" | "corner" | "off" | "stage";
  expression?: string;
  energy?: number;
  intensity?: number;
  actions?: { name: string; at: number; speed?: number }[];
  /** Viseme cue string for this beat's VO ("t:viseme[:amp],...", seconds into the VO file). */
  lipsync?: string;
  /** Optional per-line expression changes (seconds into the beat). Absent →
   *  one expression for the whole beat. */
  segments?: { start: number; end: number; expression: string }[];
}
export interface SceneCast { presenter?: { variant?: string; mode?: string } }

/** Character units: head top above the feet (rest pose bounds). */
const CHAR_TOP = -REST_BOUNDS.y;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export interface Placement {
  /** Feet position in comp pixels. */
  x: number;
  y: number;
  scale: number;
  /** Mirror the character so it faces/gestures toward the screen centre
   *  (the content), when it stands on the right-hand side. */
  flip?: boolean;
}

/** Where the presenter stands for a shot, in comp pixels. */
export function presenterPlacement(shot: "presenter" | "corner", size: { width: number; height: number }, hasFootage: boolean): Placement {
  const W = size.width, H = size.height;
  const landscape = W > H * 1.05;
  if (shot === "corner") {
    // Bottom-right picture-in-picture host, waist-up: the legs run off the
    // bottom edge so the inset reads as grounded (a full figure floating
    // over footage looked pasted on). Brand sits bottom-left.
    const s = (landscape ? 0.44 : 0.72) * (H / 1920) * (landscape ? 1920 / 1080 : 1);
    const headTop = H * (landscape ? 0.6 : 0.7);
    return { x: W * (landscape ? 0.86 : 0.78), y: headTop + CHAR_TOP * s, scale: s, flip: true };
  }
  if (landscape) {
    const s = 0.86 * (H / 1080);
    return { x: W * 0.79, y: H * 0.2 + CHAR_TOP * s, scale: s, flip: true };
  }
  // Medium shot: head to below the waist, so gestures stay in frame.
  if (!hasFootage) {
    const s = 1.1 * (W / 1080);
    return { x: W * 0.5, y: H * 0.3 + CHAR_TOP * s, scale: s };
  }
  // 1.05: the widest gestures (present, open_arms) stay inside the frame.
  const s = 1.05 * (W / 1080);
  return { x: W * 0.5, y: H * 0.5 + CHAR_TOP * s, scale: s };
}

/** The performance's beats: one per expression segment when the plan has
 * them (lecture hall: expressions change line by line), else one beat.
 * Actions are absolute seconds in the spec, so they ride on the first beat. */
function perfBeats(p: ScenePresenter, durS: number, words: [number, number][]): PerformanceSpec["beats"] {
  const actions = (p.actions ?? []).filter((a) => a && typeof a.name === "string" && typeof a.at === "number" && a.at < durS);
  const segs = (p.segments ?? []).filter((s) => s && typeof s.start === "number" && typeof s.end === "number" && s.end > s.start && s.start < durS);
  if (!segs.length) {
    return [{ start: 0, end: durS, expression: p.expression ?? "neutral", intensity: p.intensity ?? 1, actions, words }];
  }
  return segs.map((s, i) => ({
    start: i === 0 ? 0 : s.start,
    end: i === segs.length - 1 ? durS : Math.min(durS, s.end),
    expression: s.expression || p.expression || "neutral",
    intensity: p.intensity ?? 1,
    actions: i === 0 ? actions : [],
    words: words.filter(([a]) => a >= (i === 0 ? 0 : s.start) && a < s.end),
  }));
}

export function presenterCharacterNode(opts: {
  beat: SceneBeat;
  beatIndex: number;
  presenter: ScenePresenter;
  variant: string;
  start: number;
  duration: number;
  fps: number;
  place: Placement;
  voAssetId?: string;
  /** Slide in from below (first presenter appearance after a non-presenter beat). */
  enter?: boolean;
}): Node {
  const { beat, presenter: p, start, duration, fps, place } = opts;
  const id = createId();
  const durS = duration / fps;
  const words = (beat.word_times ?? [])
    .filter((w) => typeof w.start_s === "number" && typeof w.end_s === "number")
    .map((w) => [w.start_s, w.end_s] as [number, number]);
  const spec: PerformanceSpec = {
    fps,
    startFrame: start,
    duration: durS,
    seed: hash(`${beat.id ?? opts.beatIndex}:${opts.variant}`),
    energy: p.energy ?? 1,
    beats: perfBeats(p, durS, words),
  };
  const channels: any[] = bakePerformance(spec, id);
  const pos = { x: Math.round(place.x), y: Math.round(place.y), z: 0 };
  if (opts.enter) {
    const f = Math.min(10, Math.max(4, Math.round(duration * 0.12)));
    channels.push({
      id: createId(), path: "transform.position", type: "vec3" as const,
      keys: [
        { frame: toFrame(start), value: { ...pos, y: pos.y + Math.round(CHAR_TOP * place.scale * 0.35) }, interp: "bezier" as const, ...EASE_OUT },
        { frame: toFrame(start + f), value: { ...pos }, interp: "linear" as const },
      ],
    });
  }
  const props: Record<string, unknown> = {
    variant: opts.variant,
    shadow: false,
    ...(place.flip ? { flip: true } : {}),
    performance: JSON.stringify(spec),
  };
  if (opts.voAssetId && p.lipsync) props.lipsync = JSON.stringify([{ a: opts.voAssetId, c: p.lipsync }]);
  return {
    id,
    kind: CHARACTER_KIND,
    name: "Presenter",
    transform: { position: pos, scale: { x: place.scale, y: place.scale }, rotation: 0, anchor: { x: 0, y: 0 } },
    opacity: 1,
    blend: "normal",
    time: { start: toFrame(start), duration: toFrame(duration) as Frame },
    origin: "user",
    props,
    channels,
  } as unknown as Node;
}

/** The headline for a presenter shot: keyword, else hud tag, else nothing. */
function headline(beat: SceneBeat): string {
  const k = (beat.keyword ?? "").replace(/\*/g, "").trim();
  return k || (beat.hud_tag ?? "").replace(/^\/\/\s*/, "").trim();
}

/**
 * Children for a presenter shot (everything except the outer beat group,
 * which scene-import builds so transitions/grades/pattern interrupts stay
 * consistent with every other beat).
 */
export function presenterShotChildren(opts: {
  beat: SceneBeat;
  beatIndex: number;
  presenter: ScenePresenter;
  variant: string;
  start: number;
  duration: number;
  fps: number;
  size: { width: number; height: number };
  palette: { accent: ColorOKLCH; spike: ColorOKLCH; fg: ColorOKLCH };
  brand: string;
  footage?: { assetId: string; kind: "image" | "video" };
  backdropAssetId: string;
  voAssetId?: string;
  enter: boolean;
  media: (o: { assetId: string; kind: "image" | "video"; fit: "cover"; opacity: number; start: number; duration: number },
    box?: { x: number; y: number; w: number; h: number }) => Node;
}): Node[] {
  const { beat, start, duration, size, palette } = opts;
  const W = size.width, H = size.height;
  const landscape = W > H * 1.05;
  const margin = Math.round(W * (landscape ? 0.04 : 0.06));
  const out: Node[] = [];

  // Backdrop: the beat's own footage, heavily blurred and dimmed (ties the
  // set to the topic and avoids a dead black half-frame), then the studio
  // glow behind the presenter.
  if (opts.footage) {
    const bg = opts.media({ assetId: opts.footage.assetId, kind: opts.footage.kind, fit: "cover", opacity: 0.55, start, duration });
    (bg as { effects?: unknown[] }).effects = [{ id: createId(), effect: "blur", enabled: true, props: { amount: 14 } }];
    bg.name = "Presenter · blurred backdrop";
    out.push(bg);
  }
  out.push(opts.media({ assetId: opts.backdropAssetId, kind: "image", fit: "cover", opacity: opts.footage ? 0.85 : 1, start, duration }));

  // Footage "screen" with a thin accent frame. With no footage (visual
  // search found nothing) the same panel becomes a text card carrying the
  // beat's body copy, so the shot keeps its information and composition.
  const body = (beat.body ?? "").replace(/\*/g, "").replace(/\s+/g, " ").trim();
  const card = !opts.footage && body.length > 0;
  const panel = opts.footage || card
    ? landscape
      ? { x: 0.035, y: 0.08, w: 0.54, h: 0.84 }
      : { x: 0.06, y: 0.05, w: 0.88, h: 0.355 }
    : undefined;
  if (panel) {
    const pad = Math.max(4, Math.round(W * 0.006));
    const px = Math.round(panel.x * W), py = Math.round(panel.y * H), pw = Math.round(panel.w * W), ph = Math.round(panel.h * H);
    out.push(rectNode({
      name: "Presenter · screen frame",
      x: px - pad, y: py - pad, w: pw + pad * 2, h: ph + pad * 2,
      radius: pad * 2, fill: palette.accent, opacity: 0.9, start, duration, fadeF: 4,
    }));
    if (opts.footage) {
      out.push(opts.media({ assetId: opts.footage.assetId, kind: opts.footage.kind, fit: "cover", opacity: 1, start, duration }, panel));
    } else {
      out.push(rectNode({
        name: "Presenter · text card", x: px, y: py, w: pw, h: ph, radius: pad * 2,
        fill: { l: 0.16, c: Math.min(0.03, palette.accent.c), h: palette.accent.h }, opacity: 1, start, duration, fadeF: 4,
      }));
      const inset = Math.round(Math.min(pw, ph) * 0.1);
      const box = { x: px + inset, y: py + inset, w: pw - inset * 2, h: ph - inset * 2 };
      out.push(...centeredTextNodes(body, start, duration, box, palette.fg, rolePx("body", W, H) * 1.15, floorPxFor("body", W, H), 600,
        beat.id ?? "", `${beat.id ?? "beat"} · presenter card`));
    }
  }

  // Headline.
  const text = headline(beat);
  if (text) {
    const colW = landscape ? Math.round(W * 0.36) : W - margin * 2;
    let fs = rolePx("keyword", W, H);
    let w = measureText(text, fs, 800);
    if (w > colW) {
      fs = Math.max(floorPxFor("display", W, H), Math.floor((fs * colW) / w));
      w = measureText(text, fs, 800);
    }
    const cx = landscape ? W * 0.79 : W / 2;
    const x = Math.round(cx - Math.min(w, colW) / 2);
    const y = landscape ? Math.round(H * 0.045) : panel ? Math.round(H * (panel.y + panel.h) + H * 0.022) : Math.round(H * 0.1);
    const entF = Math.min(10, Math.max(4, Math.round(duration * 0.12)));
    const fill = beat.accent_override === "spike" ? palette.spike : palette.fg;
    out.push(textNode({
      name: `${beat.id ?? "beat"} · presenter headline`, text, x, y, fontSize: fs, weight: 800, align: "left", fill,
      start, duration,
      posKeys: [
        { frame: start, value: { x, y: y + Math.round(H * 0.02), z: 0 } },
        { frame: start + entF, value: { x, y, z: 0 } },
      ],
    }));
  }

  // The presenter.
  out.push(presenterCharacterNode({
    beat, beatIndex: opts.beatIndex, presenter: opts.presenter, variant: opts.variant,
    start, duration, fps: opts.fps, place: presenterPlacement("presenter", size, !!panel),
    voAssetId: opts.voAssetId, enter: opts.enter,
  }));

  if (opts.brand) {
    out.push(textNode({
      name: `${beat.id ?? "beat"} · brand`, text: opts.brand,
      x: margin, y: Math.round(H * 0.94), fontSize: rolePx("brand", W, H), weight: 600, align: "left",
      fill: palette.accent, start, duration, tracking: 3,
    }));
  }
  return out;
}
