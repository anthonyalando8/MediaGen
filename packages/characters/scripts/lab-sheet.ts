// packages/characters/scripts/lab-sheet.ts
//
// Dev tool: renders contact sheets of the character (variants, expressions,
// actions, visemes) to standalone HTML/SVG, using the exact same draw list
// the NodeKind sends to the WebGL renderer. Rasterise with headless Chrome:
//
//   node packages/characters/scripts/run-lab.mjs <outDir>
//
// (run-lab bundles this file with esbuild and screenshots each sheet).

import type { ColorOKLCH } from "contract";
import { renderCharacter } from "../src/kind";
import { ACTIONS, EXPRESSIONS } from "../src/presets";
import { PARAM_NAMES, restPose, type Pose } from "../src/pose";
import { VARIANTS } from "../src/variants";
import { VISEMES, formatCues } from "../src/lipsync";
import { performanceAt, type PerformanceSpec } from "../src/performance";
import { sampleTrack } from "../src/presets";

type Anchor = { point: { x: number; y: number }; inHandle?: { x: number; y: number }; outHandle?: { x: number; y: number } };

function oklchCss(c: ColorOKLCH): string {
  return `oklch(${(c.l * 100).toFixed(2)}% ${c.c.toFixed(4)} ${c.h.toFixed(2)}${c.alpha !== undefined ? ` / ${c.alpha}` : ""})`;
}

function pathD(pts: Anchor[]): string {
  if (pts.length === 0) return "";
  const f = (n: number) => n.toFixed(2);
  let d = `M${f(pts[0].point.x)} ${f(pts[0].point.y)}`;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const c1 = { x: a.point.x + (a.outHandle?.x ?? 0), y: a.point.y + (a.outHandle?.y ?? 0) };
    const c2 = { x: b.point.x + (b.inHandle?.x ?? 0), y: b.point.y + (b.inHandle?.y ?? 0) };
    d += `C${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(b.point.x)} ${f(b.point.y)}`;
  }
  return d + "Z";
}

function propsOf(p: Pose, variant: string, extra: Record<string, unknown> = {}) {
  const props: Record<string, unknown> = { variant, ...extra };
  for (const n of PARAM_NAMES) props[n] = p[n];
  return props;
}

export function svgFor(props: Record<string, unknown>, opts: { frame?: number; audio?: { assetId: string }; view?: [number, number, number, number]; w?: number; h?: number } = {}): string {
  const tracks = opts.audio ? [{ id: "t", assetId: opts.audio.assetId, name: "", startFrame: 0, trimIn: 0, volume: 1, fadeIn: 0, fadeOut: 0, loop: false, muted: false, solo: false, lane: 0 }] : [];
  const nodes = renderCharacter({ id: "c" as never, props: props as never }, opts.frame ?? 0, { fps: 30, audioTracks: tracks as never });
  const [vx, vy, vw, vh] = opts.view ?? [-330, -1120, 660, 1180];
  const body = nodes.map((n) => {
    if (n.t !== "shape" || n.geom.kind !== "polygon") return "";
    const fill = n.fill ? oklchCss(n.fill) : "none";
    const stroke = n.stroke ? ` stroke="${oklchCss(n.stroke.color)}" stroke-width="${n.stroke.width}" stroke-linejoin="round"` : "";
    return `<path d="${pathD(n.geom.points as Anchor[])}" fill="${fill}"${stroke}/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${opts.w ?? 220}" height="${opts.h ?? 393}">${body}</svg>`;
}

const cell = (label: string, svg: string) =>
  `<figure>${svg}<figcaption>${label}</figcaption></figure>`;
const page = (title: string, cells: string[], bg = "#E9EEF5") =>
  `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;background:${bg};font:600 15px system-ui;color:#223}
  h1{font-size:20px;margin:12px 16px}
  main{display:flex;flex-wrap:wrap;gap:6px;padding:8px}
  figure{margin:0;background:linear-gradient(#F7F9FC,#DDE4EE);border-radius:10px;text-align:center;padding-bottom:6px}
  figcaption{margin-top:-4px}
  </style></head><body><h1>${title}</h1><main>${cells.join("")}</main></body></html>`;

export function sheets(): Record<string, string> {
  const out: Record<string, string> = {};
  // 1. Variants at rest (full body)
  out.variants = page("Variants — rest pose", Object.keys(VARIANTS).map((v) => cell(v, svgFor(propsOf(restPose(), v)))));

  // 2. Expressions (head close-up)
  const face: [number, number, number, number] = [-220, -1120, 440, 440];
  out.expressions = page("Expressions (face close-up)", Object.keys(EXPRESSIONS).map((e) => {
    const p = performanceAt({ fps: 30, startFrame: 0, duration: 2, beats: [{ start: 0, end: 2, expression: e }], idle: [], seed: 3 }, 1.0).pose;
    p.eyeLOpen = p.eyeLOpen; // no blink at t=1 with seed 3? (checked visually)
    return cell(e, svgFor(propsOf(p, "presenter"), { view: face, w: 220, h: 220 }));
  }));

  // 3. Actions at their most extreme frame (full body)
  out.actions = page("Actions — peak frame", Object.entries(ACTIONS).filter(([n]) => !["walk_out", "fade_in", "turn_around"].includes(n)).map(([n, c]) => {
    // Peak = frame of max total |offset|.
    let best = 0, bestT = 0;
    for (let t = 0; t <= c.duration; t += 1 / 30) {
      let s = 0;
      for (const [p, v] of Object.entries(c.tracks)) if (v && p !== "rootX" && p !== "opacity") s += Math.abs(sampleTrack(v, t) - (p === "torsoSY" || p === "rootScale" || p === "shadowSX" ? 1 : 0));
      if (s > best) { best = s; bestT = t; }
    }
    const pose = performanceAt({ fps: 30, startFrame: 0, duration: c.duration + 0.1, beats: [{ start: 0, end: 5, expression: "neutral", actions: [{ name: n, at: 0 }] }], idle: [], seed: 1 }, bestT).pose;
    pose.rootX = 0;
    return cell(`${n} @${bestT.toFixed(2)}s`, svgFor(propsOf(pose, "presenter"), { view: [-450, -1350, 900, 1420], w: 200, h: 316 }));
  }));

  // 4. Visemes (mouth close-up) over neutral and happy
  const mouthView: [number, number, number, number] = [-170, -1010, 340, 260];
  const vis: string[] = [];
  for (const base of ["neutral", "happy"]) {
    const p = performanceAt({ fps: 30, startFrame: 0, duration: 2, beats: [{ start: 0, end: 2, expression: base }], idle: [], seed: 3 }, 1.0).pose;
    for (const v of VISEMES) {
      const lipsync = JSON.stringify([{ a: "vo", c: formatCues([{ t: 0, v, amp: 1 }, { t: 5, v: "rest", amp: 1 }]) }]);
      vis.push(cell(`${base}/${v}`, svgFor(propsOf(p, "presenter", { lipsync }), { frame: 30, audio: { assetId: "vo" }, view: mouthView, w: 170, h: 130 })));
    }
  }
  out.visemes = page("Visemes", vis);

  // 5. Presenter framing in a 1080x1920 frame (half-body + full)
  const frame = (label: string, inner: string, bg: string) => `<figure><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1920" width="270" height="480"><rect width="1080" height="1920" fill="${bg}"/>${inner}</svg><figcaption>${label}</figcaption></figure>`;
  const charG = (tx: number, ty: number, s: number, props: Record<string, unknown>) => {
    const svg = svgFor(props);
    const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
    return `<g transform="translate(${tx} ${ty}) scale(${s})">${inner}</g>`;
  };
  const talk = performanceAt({ fps: 30, startFrame: 0, duration: 3, beats: [{ start: 0, end: 3, expression: "happy", actions: [{ name: "explain", at: 0 }] }], idle: [], seed: 2 }, 0.4).pose;
  out.framing = page("Framing in 1080×1920", [
    frame("full body", charG(540, 1780, 1.35, propsOf(restPose(), "presenter")), "#DCE6F2"),
    frame("half body presenter", charG(540, 2650, 2.6, propsOf(talk, "presenter_maya")), "#F3E6D8"),
    frame("corner over footage", `<rect width="1080" height="1920" fill="#30505F"/>` + charG(820, 2150, 1.55, propsOf(talk, "presenter_sam")), "#30505F"),
  ]);
  return out;
}

/** A short animated strip: n frames of a spec. */
export function strip(spec: PerformanceSpec, times: number[], variant = "presenter"): string {
  return page("Strip", times.map((t) => cell(`${t.toFixed(2)}s`, svgFor(propsOf(performanceAt(spec, t).pose, variant), { w: 160, h: 286 }))));
}
