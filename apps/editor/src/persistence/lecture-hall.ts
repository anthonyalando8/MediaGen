// apps/editor/src/persistence/lecture-hall.ts
//
// The Exposé format's lecture hall (apps/python/src/expose.py plans it; this
// file only draws it). One `lecture_hall` beat = one section of short spoken
// lines, staged in a persistent hall:
//
//   backdrop  — wall, curtains, stage floor, the projection screen's frame
//               (a generated SVG, palette-tinted, drawn once per video)
//   screen    — the section's slides (photos, comparisons, dates, figures,
//               quotes), each timed to its line, boxed inside the screen
//   presenter — the character at the podium (optional), one node for the
//               whole beat so lip-sync stays on the beat's VO
//   front     — podium, audience silhouettes, projector beam (SVG overlay)
//   camera    — everything above sits in one group whose transform cuts
//               between framings (wide / medium / screen / presenter) with
//               `hold` keys: the same set, re-framed line by line
//   captions  — one word per line, outside the camera, fixed position
//
// Both orientations are composed deliberately (portrait is not a crop of
// landscape): see `hallLayout`.

import { createId, toFrame } from "core";
import type { ColorOKLCH, Frame, Node } from "core";
import type { SceneBeat } from "./text/scene-types";
import { presenterCharacterNode, type ScenePresenter } from "./presenter";
import { measureText } from "./text/services/measure";
import { rolePx, floorPxFor } from "./text/services/type-scale";
import { textNode, rectNode, centeredTextNodes } from "./text/services/nodes";

export interface StageSlide {
  kind: "image" | "compare" | "date" | "figure" | "quote" | "text";
  in: number;
  out: number;
  asset_id?: string;
  asset_id_b?: string;
  text?: string;
  label?: string;
  /** A date carried on a photo slide (a spoken date merged into the photo that follows it). */
  stamp?: string;
}
export interface StageShot { framing: "wide" | "medium" | "screen" | "presenter"; in: number; out: number }
export interface StageCaption { text: string; in: number; out: number; kind?: "word" | "number" }
export interface StagePlan { slides?: StageSlide[]; shots?: StageShot[]; captions?: StageCaption[]; title?: string }

type Rect = { x: number; y: number; w: number; h: number };

/** Fraction-of-frame layout for one orientation. */
export interface HallLayout {
  landscape: boolean;
  screen: Rect;
  podium: Rect;
  /** Presenter feet position (fractions) and scale (character units → px). */
  presenter: { x: number; y: number; scale: number };
  /** Where the presenter close-up centres (fractions). */
  presenterFocus: { x: number; y: number };
  floorY: number;
  stageEdgeY: number;
  captionY: number;
}

/** Character units: head top above the feet / waist above the feet (rig.ts REST_BOUNDS). */
const CHAR_HEAD = 1085;
const CHAR_WAIST = 560;

export function hallLayout(W: number, H: number): HallLayout {
  const landscape = W > H * 1.05;
  if (landscape) {
    // Screen upper-left, presenter at a podium stage-right, audience across
    // the bottom. The screen is 16:9 (0.56W × 0.56H of a 16:9 frame).
    const headTop = 0.2 * H, podiumTop = 0.585 * H;
    const s = (podiumTop - headTop) / (CHAR_HEAD - CHAR_WAIST);
    return {
      landscape,
      screen: { x: 0.07, y: 0.085, w: 0.56, h: 0.56 },
      podium: { x: 0.695, y: 0.585, w: 0.18, h: 0.38 },
      presenter: { x: 0.785, y: (headTop + CHAR_HEAD * s) / H, scale: s },
      presenterFocus: { x: 0.785, y: 0.37 },
      floorY: 0.72, stageEdgeY: 0.86, captionY: 0.8,
    };
  }
  // Portrait: the screen spans the top, the presenter stands below it at a
  // podium slightly right of centre (facing up-left toward the screen), the
  // audience fills the bottom edge. Recomposed, not cropped.
  const headTop = 0.385 * H, podiumTop = 0.64 * H;
  const s = (podiumTop - headTop) / (CHAR_HEAD - CHAR_WAIST);
  return {
    landscape,
    screen: { x: 0.055, y: 0.075, w: 0.89, h: 0.28 },
    podium: { x: 0.44, y: 0.64, w: 0.36, h: 0.27 },
    presenter: { x: 0.62, y: (headTop + CHAR_HEAD * s) / H, scale: s },
    presenterFocus: { x: 0.6, y: 0.5 },
    floorY: 0.79, stageEdgeY: 0.885, captionY: 0.83,
  };
}

/** Camera for a framing: zoom and the content point (fractions) at frame centre. */
export function framingCamera(f: string, L: HallLayout, hasPresenter: boolean): { z: number; cx: number; cy: number } {
  const sc = { x: L.screen.x + L.screen.w / 2, y: L.screen.y + L.screen.h / 2 };
  switch (f) {
    case "screen": {
      // Portrait: the screen is already nearly full-width, so a centred push
      // would only drag the presenter's head down into the caption band.
      // Push slightly and keep the screen high, the presenter's head under it.
      if (!L.landscape) return { z: 1.12, cx: sc.x, cy: Math.min(0.5, sc.y + 0.17) };
      const z = Math.max(1.08, Math.min(0.94 / L.screen.w, 0.94 / L.screen.h));
      return { z, cx: sc.x, cy: sc.y };
    }
    case "medium": {
      if (!hasPresenter) return { z: 1.18, cx: sc.x, cy: sc.y + 0.08 };
      // Landscape: a gentle push that keeps the whole screen and the presenter
      // in frame (a centred 1.3x push cropped the photo's left edge).
      if (L.landscape) return { z: 1.18, cx: L.screen.x - 0.004 + 0.5 / 1.18, cy: (sc.y + L.presenterFocus.y) / 2 };
      return { z: 1.22, cx: (sc.x + L.presenterFocus.x) / 2, cy: (sc.y + L.presenterFocus.y) / 2 };
    }
    case "presenter":
      // No presenter: the "audience view" — the screen over the heads.
      if (!hasPresenter) return { z: 1.12, cx: 0.5, cy: L.landscape ? 0.55 : 0.5 };
      // Portrait: tight enough that the screen (bottom edge at ~.355H) is out of frame.
      if (!L.landscape) return { z: 2.2, cx: L.presenterFocus.x, cy: 0.59 };
      // Landscape: the frame's left edge sits on the screen's right edge, so
      // no cropped slide text leaks into the close-up.
      return { z: 2.0, cx: Math.max(L.presenterFocus.x, L.screen.x + L.screen.w + 0.25), cy: L.presenterFocus.y };
    default:
      return { z: 1, cx: 0.5, cy: 0.5 };
  }
}

/** The backdrop/front SVGs extend this far past every frame edge so camera
 *  framings near an edge (and the portrait screen framing) never reveal the
 *  composition background. */
export const HALL_MARGIN = 0.3;

function hex(c: string): string { return c.startsWith("#") ? c : `#${c}`; }

/** Mix two #rrggbb colours (t = share of b). */
function mix(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(hex(h).slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

function hashInt(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function svgUrl(W: number, H: number, inner: string, defs: string): string {
  const m = HALL_MARGIN;
  const vw = W * (1 + 2 * m), vh = H * (1 + 2 * m);
  // Raster size: ~1.4x the frame for crisp zoomed framings, capped so the
  // texture stays under 4096px on its long side.
  const res = Math.min(1.4, 3600 / Math.max(vw, vh));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(vw * res)}" height="${Math.round(vh * res)}" viewBox="${-m * W} ${-m * H} ${vw} ${vh}"><defs>${defs}</defs>${inner}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** The hall behind the presenter: wall with panelling, curtains, valance,
 *  spotlight pool, stage floor and the projection screen's frame + surface. */
export function hallBackdropSvg(W: number, H: number, accentHex: string, hasPresenter: boolean): string {
  const L = hallLayout(W, H);
  const m = HALL_MARGIN;
  const X0 = -m * W, Y0 = -m * H, VW = W * (1 + 2 * m), VH = H * (1 + 2 * m);
  const accent = hex(accentHex);
  const wallTop = mix("#1d1511", accent, 0.05), wallMid = mix("#33261c", accent, 0.08), wallLow = mix("#20170f", accent, 0.04);
  const curtain = mix("#6b1a17", accent, 0.12), curtainDark = mix("#2a0807", accent, 0.05);
  const wood = "#4a3322", woodDark = "#24170e";
  const sx = L.screen.x * W, sy = L.screen.y * H, sw = L.screen.w * W, sh = L.screen.h * H;
  const pad = Math.max(6, Math.round(Math.min(W, H) * 0.012));
  const floorY = L.floorY * H, edgeY = L.stageEdgeY * H;
  const curtW = (L.landscape ? 0.06 : 0.05) * W;
  const defs = [
    `<linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${wallTop}"/><stop offset="0.55" stop-color="${wallMid}"/><stop offset="1" stop-color="${wallLow}"/></linearGradient>`,
    `<pattern id="folds" width="${(curtW / 2.5).toFixed(1)}" height="10" patternUnits="userSpaceOnUse"><rect width="${(curtW / 2.5).toFixed(1)}" height="10" fill="url(#foldg)"/></pattern>`,
    `<linearGradient id="foldg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${curtainDark}"/><stop offset="0.45" stop-color="${curtain}"/><stop offset="1" stop-color="${curtainDark}"/></linearGradient>`,
    `<linearGradient id="floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${wood}"/><stop offset="1" stop-color="${woodDark}"/></linearGradient>`,
    `<radialGradient id="spot" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="${mix("#ffd9a0", accent, 0.2)}" stop-opacity="0.32"/><stop offset="0.6" stop-color="${mix("#ffd9a0", accent, 0.2)}" stop-opacity="0.08"/><stop offset="1" stop-color="#ffd9a0" stop-opacity="0"/></radialGradient>`,
    `<radialGradient id="screenglow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#fff2d8" stop-opacity="0.16"/><stop offset="1" stop-color="#fff2d8" stop-opacity="0"/></radialGradient>`,
    `<linearGradient id="screen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ece4d2"/><stop offset="1" stop-color="#d8ceb8"/></linearGradient>`,
    `<linearGradient id="vignette" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0.45"/><stop offset="0.25" stop-color="#000" stop-opacity="0"/><stop offset="0.8" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.5"/></linearGradient>`,
  ].join("");
  const parts: string[] = [];
  parts.push(`<rect x="${X0}" y="${Y0}" width="${VW}" height="${VH}" fill="url(#wall)"/>`);
  // Wall panelling: vertical panels with a lit edge, and a dado rail.
  const panelW = W * (L.landscape ? 0.085 : 0.16);
  for (let x = X0; x < X0 + VW; x += panelW) {
    parts.push(`<rect x="${x.toFixed(1)}" y="${Y0}" width="2" height="${(floorY - Y0).toFixed(1)}" fill="#000" opacity="0.28"/>`);
    parts.push(`<rect x="${(x + 2).toFixed(1)}" y="${Y0}" width="1.5" height="${(floorY - Y0).toFixed(1)}" fill="#fff" opacity="0.05"/>`);
  }
  const dado = floorY - H * 0.1;
  parts.push(`<rect x="${X0}" y="${dado.toFixed(1)}" width="${VW}" height="${(H * 0.008).toFixed(1)}" fill="#000" opacity="0.35"/>`);
  parts.push(`<rect x="${X0}" y="${(dado + H * 0.008).toFixed(1)}" width="${VW}" height="${(floorY - dado).toFixed(1)}" fill="${woodDark}" opacity="0.55"/>`);
  // Spotlight pool on the wall behind the presenter, and the screen's spill.
  const spX = L.presenter.x * W, spY = (L.landscape ? 0.42 : 0.55) * H;
  parts.push(`<ellipse cx="${spX}" cy="${spY}" rx="${W * (L.landscape ? 0.22 : 0.42)}" ry="${H * (L.landscape ? 0.48 : 0.3)}" fill="url(#spot)"/>`);
  parts.push(`<ellipse cx="${sx + sw / 2}" cy="${sy + sh / 2}" rx="${sw * 0.75}" ry="${sh * 0.85}" fill="url(#screenglow)"/>`);
  // Stage floor with planks, and the stage's front edge.
  parts.push(`<rect x="${X0}" y="${floorY}" width="${VW}" height="${(edgeY - floorY).toFixed(1)}" fill="url(#floor)"/>`);
  for (let i = 1; i < 6; i++) {
    const y = floorY + ((edgeY - floorY) * i * i) / 36;
    parts.push(`<rect x="${X0}" y="${y.toFixed(1)}" width="${VW}" height="1.5" fill="#000" opacity="0.3"/>`);
  }
  parts.push(`<rect x="${X0}" y="${floorY - 2}" width="${VW}" height="3" fill="#000" opacity="0.5"/>`);
  parts.push(`<rect x="${X0}" y="${edgeY}" width="${VW}" height="${(H * 0.012).toFixed(1)}" fill="${mix(wood, "#e0b27a", 0.35)}"/>`);
  parts.push(`<rect x="${X0}" y="${(edgeY + H * 0.012).toFixed(1)}" width="${VW}" height="${(Y0 + VH - edgeY).toFixed(1)}" fill="#0d0908"/>`);
  if (!hasPresenter) {
    // No presenter: a floor lamp keeps the stage from reading as empty.
    const lx = L.landscape ? 0.8 * W : 0.78 * W, ly = floorY + (edgeY - floorY) * 0.4;
    parts.push(`<rect x="${lx - 3}" y="${ly - H * 0.3}" width="6" height="${H * 0.3}" fill="#1a120b"/>`);
    parts.push(`<path d="M ${lx - W * 0.05} ${ly - H * 0.3} L ${lx + W * 0.05} ${ly - H * 0.3} L ${lx + W * 0.03} ${ly - H * 0.36} L ${lx - W * 0.03} ${ly - H * 0.36} Z" fill="#c8913f"/>`);
    parts.push(`<ellipse cx="${lx}" cy="${ly - H * 0.28}" rx="${W * 0.12}" ry="${H * 0.08}" fill="url(#spot)"/>`);
  }
  // Projection screen: drop shadow, dark frame, warm off-white surface.
  parts.push(`<rect x="${sx - pad + 6}" y="${sy - pad + 10}" width="${sw + pad * 2}" height="${sh + pad * 2}" rx="${pad}" fill="#000" opacity="0.45"/>`);
  parts.push(`<rect x="${sx - pad}" y="${sy - pad}" width="${sw + pad * 2}" height="${sh + pad * 2}" rx="${pad * 0.6}" fill="#15100c"/>`);
  parts.push(`<rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" fill="url(#screen)"/>`);
  // Curtains (with fold shading) and the valance across the top.
  parts.push(`<rect x="${X0}" y="${Y0}" width="${(curtW - X0).toFixed(1)}" height="${(edgeY - Y0).toFixed(1)}" fill="url(#folds)"/>`);
  parts.push(`<rect x="${W - curtW}" y="${Y0}" width="${(X0 + VW - (W - curtW)).toFixed(1)}" height="${(edgeY - Y0).toFixed(1)}" fill="url(#folds)"/>`);
  parts.push(`<rect x="${curtW - 8}" y="${Y0}" width="14" height="${(edgeY - Y0).toFixed(1)}" fill="#000" opacity="0.35"/>`);
  parts.push(`<rect x="${W - curtW - 6}" y="${Y0}" width="14" height="${(edgeY - Y0).toFixed(1)}" fill="#000" opacity="0.35"/>`);
  const valB = sy - pad - H * 0.012;
  parts.push(`<rect x="${X0}" y="${Y0}" width="${VW}" height="${(valB - Y0).toFixed(1)}" fill="url(#folds)"/>`);
  parts.push(`<rect x="${X0}" y="${valB.toFixed(1)}" width="${VW}" height="${(H * 0.008).toFixed(1)}" fill="#c8913f" opacity="0.7"/>`);
  parts.push(`<rect x="${X0}" y="${Y0}" width="${VW}" height="${VH}" fill="url(#vignette)"/>`);
  return svgUrl(W, H, parts.join(""), defs);
}

/** In front of the presenter: podium (with a brass lamp), the projector's
 *  beam, and two rows of audience silhouettes. Transparent elsewhere. */
export function hallFrontSvg(W: number, H: number, accentHex: string, hasPresenter: boolean): string {
  const L = hallLayout(W, H);
  const accent = hex(accentHex);
  const parts: string[] = [];
  const defs = [
    `<linearGradient id="pw" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2b1b10"/><stop offset="0.35" stop-color="#5a3a22"/><stop offset="1" stop-color="#20140b"/></linearGradient>`,
    `<linearGradient id="beam" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#fff4dc" stop-opacity="0.0"/><stop offset="0.4" stop-color="#fff4dc" stop-opacity="0.07"/><stop offset="1" stop-color="#fff4dc" stop-opacity="0.02"/></linearGradient>`,
    `<radialGradient id="lamp" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ffe2a8" stop-opacity="0.55"/><stop offset="1" stop-color="#ffe2a8" stop-opacity="0"/></radialGradient>`,
  ].join("");
  // Projector beam from the back of the audience to the screen.
  const sx = L.screen.x * W, sy = L.screen.y * H, sw = L.screen.w * W, sh = L.screen.h * H;
  const px = (L.landscape ? 0.35 : 0.5) * W, py = 1.02 * H;
  parts.push(`<path d="M ${px - 6} ${py} L ${sx + sw * 0.04} ${sy + sh * 0.1} L ${sx + sw * 0.96} ${sy + sh * 0.1} L ${px + 6} ${py} Z" fill="url(#beam)"/>`);
  if (hasPresenter) {
    // Podium: slanted reading desk, panelled front, brass plate, desk lamp.
    const x = L.podium.x * W, y = L.podium.y * H, w = L.podium.w * W, h = L.podium.h * H;
    const lip = h * 0.09;
    parts.push(`<path d="M ${x - w * 0.06} ${y + lip} L ${x + w * 1.06} ${y + lip} L ${x + w * 1.02} ${y} L ${x - w * 0.02} ${y} Z" fill="#6b4529"/>`);
    parts.push(`<rect x="${x}" y="${y + lip}" width="${w}" height="${h - lip}" fill="url(#pw)"/>`);
    parts.push(`<rect x="${x + w * 0.12}" y="${y + lip + h * 0.12}" width="${w * 0.76}" height="${h * 0.6}" fill="none" stroke="#000" stroke-opacity="0.35" stroke-width="${Math.max(2, w * 0.015)}"/>`);
    parts.push(`<rect x="${x + w * 0.3}" y="${y + lip + h * 0.28}" width="${w * 0.4}" height="${h * 0.08}" rx="2" fill="#c8913f" opacity="0.85"/>`);
    const lx = x + w * 0.22, ly = y - h * 0.02;
    parts.push(`<ellipse cx="${lx + w * 0.1}" cy="${ly}" rx="${w * 0.5}" ry="${h * 0.32}" fill="url(#lamp)"/>`);
    parts.push(`<rect x="${lx - 2}" y="${ly - h * 0.16}" width="4" height="${h * 0.16}" fill="#9c7034"/>`);
    parts.push(`<path d="M ${lx - w * 0.02} ${ly - h * 0.16} L ${lx + w * 0.28} ${ly - h * 0.2} L ${lx + w * 0.26} ${ly - h * 0.12} L ${lx} ${ly - h * 0.1} Z" fill="#b5822f"/>`);
  }
  // Audience: two rows of head-and-shoulder silhouettes with a faint rim light.
  const rim = mix("#ffcf8a", accent, 0.3);
  const rows = L.landscape ? [{ y: 0.95, r: 0.052, n: 9 }, { y: 1.04, r: 0.07, n: 7 }] : [{ y: 0.955, r: 0.045, n: 5 }, { y: 1.03, r: 0.062, n: 4 }];
  rows.forEach((row, ri) => {
    const unit = Math.min(W, H);
    const r = row.r * (L.landscape ? H : W) * (L.landscape ? 1 : 1.5);
    for (let i = 0; i < row.n; i++) {
      const jitter = ((hashInt(`${ri}:${i}`) % 100) / 100 - 0.5);
      const cx = ((i + 0.5 + (ri ? 0.5 : 0) + jitter * 0.3) / row.n) * W;
      const cy = row.y * H + jitter * unit * 0.01;
      const rr = r * (0.92 + Math.abs(jitter) * 0.2);
      parts.push(`<ellipse cx="${cx.toFixed(1)}" cy="${(cy + rr * 1.9).toFixed(1)}" rx="${(rr * 1.9).toFixed(1)}" ry="${(rr * 1.3).toFixed(1)}" fill="#0a0706"/>`);
      parts.push(`<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${(rr * 0.82).toFixed(1)}" ry="${rr.toFixed(1)}" fill="#0a0706" stroke="${rim}" stroke-opacity="0.22" stroke-width="2"/>`);
    }
  });
  return svgUrl(W, H, parts.join(""), defs);
}

// ── Nodes ───────────────────────────────────────────────────────────────────

type MediaFactory = (o: { assetId: string; kind: "image" | "video"; fit: "cover" | "contain"; opacity: number; start: number; duration: number },
  box?: { x: number; y: number; w: number; h: number }) => Node;

const ms2f = (ms: number, fps: number) => Math.round((ms / 1000) * fps);

/** The hall's SVG layers extend past the frame: scale + offset the image
 *  node so the frame maps to [0,1] of the composition again. */
function extendedImage(media: MediaFactory, assetId: string, start: number, duration: number, W: number, H: number, name: string): Node {
  const n = media({ assetId, kind: "image", fit: "cover", opacity: 1, start, duration });
  const k = 1 + 2 * HALL_MARGIN;
  (n as any).transform = {
    position: { x: -HALL_MARGIN * W, y: -HALL_MARGIN * H, z: 0 },
    scale: { x: k, y: k }, rotation: 0, anchor: { x: 0, y: 0 },
  };
  n.name = name;
  return n;
}

/** Screen content for one slide (absolute frames). */
function slideNodes(sl: StageSlide, L: HallLayout, start: number, dur: number, W: number, H: number,
  palette: { accent: ColorOKLCH; fg: ColorOKLCH }, media: MediaFactory, title: string): Node[] {
  const S = L.screen;
  const px = { x: S.x * W, y: S.y * H, w: S.w * W, h: S.h * H };
  const out: Node[] = [];
  const ink: ColorOKLCH = { l: 0.2, c: 0.02, h: 60 };
  const paper: ColorOKLCH = { l: 0.92, c: 0.025, h: 85 };
  const dark: ColorOKLCH = { l: 0.17, c: 0.02, h: 60 };
  const inset = (r: typeof px, f: number) => ({ x: r.x + r.w * f, y: r.y + r.h * f, w: r.w * (1 - 2 * f), h: r.h * (1 - 2 * f) });
  const big = Math.round(px.h * 0.42);
  if (sl.kind === "image" && sl.asset_id) {
    out.push(media({ assetId: sl.asset_id, kind: "image", fit: "cover", opacity: 1, start, duration: dur }, S));
  } else if (sl.kind === "compare" && sl.asset_id && sl.asset_id_b) {
    const gap = 0.012;
    out.push(rectNode({ name: "Screen · compare base", x: px.x, y: px.y, w: px.w, h: px.h, fill: dark, opacity: 1, start, duration: dur, fadeF: 1 }));
    out.push(media({ assetId: sl.asset_id, kind: "image", fit: "cover", opacity: 1, start, duration: dur },
      { x: S.x, y: S.y, w: S.w / 2 - gap / 2, h: S.h }));
    out.push(media({ assetId: sl.asset_id_b, kind: "image", fit: "cover", opacity: 1, start, duration: dur },
      { x: S.x + S.w / 2 + gap / 2, y: S.y, w: S.w / 2 - gap / 2, h: S.h }));
  } else if (sl.kind === "date" || sl.kind === "figure") {
    out.push(rectNode({ name: "Screen · slide", x: px.x, y: px.y, w: px.w, h: px.h, fill: dark, opacity: 1, start, duration: dur, fadeF: 1 }));
    const box = inset(px, 0.08);
    const label = sl.label ? { ...box, y: box.y + box.h * 0.72, h: box.h * 0.26 } : undefined;
    const fig = sl.label ? { ...box, h: box.h * 0.7 } : box;
    out.push(...centeredTextNodes(sl.text ?? "", start, dur, fig, palette.accent, big, Math.round(big * 0.5), 800, "", "Screen · figure"));
    if (label) out.push(...centeredTextNodes(sl.label!.toUpperCase(), start, dur, label, paper, Math.round(px.h * 0.1), Math.round(px.h * 0.07), 700, "", "Screen · label"));
  } else {
    // quote / text / idle title: ink on paper, like a projected slide.
    out.push(rectNode({ name: "Screen · slide", x: px.x, y: px.y, w: px.w, h: px.h, fill: paper, opacity: 1, start, duration: dur, fadeF: 1 }));
    const raw = sl.kind === "quote" ? `“${(sl.text ?? "").replace(/^["“]|["”]$/g, "")}”` : (sl.text ?? title).toUpperCase();
    const fs = Math.round(px.h * (sl.kind === "quote" ? 0.15 : 0.13));
    out.push(...centeredTextNodes(raw, start, dur, inset(px, 0.1), ink, fs, Math.round(fs * 0.55), sl.kind === "quote" ? 700 : 800, "",
      sl.kind === "quote" ? "Screen · quote" : "Screen · title"));
  }
  if (sl.stamp && (sl.kind === "image" || sl.kind === "compare")) {
    const fs = Math.round(px.h * 0.16);
    const w = measureText(sl.stamp, fs, 800);
    const padX = Math.round(fs * 0.35);
    out.push(rectNode({ name: "Screen · date stamp bg", x: px.x + px.w * 0.03, y: px.y + px.h * 0.05, w: w + padX * 2, h: fs * 1.3,
      radius: 4, fill: dark, opacity: 0.82, start, duration: dur, fadeF: 3 }));
    out.push(textNode({ name: "Screen · date stamp", text: sl.stamp, x: Math.round(px.x + px.w * 0.03 + padX), y: Math.round(px.y + px.h * 0.05 + fs * 0.12),
      fontSize: fs, weight: 800, align: "left", fill: palette.accent, start, duration: dur }));
  }
  return out;
}

/** Hard-cut camera: one key per framing (hold into the next), with a slow
 *  2.5% push inside each shot so a held framing never reads as frozen. */
function cameraChannels(shots: StageShot[], L: HallLayout, hasPresenter: boolean, start: number, end: number, fps: number, W: number, H: number): any[] {
  const pos: any[] = [], scl: any[] = [];
  const m = HALL_MARGIN;
  const at = (f: string, push: number) => {
    const c = framingCamera(f, L, hasPresenter);
    const z = c.z * push;
    // Keep the view inside the drawn (margin-extended) hall.
    const lo = -m + 0.5 / z, hi = 1 + m - 0.5 / z;
    const cx = Math.min(hi, Math.max(lo, c.cx)), cy = Math.min(hi, Math.max(lo, c.cy));
    return { z, x: W / 2 - z * cx * W, y: H / 2 - z * cy * H };
  };
  const list = shots.length ? shots : [{ framing: "wide" as const, in: 0, out: (end - start) / fps * 1000 }];
  let last = -1;
  for (const s of list) {
    const f0 = Math.max(start + ms2f(s.in, fps), last + 1);
    const f1 = Math.min(end - 1, start + ms2f(s.out, fps) - 1);
    if (f1 <= f0) continue;
    const a = at(s.framing, 1), b = at(s.framing, 1.025);
    pos.push({ frame: toFrame(f0), value: { x: a.x, y: a.y, z: 0 }, interp: "linear" as const });
    pos.push({ frame: toFrame(f1), value: { x: b.x, y: b.y, z: 0 }, interp: "hold" as const });
    scl.push({ frame: toFrame(f0), value: { x: a.z, y: a.z }, interp: "linear" as const });
    scl.push({ frame: toFrame(f1), value: { x: b.z, y: b.z }, interp: "hold" as const });
    last = f1;
  }
  if (!pos.length) return [];
  return [
    { id: createId(), path: "transform.position", type: "vec3" as const, keys: pos },
    { id: createId(), path: "transform.scale", type: "vec2" as const, keys: scl },
  ];
}

function captionNodes(caps: StageCaption[], L: HallLayout, start: number, end: number, fps: number, W: number, H: number,
  palette: { accent: ColorOKLCH; fg: ColorOKLCH }, beatId: string): Node[] {
  const out: Node[] = [];
  const base = Math.round(rolePx("keyword", W, H) * (L.landscape ? 0.62 : 0.78));
  const floor = floorPxFor("display", W, H);
  const maxW = W * 0.8;
  for (const [i, c] of caps.entries()) {
    const f0 = start + ms2f(c.in, fps);
    const f1 = Math.min(end, start + ms2f(c.out, fps));
    if (f1 - f0 < 3 || !c.text) continue;
    let fs = base;
    let w = measureText(c.text, fs, 800);
    if (w > maxW) { fs = Math.max(floor, Math.floor((fs * maxW) / w)); w = measureText(c.text, fs, 800); }
    const padX = Math.round(fs * 0.32), padY = Math.round(fs * 0.16);
    const x = Math.round(W / 2 - w / 2), y = Math.round(L.captionY * H - fs / 2);
    const dur = f1 - f0;
    out.push(rectNode({ name: `${beatId} · caption bg ${i + 1}`, x: x - padX, y: y - padY, w: w + padX * 2, h: fs * 1.18 + padY * 2,
      radius: Math.round(fs * 0.18), fill: { l: 0.1, c: 0.01, h: 60 }, opacity: 0.74, start: f0, duration: dur, fadeF: 2 }));
    out.push(textNode({
      name: `${beatId} · caption ${i + 1}`, text: c.text, x, y, fontSize: fs, weight: 800, align: "left",
      fill: c.kind === "number" ? palette.accent : palette.fg, start: f0, duration: dur, tracking: 1,
      scaleKeys: [{ frame: f0, value: { x: 0.9, y: 0.9 } }, { frame: f0 + 4, value: { x: 1, y: 1 } }],
    }));
  }
  return out;
}

/**
 * Children for a lecture-hall beat (the outer beat group is built by
 * scene-import so transitions/grades stay consistent with every beat).
 */
export function lectureHallChildren(opts: {
  beat: SceneBeat & { stage?: StagePlan };
  beatIndex: number;
  start: number;
  duration: number;
  fps: number;
  size: { width: number; height: number };
  palette: { accent: ColorOKLCH; spike: ColorOKLCH; fg: ColorOKLCH };
  brand: string;
  backdropAssetId: string;
  frontAssetId: string;
  media: MediaFactory;
  presenter?: { variant: string; plan: ScenePresenter; voAssetId?: string };
}): Node[] {
  const { beat, start, duration, fps, size, palette } = opts;
  const W = size.width, H = size.height;
  const L = hallLayout(W, H);
  const plan = beat.stage ?? {};
  const end = start + duration;
  const hasPresenter = !!opts.presenter;
  const set: Node[] = [];

  set.push(extendedImage(opts.media, opts.backdropAssetId, start, duration, W, H, "Hall · backdrop"));

  // Screen: the section title until the first slide, then each slide.
  const slides = plan.slides ?? [];
  const firstIn = slides.length ? Math.min(...slides.map((s) => s.in)) : Infinity;
  const titleText = (plan.title ?? beat.keyword ?? "").replace(/\*/g, "").trim();
  if (titleText && firstIn > 0) {
    const f1 = Math.min(end, start + (Number.isFinite(firstIn) ? ms2f(firstIn, fps) : duration));
    if (f1 > start) set.push(...slideNodes({ kind: "text", in: 0, out: 0, text: titleText }, L, start, f1 - start, W, H, palette, opts.media, titleText));
  }
  for (const sl of slides) {
    const f0 = start + ms2f(sl.in, fps);
    const f1 = Math.min(end, start + ms2f(sl.out, fps));
    if (f1 - f0 < 2) continue;
    if ((sl.kind === "image" && !sl.asset_id) || (sl.kind === "compare" && !(sl.asset_id && sl.asset_id_b))) {
      set.push(...slideNodes({ kind: "text", in: 0, out: 0, text: titleText }, L, f0, f1 - f0, W, H, palette, opts.media, titleText));
      continue;
    }
    set.push(...slideNodes(sl, L, f0, f1 - f0, W, H, palette, opts.media, titleText));
  }

  if (opts.presenter) {
    set.push(presenterCharacterNode({
      beat, beatIndex: opts.beatIndex, presenter: opts.presenter.plan, variant: opts.presenter.variant,
      start, duration, fps,
      // hallLayout's scale is already px per character unit for this frame.
      place: { x: L.presenter.x * W, y: L.presenter.y * H, scale: L.presenter.scale, flip: true },
      voAssetId: opts.presenter.voAssetId, enter: false,
    }));
  }
  set.push(extendedImage(opts.media, opts.frontAssetId, start, duration, W, H, "Hall · podium + audience"));

  const camera: Node = {
    id: createId(),
    kind: "group",
    name: `${beat.id ?? `Beat ${opts.beatIndex + 1}`} · hall camera`,
    transform: { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0, y: 0 } },
    opacity: 1,
    blend: "normal",
    time: { start: toFrame(start), duration: toFrame(duration) as Frame },
    origin: "user",
    props: {},
    channels: cameraChannels(plan.shots ?? [], L, hasPresenter, start, end, fps, W, H),
    children: set,
  } as Node;

  const out: Node[] = [camera];
  out.push(...captionNodes(plan.captions ?? [], L, start, end, fps, W, H, palette, beat.id ?? `beat${opts.beatIndex}`));
  if (opts.brand) {
    out.push(textNode({
      name: `${beat.id ?? "beat"} · brand`, text: opts.brand,
      x: Math.round(W * 0.05), y: Math.round(H * (L.landscape ? 0.93 : 0.955)), fontSize: rolePx("brand", W, H), weight: 600, align: "left",
      fill: palette.accent, start, duration, tracking: 3,
    }));
  }
  return out;
}
