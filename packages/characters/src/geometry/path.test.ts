import { describe, expect, it } from "vitest";
import {
  apply, capsulePath, ellipsePath, multiply, parseSvgPath, rotate, toAnchors, transformAnchors, translate,
  type Pt, type Subpath,
} from "./path";

/** Dense samples along every cubic of a subpath (for geometric assertions). */
function samples(sp: Subpath, per = 12): Pt[] {
  const out: Pt[] = [];
  let p0 = sp.start;
  for (const s of sp.segs) {
    for (let k = 0; k <= per; k++) {
      const t = k / per, u = 1 - t;
      out.push({
        x: u * u * u * p0.x + 3 * u * u * t * s.c1.x + 3 * u * t * t * s.c2.x + t * t * t * s.p.x,
        y: u * u * u * p0.y + 3 * u * u * t * s.c1.y + 3 * u * t * t * s.c2.y + t * t * t * s.p.y,
      });
    }
    p0 = s.p;
  }
  return out;
}

describe("parseSvgPath", () => {
  it("parses absolute and relative commands into closed cubic subpaths", () => {
    const [sp] = parseSvgPath("M10 10 L20 10 l0 10 H10 Z");
    expect(sp.closed).toBe(true);
    expect(sp.segs.map((s) => s.p)).toEqual([{ x: 20, y: 10 }, { x: 20, y: 20 }, { x: 10, y: 20 }, { x: 10, y: 10 }]);
  });

  it("converts quadratics and smooth curves exactly onto their endpoints", () => {
    const [sp] = parseSvgPath("M0 0 Q10 -10 20 0 T40 0 C45 5 50 5 55 0 S65 -5 70 0");
    expect(sp.segs.map((s) => s.p.x)).toEqual([20, 40, 55, 70]);
    // T reflects the previous quad control: the curve dips below the axis.
    expect(Math.max(...samples(sp).filter((p) => p.x > 20 && p.x < 40).map((p) => p.y))).toBeGreaterThan(0);
  });

  it("splits multiple subpaths and rejects arcs and garbage", () => {
    expect(parseSvgPath("M0 0 L1 1 Z M5 5 L6 6 Z")).toHaveLength(2);
    expect(() => parseSvgPath("M0 0 A5 5 0 0 1 10 0")).toThrow(/unsupported/);
    expect(() => parseSvgPath("M0 L1 1")).toThrow();
  });
});

describe("toAnchors", () => {
  it("emits relative handles and folds the closing edge into the first anchor", () => {
    const anchors = toAnchors(ellipsePath(0, 0, 10, 5));
    expect(anchors).toHaveLength(4);
    expect(anchors[0].inHandle).toBeDefined();
    expect(anchors[0].outHandle!.x).toBeCloseTo(5.52, 1);
  });

  it("transforms points fully and handles by the linear part only", () => {
    const m = multiply(translate(100, 0), rotate(90));
    const [a] = transformAnchors(m, [{ point: { x: 1, y: 0 }, outHandle: { x: 1, y: 0 } }]);
    expect(a.point.x).toBeCloseTo(100); expect(a.point.y).toBeCloseTo(1);
    expect(a.outHandle!.x).toBeCloseTo(0); expect(a.outHandle!.y).toBeCloseTo(1);
  });
});

describe("capsulePath (limb primitive)", () => {
  it.each([[36, 29, 170], [24, 24, 100], [40, 10, 60]])("r1=%d r2=%d len=%d stays on its capsule outline", (r1, r2, len) => {
    const pts = samples(capsulePath(r1, r2, len));
    const ys = pts.map((p) => p.y), xs = pts.map((p) => p.x);
    expect(Math.min(...ys)).toBeCloseTo(-r1, 0);
    expect(Math.max(...ys)).toBeCloseTo(len + r2, 0);
    expect(Math.max(...xs)).toBeCloseTo(Math.max(r1, r2), 0);
    expect(Math.min(...xs)).toBeCloseTo(-Math.max(r1, r2), 0);
    // Every outline point is within its radius of the axis segment (no bulges/kinks).
    for (const p of pts) {
      const t = Math.max(0, Math.min(1, p.y / len));
      const d = Math.hypot(p.x, p.y - t * len);
      expect(d).toBeLessThanOrEqual(Math.max(r1, r2) + 0.6);
    }
  });

  it("rotating about the top pivot keeps the cap centred on the joint", () => {
    const tip = apply(rotate(-135), { x: 0, y: 170 });
    expect(Math.hypot(tip.x, tip.y)).toBeCloseTo(170);
  });
});
