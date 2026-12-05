// packages/characters/src/art/body.ts
//
// Static body artwork, in PART-LOCAL coordinates (each part's origin is its
// joint pivot; y points down). Redesigned for SeaBytes — see
// docs/architecture/character-engine.md §Art: presenter proportions (~3.3
// heads), a large readable head, capsule limbs whose round caps sit on the
// joint pivots (so rotating joints never open gaps), flat fills with one
// cel-shade tone per surface, no outlines.
//
// Geometry is built once and cached; colours are applied by role at render
// time so every variant shares the same shapes.

import { PathBuilder, capsulePath, ellipsePath, mirrorX, parseSvgPath, roundRectPath, type Subpath } from "../geometry/path";
import type { HairStyle } from "../variants";

export type Role =
  | "skin" | "skinShade" | "skinDeep" | "blush"
  | "hair" | "hairShade" | "hairHi"
  | "jacket" | "jacketShade" | "jacketHi"
  | "inner" | "innerShade"
  | "pants" | "pantsShade"
  | "shoes" | "sole"
  | "shadow" | "softShadow" | "glasses" | "glassLens";

export interface ArtItem {
  key: string;
  role: Role;
  paths: Subpath[];
  stroke?: { role: Role; width: number };
  noFill?: boolean;
}

const item = (key: string, role: Role, ...paths: Subpath[]): ArtItem => ({ key, role, paths });

// ── Skeleton dimensions (character units) ──────────────────────────────────
export const DIM = {
  pelvisY: -410,          // hip pivot (global)
  waistInHip: { x: 0, y: -30 },
  legInHip: 50,           // |x| of hip joints
  legTopInHip: 25,
  legLen: 340,
  shoulderInTorso: { x: 112, y: -196 },
  neckInTorso: { x: 0, y: -250 },
  upperArmLen: 170,
  forearmLen: 150,
} as const;

// ── Ground shadow (root space) ─────────────────────────────────────────────
export const SHADOW: ArtItem[] = [item("shadow", "shadow", ellipsePath(0, 4, 160, 22))];

// ── Legs + shoes ───────────────────────────────────────────────────────────
export const LEG: ArtItem[] = [
  item("leg", "pants", capsulePath(46, 36, DIM.legLen)),
  // inner-leg cel shade strip
  item("leg.shade", "pantsShade", new PathBuilder().M(-8, 20).C(-30, 120, -26, 260, -22, DIM.legLen - 10).L(-4, DIM.legLen + 6).C(-6, 240, -2, 110, -8, 20).Z().build()[0]),
];

function shoe(): Subpath[] {
  // Front-ish view, toe turned slightly outward (+x). Ankle pivot at (0,0).
  const upper = new PathBuilder()
    .M(-34, -6).C(-40, 14, -36, 34, -14, 40).C(12, 46, 52, 44, 66, 30)
    .C(74, 20, 62, 2, 40, -4).C(18, -10, -14, -16, -34, -6).Z().build()[0];
  const sole = new PathBuilder()
    .M(-36, 28).C(-32, 42, -10, 50, 14, 50).C(40, 50, 62, 44, 70, 30)
    .C(66, 40, 44, 44, 14, 44).C(-8, 44, -30, 40, -36, 28).Z().build()[0];
  return [upper, sole];
}
const [SHOE_UPPER, SHOE_SOLE] = shoe();
export const FOOT_R: ArtItem[] = [item("shoe", "shoes", SHOE_UPPER), item("sole", "sole", SHOE_SOLE)];
export const FOOT_L: ArtItem[] = [item("shoe", "shoes", mirrorX(SHOE_UPPER)), item("sole", "sole", mirrorX(SHOE_SOLE))];

// ── Hip (pants top; the jacket hem overlaps it) ───────────────────────────
export const HIP: ArtItem[] = [
  item("hip", "pants", new PathBuilder()
    .M(-104, -44).L(104, -44).C(112, -6, 108, 36, 94, 66).C(60, 78, -60, 78, -94, 66).C(-108, 36, -112, -6, -104, -44).Z().build()[0]),
];

// ── Torso (waist pivot at 0,0; shoulders ~y-200; neck base y-250) ──────────
const JACKET = new PathBuilder()
  .M(-40, -236)
  .C(-74, -234, -112, -226, -130, -204)
  .C(-146, -184, -142, -150, -132, -122)
  .C(-120, -82, -112, -28, -114, 36)
  .C(-60, 50, 60, 50, 114, 36)
  .C(112, -28, 120, -82, 132, -122)
  .C(142, -150, 146, -184, 130, -204)
  .C(112, -226, 74, -234, 40, -236)
  .Z().build()[0];

export const TORSO: ArtItem[] = [
  // neck sits behind the collar; the head's chin covers its top
  item("neck", "skin", roundRectPath(-32, -330, 64, 130, 26)),
  // shade cast by the jaw onto the neck (the head is drawn over its top)
  item("neck.shade", "skinShade", new PathBuilder().M(-32, -292).C(-12, -262, 12, -262, 32, -292).L(32, -270).C(12, -250, -12, -250, -32, -270).Z().build()[0]),
  item("jacket", "jacket", JACKET),
  // side shading for form (screen-left side away from the key light)
  item("jacket.shade", "jacketShade", new PathBuilder()
    .M(-130, -190).C(-142, -160, -136, -128, -126, -98).C(-116, -56, -110, -10, -112, 34)
    .C(-100, 38, -92, 40, -86, 40).C(-90, -10, -98, -70, -106, -116).C(-114, -150, -118, -176, -130, -190).Z().build()[0]),
  // shirt V between the lapels
  item("inner", "inner", new PathBuilder().M(-40, -236).C(-26, -190, -12, -150, 0, -104).C(12, -150, 26, -190, 40, -236).C(14, -244, -14, -244, -40, -236).Z().build()[0]),
  item("inner.shade", "innerShade", new PathBuilder().M(-34, -234).C(-12, -222, 12, -222, 34, -234).C(14, -240, -14, -240, -34, -234).Z().build()[0]),
  // collar points
  item("collar.l", "inner", new PathBuilder().M(-40, -238).C(-46, -220, -44, -204, -36, -190).L(-14, -214).C(-22, -224, -30, -232, -40, -238).Z().build()[0]),
  item("collar.r", "inner", new PathBuilder().M(40, -238).C(46, -220, 44, -204, 36, -190).L(14, -214).C(22, -224, 30, -232, 40, -238).Z().build()[0]),
  // lapels (jacket shade along the V edges)
  item("lapel.l", "jacketShade", new PathBuilder().M(-44, -232).C(-30, -186, -14, -140, -2, -100).L(-16, -110).C(-30, -150, -46, -186, -60, -226).Z().build()[0]),
  item("lapel.r", "jacketShade", new PathBuilder().M(44, -232).C(30, -186, 14, -140, 2, -100).L(16, -110).C(30, -150, 46, -186, 60, -226).Z().build()[0]),
  item("button", "jacketShade", ellipsePath(0, -74, 7, 7)),
  item("pocket", "jacketShade", roundRectPath(52, -150, 44, 7, 3.5)),
];

// ── Arms (shoulder pivot at 0,0 pointing down +y) ─────────────────────────
export const UPPER_ARM: ArtItem[] = [
  item("upper", "jacket", capsulePath(38, 31, DIM.upperArmLen)),
];
export const UPPER_ARM_SHADE_R: ArtItem[] = [
  item("upper.shade", "jacketShade", new PathBuilder().M(-34, 30).C(-38, 80, -34, 130, -28, DIM.upperArmLen).L(-16, DIM.upperArmLen + 4).C(-22, 120, -24, 70, -22, 28).Z().build()[0]),
];
export const FOREARM: ArtItem[] = [
  item("fore", "jacket", capsulePath(31, 26, DIM.forearmLen - 18)),
  item("cuff", "inner", roundRectPath(-25, DIM.forearmLen - 30, 50, 22, 9)),
];

// ── Hands (wrist pivot at 0,0, fingers toward +y). Authored for the RIGHT
//    hand (thumb on the body side, -x); the left hand is the mirror. ──────
const HAND_RELAXED = parseSvgPath(
  "M-23 -2 C-31 10 -33 30 -31 48 C-29 66 -16 80 2 80 C19 80 29 68 29 50 C29 32 27 12 22 -2 Z",
)[0];
const THUMB_RELAXED = parseSvgPath("M-22 10 C-38 14 -48 32 -42 46 C-38 56 -28 54 -25 44 C-24 36 -22 26 -18 20 Z")[0];
const FIST = parseSvgPath("M-24 -2 C-31 12 -32 36 -24 50 C-14 62 12 62 23 50 C30 38 29 14 22 -2 Z")[0];
const INDEX = capsulePath(10.5, 9, 52);
const THUMB_TUCK = parseSvgPath("M-23 18 C-34 24 -34 40 -24 44 C-14 46 -6 40 -8 32 C-10 26 -16 20 -23 18 Z")[0];
const PALM_OPEN = parseSvgPath("M-26 -2 C-34 14 -34 34 -28 46 C-20 56 18 58 26 46 C32 34 30 14 24 -2 Z")[0];

function finger(x: number, y: number, len: number, angle: number, r = 9): Subpath {
  // capsule rotated by `angle` degrees about (x, y)
  const c = Math.cos((angle * Math.PI) / 180), s = Math.sin((angle * Math.PI) / 180);
  const sp = capsulePath(r, r * 0.9, len);
  const t = (p: { x: number; y: number }) => ({ x: x + p.x * c - p.y * s, y: y + p.x * s + p.y * c });
  return { start: t(sp.start), closed: true, segs: sp.segs.map((g) => ({ c1: t(g.c1), c2: t(g.c2), p: t(g.p), ...(g.straight ? { straight: true } : {}) })) };
}

function fingerGaps(): Subpath[] {
  return [-10, 3, 15].map((x) => ellipsePath(x, 68, 2.2, 10));
}

export type HandPose = 0 | 1 | 2;

export function handArt(pose: HandPose, side: "l" | "r"): ArtItem[] {
  const m = (sp: Subpath) => (side === "l" ? mirrorX(sp) : sp);
  let items: ArtItem[];
  if (pose === 1) {
    items = [
      item("hand", "skin", m(FIST)),
      item("hand.index", "skin", m({ ...INDEX, start: { x: INDEX.start.x + 10, y: INDEX.start.y + 42 }, segs: INDEX.segs.map((g) => ({ ...g, c1: { x: g.c1.x + 10, y: g.c1.y + 42 }, c2: { x: g.c2.x + 10, y: g.c2.y + 42 }, p: { x: g.p.x + 10, y: g.p.y + 42 } })) })),
      item("hand.thumb", "skinShade", m(THUMB_TUCK)),
    ];
  } else if (pose === 2) {
    items = [
      item("hand.f1", "skin", m(finger(-18, 40, 34, 14))),
      item("hand.f2", "skin", m(finger(-5, 44, 40, 4))),
      item("hand.f3", "skin", m(finger(9, 44, 38, -6))),
      item("hand.f4", "skin", m(finger(21, 38, 30, -16, 8))),
      item("hand", "skin", m(PALM_OPEN)),
      item("hand.thumb", "skin", m(finger(-24, 14, 34, 52))),
      item("hand.crease", "skinShade", m(parseSvgPath("M-12 22 C-6 30 6 32 14 26 C6 30 -4 30 -12 22 Z")[0])),
    ];
  } else {
    items = [
      item("hand", "skin", m(HAND_RELAXED)),
      ...fingerGaps().map((g, i) => item(`hand.gap${i}`, "skinShade", m(g))),
      item("hand.thumb", "skin", m(THUMB_RELAXED)),
    ];
  }
  return items;
}

// ── Hair (head space: neck base at 0,0, face centre ~(0,-170)) ────────────
export interface HairArt { back: ArtItem[]; front: ArtItem[] }

export function hairArt(style: HairStyle): HairArt {
  switch (style) {
    case "bob":
      return {
        back: [item("hair.back", "hair", new PathBuilder()
          .M(-146, -60).C(-160, -170, -150, -300, -60, -330).C(-20, -342, 20, -342, 60, -330)
          .C(150, -300, 160, -170, 146, -60).C(120, -50, 104, -60, 96, -80).L(-96, -80).C(-104, -60, -120, -50, -146, -60).Z().build()[0])],
        front: [
          item("hair.fringe", "hair", new PathBuilder()
            .M(-128, -190).C(-132, -270, -80, -322, 0, -324).C(80, -322, 132, -270, 128, -190)
            .C(116, -214, 106, -228, 92, -236).C(60, -242, 30, -238, 4, -244).C(-24, -250, -60, -246, -96, -232)
            .C(-110, -220, -120, -206, -128, -190).Z().build()[0]),
          item("hair.hi", "hairHi", new PathBuilder().M(-70, -300).C(-40, -316, 10, -318, 50, -306).C(14, -308, -30, -306, -70, -300).Z().build()[0]),
        ],
      };
    case "curly": {
      const puffs = [[-118, -236, 44], [-84, -296, 50], [-30, -326, 52], [30, -326, 52], [84, -296, 50], [118, -236, 44], [-132, -170, 34], [132, -170, 34]];
      return {
        back: puffs.map(([x, y, r], i) => item(`hair.puff${i}`, "hair", ellipsePath(x, y, r, r * 0.92))),
        front: [
          ...[[-64, -268, 30], [-20, -282, 32], [26, -280, 31], [70, -262, 28], [-104, -232, 24], [106, -230, 24]]
            .map(([x, y, r], i) => item(`hair.curl${i}`, "hair", ellipsePath(x, y, r, r * 0.9))),
          ...[[-20, -296, 10], [34, -294, 9], [-70, -282, 9]].map(([x, y, r], i) => item(`hair.curlhi${i}`, "hairHi", ellipsePath(x, y, r, r * 0.6))),
        ],
      };
    }
    case "buzz":
      return {
        back: [item("hair.back", "hair", ellipsePath(0, -214, 130, 112))],
        front: [item("hair.cap", "hair", new PathBuilder()
          .M(-124, -196).C(-126, -276, -74, -318, 0, -320).C(74, -318, 126, -276, 124, -196)
          .C(112, -224, 92, -246, 60, -254).C(20, -262, -20, -262, -60, -254).C(-92, -246, -112, -224, -124, -196).Z().build()[0])],
      };
    case "short":
    default:
      return {
        back: [item("hair.back", "hair", ellipsePath(0, -210, 136, 124))],
        front: [
          item("hair.fringe", "hair", new PathBuilder()
            .M(-126, -198).C(-130, -268, -82, -326, -4, -330).C(74, -332, 128, -290, 128, -206)
            .C(118, -236, 92, -254, 56, -254).C(16, -254, -16, -264, -36, -282)
            .C(-52, -258, -84, -240, -104, -222).C(-114, -212, -120, -204, -126, -198).Z().build()[0]),
          item("hair.hi", "hairHi", new PathBuilder().M(-58, -306).C(-20, -322, 30, -322, 70, -304).C(30, -312, -16, -312, -58, -306).Z().build()[0]),
        ],
      };
  }
}

// ── Head base (face silhouette, ears, nose, glasses) ───────────────────────
export const FACE_SHAPE = new PathBuilder()
  .M(0, -302)
  .C(72, -302, 122, -264, 123, -196)
  .C(124, -140, 112, -94, 84, -62)
  .C(60, -38, 32, -30, 0, -30)
  .C(-32, -30, -60, -38, -84, -62)
  .C(-112, -94, -124, -140, -123, -196)
  .C(-122, -264, -72, -302, 0, -302)
  .Z().build()[0];

export const HEAD_BACK: ArtItem[] = [
  item("ear.l", "skin", ellipsePath(-121, -168, 21, 31)),
  item("ear.r", "skin", ellipsePath(121, -168, 21, 31)),
  item("ear.l.in", "skinShade", ellipsePath(-129, -166, 8, 17)),
  item("ear.r.in", "skinShade", ellipsePath(129, -166, 8, 17)),
];

export const HEAD_FACE: ArtItem[] = [
  item("face", "skin", FACE_SHAPE),
  // soft jaw shade on the away side
  item("face.shade", "skinShade", new PathBuilder()
    .M(-121, -150).C(-118, -106, -100, -72, -70, -48).C(-54, -38, -36, -32, -18, -31)
    .C(-56, -44, -86, -78, -100, -120).C(-106, -140, -112, -150, -121, -150).Z().build()[0]),
  item("nose", "skinDeep", new PathBuilder().M(-11, -126).C(-8, -116, 8, -116, 12, -126).C(6, -121, -6, -121, -11, -126).Z().build()[0]),
  item("nose.hi", "skinShade", ellipsePath(2, -138, 8, 11)),
];

export const GLASSES: ArtItem[] = [
  { key: "glasses.lens.l", role: "glassLens", paths: [roundRectPath(-90, -206, 78, 64, 24)], stroke: { role: "glasses", width: 7 } },
  { key: "glasses.lens.r", role: "glassLens", paths: [roundRectPath(12, -206, 78, 64, 24)], stroke: { role: "glasses", width: 7 } },
  item("glasses.bridge", "glasses", new PathBuilder().M(-14, -186).C(-6, -194, 6, -194, 14, -186).L(14, -180).C(6, -187, -6, -187, -14, -180).Z().build()[0]),
];
