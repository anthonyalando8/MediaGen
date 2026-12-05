// packages/characters/src/art/face.ts
//
// Procedural facial features (head space; neck base at 0,0). Unlike MediaGen,
// which swapped/scaled fixed SVG mouth paths, the mouth and eyes here are
// PARAMETRIC: every viseme and expression is a point in one parameter space,
// so speech can blend between shapes frame-by-frame (co-articulation) and an
// expression keeps flavouring the mouth while it talks.
//
// Shapes inside the eye/mouth openings (iris, teeth, tongue) are clamped into
// the opening's lid/lip curves, giving clean "clipped" features without
// render-to-texture masks.

import { ellipsePath, polyAnchors, type Anchor, type Pt, type Subpath } from "../geometry/path";

export interface FeatureShape {
  key: string;
  role: "sclera" | "iris" | "pupil" | "eyeShine" | "lash" | "brow" | "mouthIn" | "teeth" | "tongue" | "lip" | "lipLine" | "blush";
  anchors?: Anchor[];
  path?: Subpath;
}

// ── Layout ─────────────────────────────────────────────────────────────────
export const FACE = {
  eyeX: 48, eyeY: -172, eyeRX: 26, eyeRY: 31,
  browX: 50, browY: -230, browHalf: 31,
  mouthY: -88, mouthW: 90, mouthMaxH: 62,
  blushX: 80, blushY: -118,
} as const;

const N = 28;

// ── Eyes ───────────────────────────────────────────────────────────────────

export interface EyeParams {
  open: number;      // 0 closed .. 1 normal .. >1 wide
  dy: number;        // vertical offset
  lidLower: number;  // 0..1 smiling lower lid (crescent "happy eyes")
  lookX: number;     // -1..1
  lookY: number;     // -1..1
}

export function eye(side: "l" | "r", p: EyeParams): FeatureShape[] {
  const cx = side === "l" ? -FACE.eyeX : FACE.eyeX;
  const cy = FACE.eyeY + p.dy;
  const rx = FACE.eyeRX;
  const open = Math.max(0, Math.min(1.45, p.open));
  const ry = FACE.eyeRY * open;
  const lid = Math.max(0, Math.min(1, p.lidLower));

  const top = (x: number) => {
    const u = (x - cx) / rx;
    return cy - ry * Math.sqrt(Math.max(0, 1 - u * u));
  };
  const bottom = (x: number) => {
    const u = (x - cx) / rx;
    const w = Math.max(0, 1 - u * u);
    const b = cy + ry * Math.sqrt(w) - lid * ry * 1.55 * Math.pow(w, 0.7);
    return Math.max(b, top(x) + 2.4);
  };

  // Closed or nearly closed: a lash arc (curved down for a blink, up for a smile).
  if (ry < 4 || lid > 0.92) {
    const sag = lid > 0.5 ? -7 : 5;
    return [{ key: `eye.${side}.closed`, role: "lash", anchors: arcBand(cx, cy, rx * 1.02, sag, 5.5) }];
  }

  const xs = Array.from({ length: N + 1 }, (_, i) => cx - rx + (2 * rx * i) / N);
  const outline: Pt[] = [...xs.map((x) => ({ x, y: top(x) })), ...xs.slice().reverse().map((x) => ({ x, y: bottom(x) }))];
  const clamp = (pt: Pt): Pt => {
    const x = Math.max(cx - rx + 0.5, Math.min(cx + rx - 0.5, pt.x));
    return { x, y: Math.max(top(x), Math.min(bottom(x), pt.y)) };
  };
  const circle = (ox: number, oy: number, r: number, n = 24) =>
    Array.from({ length: n }, (_, i) => clamp({ x: ox + r * Math.cos((2 * Math.PI * i) / n), y: oy + r * Math.sin((2 * Math.PI * i) / n) }));

  const ix = cx + Math.max(-1, Math.min(1, p.lookX)) * 8;
  const iy = cy + Math.max(-1, Math.min(1, p.lookY)) * 6 + 2;
  const shapes: FeatureShape[] = [
    { key: `eye.${side}.sclera`, role: "sclera", anchors: polyAnchors(outline) },
    { key: `eye.${side}.iris`, role: "iris", anchors: polyAnchors(circle(ix, iy, 18.5)) },
    { key: `eye.${side}.pupil`, role: "pupil", anchors: polyAnchors(circle(ix, iy, 9.5, 18)) },
  ];
  const shine = { x: ix + 6, y: iy - 7 };
  if (shine.y > top(shine.x) + 3 && shine.y < bottom(shine.x) - 3) {
    shapes.push({ key: `eye.${side}.shine`, role: "eyeShine", anchors: polyAnchors(circle(shine.x, shine.y, 5, 12)) });
  }
  // Upper lash line following the lid, thicker toward the outer corner.
  const outer = side === "l" ? -1 : 1;
  const lashTop = xs.map((x) => ({ x, y: top(x) - 1 }));
  const lashBottom = xs.slice().reverse().map((x) => {
    const u = (x - cx) / rx;
    const thick = 4.2 + 2.2 * Math.max(0, u * outer);
    return { x, y: top(x) + thick };
  });
  const flick = { x: cx + outer * (rx + 7), y: top(cx + outer * rx) - 5 };
  const lash = outer > 0 ? [...lashTop, flick, ...lashBottom] : [flick, ...lashTop, ...lashBottom];
  shapes.push({ key: `eye.${side}.lash`, role: "lash", anchors: polyAnchors(lash) });
  return shapes;
}

/** A tapered crescent band along an arc (closed eyes, closed mouth line). */
function arcBand(cx: number, cy: number, half: number, sag: number, thick: number): Anchor[] {
  const pts: Pt[] = [];
  const back: Pt[] = [];
  for (let i = 0; i <= N; i++) {
    const u = -1 + (2 * i) / N;
    const y = cy + sag * (1 - u * u);
    const t = thick * (0.35 + 0.65 * (1 - u * u));
    pts.push({ x: cx + u * half, y: y - t / 2 });
    back.unshift({ x: cx + u * half, y: y + t / 2 });
  }
  return polyAnchors([...pts, ...back]);
}

// ── Brows ──────────────────────────────────────────────────────────────────

export interface BrowParams { rot: number; dy: number; sx: number }

/** Tapered arched brow; thick end at the inner (nose-side) corner, like the MediaGen rig. */
export function brow(side: "l" | "r", p: BrowParams): FeatureShape {
  const cx = side === "l" ? -FACE.browX : FACE.browX;
  const cy = FACE.browY + p.dy;
  const inner = side === "l" ? 1 : -1;
  const half = FACE.browHalf * p.sx;
  const r = (p.rot * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  const top: Pt[] = [];
  const bot: Pt[] = [];
  for (let i = 0; i <= N; i++) {
    const u = -1 + (2 * i) / N;          // -1 outer .. 1 inner (in "inner" direction)
    const x = u * half * inner;
    const arch = -6 * (1 - u * u) + 2 * u;
    const thick = 6 + 7.5 * ((u + 1) / 2);
    top.push({ x, y: arch - thick / 2 });
    bot.unshift({ x, y: arch + thick / 2 });
  }
  const pts = [...top, ...bot].map((q) => ({ x: cx + q.x * c - q.y * s, y: cy + q.x * s + q.y * c }));
  return { key: `brow.${side}`, role: "brow", anchors: polyAnchors(pts) };
}

// ── Mouth ──────────────────────────────────────────────────────────────────

export interface MouthParams {
  w: number;       // width multiplier
  open: number;    // 0..1 opening height (of FACE.mouthMaxH)
  smile: number;   // -1 frown .. 1 smile (corner lift)
  round: number;   // 0..1 pucker/round
  teethU: number;  // 0..1 upper teeth visibility
  teethL: number;  // 0..1 lower teeth visibility
  tongue: number;  // 0..1
  press: number;   // 0..1 lips pressed (M/B/P)
  fv: number;      // 0..1 lower lip tucked under upper teeth (F/V)
  skew: number;    // -1..1 asymmetric corner (smirk / thinking)
  dy: number;
}

export const MOUTH_REST: MouthParams = { w: 1, open: 0, smile: 0.15, round: 0, teethU: 0, teethL: 0, tongue: 0, press: 0, fv: 0, skew: 0, dy: 0 };

export function mouth(p: MouthParams): FeatureShape[] {
  const cy = FACE.mouthY + p.dy;
  const round = clamp01(p.round);
  const W = FACE.mouthW * Math.max(0.4, Math.min(1.6, p.w)) * (1 - 0.36 * round);
  const half = W / 2;
  const H = FACE.mouthMaxH * Math.max(0, Math.min(1.15, p.open)) * (1 - 0.12 * round);
  const smile = Math.max(-1, Math.min(1, p.smile));
  const corner = (u: number) => -smile * 13 * u * u + p.skew * 9 * u;
  const pw = 1 - 0.45 * round;
  const bump = (u: number) => Math.pow(Math.max(0, 1 - u * u), pw);
  const us = Array.from({ length: N + 1 }, (_, i) => -1 + (2 * i) / N);

  const shapes: FeatureShape[] = [];
  if (H < 3) {
    // Closed mouth: lips (when pressed) + the mouth line.
    const press = clamp01(p.press);
    if (press > 0.05) {
      const t = 7 + 5 * press;
      const lips = [...us.map((u) => ({ x: u * half * 1.04, y: cy + corner(u) - t * bump(u) * 0.55 })),
        ...us.slice().reverse().map((u) => ({ x: u * half * 1.04, y: cy + corner(u) + t * bump(u) * 0.75 }))];
      shapes.push({ key: "mouth.lips", role: "lip", anchors: polyAnchors(lips) });
    }
    const sag = H * 0.5 + 1.5 - smile * 2;
    const band = us.map((u) => ({ x: u * half, y: cy + corner(u) + sag * (1 - u * u) }));
    const thick = (u: number) => 2.4 + 2.8 * (1 - u * u) + press * 1.5;
    shapes.push({
      key: "mouth.line", role: "lipLine",
      anchors: polyAnchors([...band.map((q, i) => ({ x: q.x, y: q.y - thick(us[i]) / 2 })), ...band.slice().reverse().map((q, i) => ({ x: q.x, y: q.y + thick(us[N - i]) / 2 }))]),
    });
    return shapes;
  }

  const upper = (u: number) => cy + corner(u) - H * 0.3 * bump(u);
  const lower = (u: number) => cy + corner(u) + H * 0.7 * bump(u);
  const xAt = (u: number) => u * half;
  const cavity = [...us.map((u) => ({ x: xAt(u), y: upper(u) })), ...us.slice().reverse().map((u) => ({ x: xAt(u), y: lower(u) }))];
  shapes.push({ key: "mouth.in", role: "mouthIn", anchors: polyAnchors(cavity) });

  const inside = (x: number, y: number) => {
    const u = Math.max(-1, Math.min(1, x / half));
    return Math.max(upper(u) + 0.6, Math.min(lower(u) - 0.6, y));
  };

  if (p.tongue > 0.02) {
    const ty = lower(0) - H * 0.18;
    const trx = half * 0.52, try_ = Math.max(3, H * 0.32 * clamp01(p.tongue) + 4);
    const pts = Array.from({ length: 22 }, (_, i) => {
      const a = (2 * Math.PI * i) / 22;
      const x = trx * Math.cos(a);
      return { x, y: inside(x, ty + try_ * Math.sin(a)) };
    });
    shapes.push({ key: "mouth.tongue", role: "tongue", anchors: polyAnchors(pts) });
  }
  if (p.teethU > 0.02) {
    const th = Math.min(H * 0.55, 6 + 7 * clamp01(p.teethU));
    const span = us.filter((u) => Math.abs(u) <= 0.84);
    const pts = [...span.map((u) => ({ x: xAt(u), y: upper(u) - 0.5 })), ...span.slice().reverse().map((u) => ({ x: xAt(u), y: inside(xAt(u), upper(u) + th * Math.pow(bump(u), 0.3)) }))];
    shapes.push({ key: "mouth.teethU", role: "teeth", anchors: polyAnchors(pts) });
  }
  if (p.teethL > 0.02 && H > 10) {
    const th = Math.min(H * 0.35, 4 + 5 * clamp01(p.teethL));
    const span = us.filter((u) => Math.abs(u) <= 0.7);
    const pts = [...span.map((u) => ({ x: xAt(u), y: inside(xAt(u), lower(u) - th * Math.pow(bump(u), 0.3)) })), ...span.slice().reverse().map((u) => ({ x: xAt(u), y: lower(u) + 0.5 }))];
    shapes.push({ key: "mouth.teethL", role: "teeth", anchors: polyAnchors(pts) });
  }
  // Lips: a defined lower lip (thicker; tucked up over the teeth for F/V) and a thin upper lip.
  const fv = clamp01(p.fv);
  const lipLower = us.filter((u) => Math.abs(u) <= 0.94);
  const lowerLip = [
    ...lipLower.map((u) => ({ x: xAt(u), y: lower(u) - fv * H * 0.55 * bump(u) })),
    ...lipLower.slice().reverse().map((u) => ({ x: xAt(u), y: lower(u) + (5 + 3 * bump(u)) })),
  ];
  shapes.push({ key: "mouth.lipL", role: "lip", anchors: polyAnchors(lowerLip) });
  const upperLip = [
    ...us.map((u) => ({ x: xAt(u) * 1.02, y: upper(u) - 3.2 * bump(u) - 0.8 })),
    ...us.slice().reverse().map((u) => ({ x: xAt(u) * 1.02, y: upper(u) + 0.6 })),
  ];
  shapes.push({ key: "mouth.lipU", role: "lipLine", anchors: polyAnchors(upperLip) });
  return shapes;
}

export function blushShapes(amount: number): FeatureShape[] {
  if (amount <= 0.02) return [];
  return [
    { key: "blush.l", role: "blush", path: ellipsePath(-FACE.blushX, FACE.blushY, 22, 12) },
    { key: "blush.r", role: "blush", path: ellipsePath(FACE.blushX, FACE.blushY, 22, 12) },
  ];
}

function clamp01(v: number): number { return Math.max(0, Math.min(1, v)); }
