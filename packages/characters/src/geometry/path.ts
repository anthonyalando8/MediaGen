// packages/characters/src/geometry/path.ts
//
// Vector geometry for character art, converted to the renderer's native
// shape format (contract ShapeGeom "polygon": cubic-Bezier anchors with
// RELATIVE in/out handles, one subpath per shape). Art is authored either
// with the PathBuilder below or as SVG path data (`parseSvgPath`), cached in
// part-local space, and transformed per frame by the rig.

export interface Pt { x: number; y: number }

/** One cubic segment from the previous point to `p` (straight when c1/c2 sit on the endpoints). */
export interface Seg { c1: Pt; c2: Pt; p: Pt; straight?: boolean }

export interface Subpath { start: Pt; segs: Seg[]; closed: boolean }

/** Contract polygon anchor (handles are offsets from `point`). */
export interface Anchor { point: Pt; inHandle?: Pt; outHandle?: Pt }

/** 2D affine matrix [a, b, c, d, e, f]: x' = a*x + c*y + e, y' = b*x + d*y + f. */
export type Affine = [number, number, number, number, number, number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

export function multiply(m: Affine, n: Affine): Affine {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function translate(x: number, y: number): Affine { return [1, 0, 0, 1, x, y]; }
export function scale(sx: number, sy: number = sx): Affine { return [sx, 0, 0, sy, 0, 0]; }
/** Clockwise on screen (y down) for positive degrees — the CSS/SVG convention MediaGen's presets use. */
export function rotate(deg: number): Affine {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  return [c, s, -s, c, 0, 0];
}

export function apply(m: Affine, p: Pt): Pt {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}
function applyLinear(m: Affine, v: Pt): Pt {
  return { x: m[0] * v.x + m[2] * v.y, y: m[1] * v.x + m[3] * v.y };
}

const near = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

/** Subpath -> contract anchors (a closing segment is emitted as the wrap-around edge). */
export function toAnchors(sp: Subpath): Anchor[] {
  const anchors: Anchor[] = [{ point: sp.start }];
  sp.segs.forEach((seg, i) => {
    const from = anchors[anchors.length - 1];
    const isClosingEdge = sp.closed && i === sp.segs.length - 1 && near(seg.p, sp.start);
    if (!seg.straight) from.outHandle = { x: seg.c1.x - from.point.x, y: seg.c1.y - from.point.y };
    if (isClosingEdge) {
      if (!seg.straight) anchors[0].inHandle = { x: seg.c2.x - sp.start.x, y: seg.c2.y - sp.start.y };
      return;
    }
    const to: Anchor = { point: seg.p };
    if (!seg.straight) to.inHandle = { x: seg.c2.x - seg.p.x, y: seg.c2.y - seg.p.y };
    anchors.push(to);
  });
  return anchors;
}

/** Transform anchors by an affine (handles by its linear part). */
export function transformAnchors(m: Affine, anchors: readonly Anchor[]): Anchor[] {
  return anchors.map((a) => ({
    point: apply(m, a.point),
    ...(a.inHandle ? { inHandle: applyLinear(m, a.inHandle) } : {}),
    ...(a.outHandle ? { outHandle: applyLinear(m, a.outHandle) } : {}),
  }));
}

/** Polyline (no handles) -> anchors; used for procedurally sampled shapes (eyes, mouth). */
export function polyAnchors(points: readonly Pt[]): Anchor[] {
  return points.map((p) => ({ point: { x: p.x, y: p.y } }));
}

// ── Builder ────────────────────────────────────────────────────────────────

export class PathBuilder {
  private subs: Subpath[] = [];
  private cur: Subpath | null = null;
  private pos: Pt = { x: 0, y: 0 };

  M(x: number, y: number): this {
    this.cur = { start: { x, y }, segs: [], closed: false };
    this.subs.push(this.cur);
    this.pos = { x, y };
    return this;
  }
  L(x: number, y: number): this {
    this.need().segs.push({ c1: this.pos, c2: { x, y }, p: { x, y }, straight: true });
    this.pos = { x, y };
    return this;
  }
  C(x1: number, y1: number, x2: number, y2: number, x: number, y: number): this {
    this.need().segs.push({ c1: { x: x1, y: y1 }, c2: { x: x2, y: y2 }, p: { x, y } });
    this.pos = { x, y };
    return this;
  }
  Q(x1: number, y1: number, x: number, y: number): this {
    const p0 = this.pos;
    return this.C(p0.x + (2 / 3) * (x1 - p0.x), p0.y + (2 / 3) * (y1 - p0.y), x + (2 / 3) * (x1 - x), y + (2 / 3) * (y1 - y), x, y);
  }
  Z(): this {
    const sp = this.need();
    if (!near(this.pos, sp.start)) this.L(sp.start.x, sp.start.y);
    sp.closed = true;
    this.pos = sp.start;
    return this;
  }
  build(): Subpath[] { return this.subs; }
  private need(): Subpath {
    if (!this.cur) throw new Error("path: drawing command before M");
    return this.cur;
  }
}

// ── SVG path data ──────────────────────────────────────────────────────────

const ARG_COUNT: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 };

/**
 * Parses SVG path data (M L H V C S Q T Z, absolute and relative). Arcs (A)
 * are rejected: character art is authored without them so every edge maps
 * exactly onto a cubic. Throws on malformed input.
 */
export function parseSvgPath(d: string): Subpath[] {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  const b = new PathBuilder();
  let i = 0;
  let cmd = "";
  let cur: Pt = { x: 0, y: 0 };
  let start: Pt = { x: 0, y: 0 };
  let lastCubic: Pt | null = null;
  let lastQuad: Pt | null = null;
  const num = () => {
    const t = tokens[i++];
    const v = Number(t);
    if (t === undefined || Number.isNaN(v)) throw new Error(`svg path: expected number near token ${i} in "${d.slice(0, 40)}"`);
    return v;
  };
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
    else if (!cmd) throw new Error("svg path: missing command");
    const up = cmd.toUpperCase();
    if (!(up in ARG_COUNT)) throw new Error(`svg path: unsupported command "${cmd}"`);
    const rel = cmd !== up;
    const ox = rel ? cur.x : 0, oy = rel ? cur.y : 0;
    switch (up) {
      case "M": {
        const x = num() + ox, y = num() + oy;
        b.M(x, y); cur = start = { x, y };
        cmd = rel ? "l" : "L"; // implicit lineto for following pairs
        lastCubic = lastQuad = null;
        break;
      }
      case "L": { const x = num() + ox, y = num() + oy; b.L(x, y); cur = { x, y }; lastCubic = lastQuad = null; break; }
      case "H": { const x = num() + ox; b.L(x, cur.y); cur = { x, y: cur.y }; lastCubic = lastQuad = null; break; }
      case "V": { const y = num() + oy; b.L(cur.x, y); cur = { x: cur.x, y }; lastCubic = lastQuad = null; break; }
      case "C": {
        const x1 = num() + ox, y1 = num() + oy, x2 = num() + ox, y2 = num() + oy, x = num() + ox, y = num() + oy;
        b.C(x1, y1, x2, y2, x, y); lastCubic = { x: x2, y: y2 }; lastQuad = null; cur = { x, y };
        break;
      }
      case "S": {
        const r1 = lastCubic ? { x: 2 * cur.x - lastCubic.x, y: 2 * cur.y - lastCubic.y } : cur;
        const x2 = num() + ox, y2 = num() + oy, x = num() + ox, y = num() + oy;
        b.C(r1.x, r1.y, x2, y2, x, y); lastCubic = { x: x2, y: y2 }; lastQuad = null; cur = { x, y };
        break;
      }
      case "Q": {
        const x1 = num() + ox, y1 = num() + oy, x = num() + ox, y = num() + oy;
        b.Q(x1, y1, x, y); lastQuad = { x: x1, y: y1 }; lastCubic = null; cur = { x, y };
        break;
      }
      case "T": {
        const q: Pt = lastQuad ? { x: 2 * cur.x - lastQuad.x, y: 2 * cur.y - lastQuad.y } : cur;
        const x = num() + ox, y = num() + oy;
        b.Q(q.x, q.y, x, y); lastQuad = q; lastCubic = null; cur = { x, y };
        break;
      }
      case "Z": b.Z(); cur = start; lastCubic = lastQuad = null; break;
    }
  }
  return b.build();
}

// ── Primitive generators (all closed, cubic-exact where possible) ─────────

const K = 0.5522847498; // circle quarter-arc handle ratio

export function ellipsePath(cx: number, cy: number, rx: number, ry: number): Subpath {
  return new PathBuilder()
    .M(cx, cy - ry)
    .C(cx + K * rx, cy - ry, cx + rx, cy - K * ry, cx + rx, cy)
    .C(cx + rx, cy + K * ry, cx + K * rx, cy + ry, cx, cy + ry)
    .C(cx - K * rx, cy + ry, cx - rx, cy + K * ry, cx - rx, cy)
    .C(cx - rx, cy - K * ry, cx - K * rx, cy - ry, cx, cy - ry)
    .Z().build()[0];
}

/**
 * Tapered capsule along +y from (0,0) radius r1 to (0,len) radius r2, with
 * round caps — the limb primitive. Round caps centred on the joint pivots
 * are what keep segments visually connected at any joint angle.
 */
export function capsulePath(r1: number, r2: number, len: number): Subpath {
  // Tangent angle for unequal radii (external tangents of two circles).
  const a = Math.asin(Math.max(-1, Math.min(1, (r1 - r2) / len)));
  const ca = Math.cos(a), sa = Math.sin(a);
  // Tangent points (right side x>0, left side x<0).
  const t1r = { x: r1 * ca, y: r1 * sa }, t2r = { x: r2 * ca, y: len + r2 * sa };
  const b = new PathBuilder().M(-t1r.x, t1r.y).L(-t2r.x, t2r.y);
  // Bottom cap: arc from left tangent around the bottom to the right tangent.
  arcTo(b, 0, len, r2, Math.PI - a, a, true);
  b.L(t1r.x, t1r.y);
  // Top cap: from right tangent around the top back to the left tangent.
  arcTo(b, 0, 0, r1, a, Math.PI - a, true);
  return b.Z().build()[0];
}

/** Appends a circular arc (center c, radius r) from angle a0 to a1 (radians, y-down), split into <=90deg cubics. */
function arcTo(b: PathBuilder, cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): void {
  // y-down angles: x = cx + r cos(t), y = cy + r sin(t). "ccw" here walks t downward.
  let sweep = a1 - a0;
  if (ccw && sweep > 0) sweep -= 2 * Math.PI;
  if (!ccw && sweep < 0) sweep += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
  const step = sweep / n;
  const h = (4 / 3) * Math.tan(step / 4);
  let t = a0;
  for (let k = 0; k < n; k++) {
    const t2 = t + step;
    const p0 = { x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) };
    const p3 = { x: cx + r * Math.cos(t2), y: cy + r * Math.sin(t2) };
    b.C(p0.x - h * r * Math.sin(t), p0.y + h * r * Math.cos(t), p3.x + h * r * Math.sin(t2), p3.y - h * r * Math.cos(t2), p3.x, p3.y);
    t = t2;
  }
}

export function roundRectPath(x: number, y: number, w: number, h: number, r: number): Subpath {
  const k = r * (1 - K);
  return new PathBuilder()
    .M(x + r, y).L(x + w - r, y).C(x + w - k, y, x + w, y + k, x + w, y + r)
    .L(x + w, y + h - r).C(x + w, y + h - k, x + w - k, y + h, x + w - r, y + h)
    .L(x + r, y + h).C(x + k, y + h, x, y + h - k, x, y + h - r)
    .L(x, y + r).C(x, y + k, x + k, y, x + r, y)
    .Z().build()[0];
}

/** Mirror a subpath across the vertical axis x = 0. */
export function mirrorX(sp: Subpath): Subpath {
  const f = (p: Pt) => ({ x: -p.x, y: p.y });
  return { start: f(sp.start), closed: sp.closed, segs: sp.segs.map((s) => ({ c1: f(s.c1), c2: f(s.c2), p: f(s.p), ...(s.straight ? { straight: true } : {}) })) };
}

/** Axis-aligned bounds of a subpath's anchors and control points (conservative). */
export function bounds(sps: readonly Subpath[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (p: Pt) => { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); };
  for (const sp of sps) { add(sp.start); for (const s of sp.segs) { add(s.c1); add(s.c2); add(s.p); } }
  return { minX, minY, maxX, maxY };
}
