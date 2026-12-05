// packages/characters/src/rig.ts
//
// Pose -> drawable shapes. A real forward-kinematics hierarchy
// (root -> hip -> legs/feet, hip -> torso -> arms/hands, torso -> head):
// a forearm inherits its upper arm's rotation, the head rides the torso's
// lean, etc. MediaGen positioned arm segments independently (each segment
// rotated about its own fixed origin), which let joints separate in big
// gestures; its preset values were authored as parent-relative angles, so
// they read correctly — and stay connected — on this hierarchy.
//
// Torso squash (scaleY) is applied to the torso ART only; children ride the
// squashed attachment points without inheriting the scale, so a head never
// gets squashed with the chest.

import type { ColorOKLCH } from "contract";
import { hexToOklch, mix, shade, withAlpha } from "./color";
import {
  type Affine, type Anchor, IDENTITY, multiply, rotate, scale, toAnchors, transformAnchors, translate,
} from "./geometry/path";
import {
  DIM, FOREARM, FOOT_L, FOOT_R, GLASSES, HEAD_BACK, HEAD_FACE, HIP, LEG, SHADOW, TORSO, UPPER_ARM, UPPER_ARM_SHADE_R,
  type ArtItem, type HandPose, type Role, hairArt, handArt,
} from "./art/body";
import { blushShapes, brow, eye, mouth, type FeatureShape, type MouthParams } from "./art/face";
import type { Pose } from "./pose";
import type { Variant } from "./variants";

export interface DrawCmd {
  key: string;
  anchors: Anchor[];
  fill?: ColorOKLCH;
  stroke?: { color: ColorOKLCH; width: number };
}

type Colors = Record<Role | FeatureShape["role"], ColorOKLCH>;

const colorCache = new Map<string, Colors>();

export function variantColors(v: Variant): Colors {
  const hit = colorCache.get(v.id);
  if (hit) return hit;
  const P = v.palette;
  const skin = hexToOklch(P.skin), hair = hexToOklch(P.hair), jacket = hexToOklch(P.jacket);
  const inner = hexToOklch(P.inner), pants = hexToOklch(P.pants), lips = hexToOklch(P.lips);
  const black = hexToOklch("#000000");
  const c: Colors = {
    skin, skinShade: shade(skin, -0.055), skinDeep: shade(skin, -0.13, 1.1), blush: withAlpha(mix(skin, hexToOklch("#E8606A"), 0.75), 0.32),
    hair, hairShade: shade(hair, -0.05), hairHi: shade(hair, 0.1, 0.9),
    jacket, jacketShade: shade(jacket, -0.07), jacketHi: shade(jacket, 0.06),
    inner, innerShade: shade(inner, -0.09),
    pants, pantsShade: shade(pants, -0.045),
    shoes: hexToOklch(P.shoes), sole: hexToOklch("#ECE7DE"),
    shadow: withAlpha(black, 0.2), softShadow: withAlpha(black, 0.14),
    glasses: hexToOklch("#1E1D24"), glassLens: withAlpha(hexToOklch("#FFFFFF"), 0.1),
    sclera: hexToOklch("#FCFBF8"), iris: hexToOklch(P.iris), pupil: hexToOklch("#17110F"), eyeShine: hexToOklch("#FFFFFF"),
    lash: mix(shade(hair, -0.04), hexToOklch("#1C1614"), 0.6), brow: shade(hair, -0.02),
    mouthIn: hexToOklch("#5B2326"), teeth: hexToOklch("#FFFFFF"), tongue: hexToOklch("#D96A73"),
    lip: lips, lipLine: shade(lips, -0.2, 1.1),
  };
  colorCache.set(v.id, c);
  return c;
}

// Cached static art in part-local anchors (geometry is variant independent;
// only hair style and glasses differ by variant).
const anchorCache = new WeakMap<ArtItem, Anchor[][]>();
function itemAnchors(it: ArtItem): Anchor[][] {
  let a = anchorCache.get(it);
  if (!a) { a = it.paths.map(toAnchors); anchorCache.set(it, a); }
  return a;
}
const handCache = new Map<string, ArtItem[]>();
function hand(pose: number, side: "l" | "r"): ArtItem[] {
  const p = (Math.round(pose) === 1 ? 1 : Math.round(pose) === 2 ? 2 : 0) as HandPose;
  const k = `${p}${side}`;
  let h = handCache.get(k);
  if (!h) { h = handArt(p, side); handCache.set(k, h); }
  return h;
}
const hairCache = new Map<string, ReturnType<typeof hairArt>>();
function hair(style: Variant["hair"]) {
  let h = hairCache.get(style);
  if (!h) { h = hairArt(style); hairCache.set(style, h); }
  return h;
}

/** Presenter proportions: a slightly oversized head reads better on a phone screen. */
export const HEAD_SCALE = 1.1;

export interface JointMatrices {
  root: Affine; hip: Affine; torso: Affine; torsoArt: Affine; head: Affine;
  legL: Affine; legR: Affine; footL: Affine; footR: Affine;
  armUL: Affine; armLL: Affine; handL: Affine; armUR: Affine; armLR: Affine; handR: Affine;
}

/** Forward kinematics. Exported for tests (joint continuity) and bounds. */
export function solveJoints(p: Pose): JointMatrices {
  const root = multiply(multiply(translate(p.rootX, p.rootY), rotate(p.rootRot)), scale(p.rootScale));
  const hip = multiply(root, multiply(translate(p.hipX, DIM.pelvisY + p.hipY), rotate(p.hipRot)));
  const legL = multiply(hip, multiply(translate(-DIM.legInHip, DIM.legTopInHip), rotate(p.legL)));
  const legR = multiply(hip, multiply(translate(DIM.legInHip, DIM.legTopInHip), rotate(p.legR)));
  const footL = multiply(legL, multiply(translate(0, DIM.legLen), rotate(p.footL)));
  const footR = multiply(legR, multiply(translate(0, DIM.legLen), rotate(p.footR)));
  const torso = multiply(hip, multiply(translate(DIM.waistInHip.x + p.torsoX, DIM.waistInHip.y + p.torsoY), rotate(p.torsoRot)));
  const sy = p.torsoSY;
  const torsoArt = multiply(torso, scale(1, sy));
  const sh = DIM.shoulderInTorso;
  const armUL = multiply(torso, multiply(translate(-sh.x, sh.y * sy), rotate(p.armUL)));
  const armLL = multiply(armUL, multiply(translate(0, DIM.upperArmLen), rotate(p.armLL)));
  const handL = multiply(armLL, multiply(translate(0, DIM.forearmLen), rotate(p.handL)));
  const armUR = multiply(torso, multiply(translate(sh.x, sh.y * sy), rotate(p.armUR)));
  const armLR = multiply(armUR, multiply(translate(0, DIM.upperArmLen), rotate(p.armLR)));
  const handR = multiply(armLR, multiply(translate(0, DIM.forearmLen), rotate(p.handR)));
  const head = multiply(torso, multiply(multiply(translate(DIM.neckInTorso.x + p.headX, DIM.neckInTorso.y * sy + p.headY), rotate(p.headRot)), scale(HEAD_SCALE)));
  return { root, hip, torso, torsoArt, head, legL, legR, footL, footR, armUL, armLL, handL, armUR, armLR, handR };
}

/**
 * Full draw list for a pose, back to front. `mouthParams` is the final mouth
 * (expression + speech already combined by the caller).
 */
export function drawCharacter(p: Pose, variant: Variant, mouthParams: MouthParams, showShadow = true): DrawCmd[] {
  const C = variantColors(variant);
  const J = solveJoints(p);
  const out: DrawCmd[] = [];
  const art = (m: Affine, items: readonly ArtItem[], prefix: string) => {
    for (const it of items) {
      itemAnchors(it).forEach((a, i) => {
        out.push({
          key: `${prefix}.${it.key}${i ? `.${i}` : ""}`,
          anchors: transformAnchors(m, a),
          ...(it.noFill ? {} : { fill: C[it.role] }),
          ...(it.stroke ? { stroke: { color: C[it.stroke.role], width: it.stroke.width } } : {}),
        });
      });
    }
  };
  const feature = (m: Affine, shapes: readonly FeatureShape[]) => {
    for (const s of shapes) {
      const a = s.anchors ?? (s.path ? toAnchors(s.path) : []);
      out.push({ key: `head.${s.key}`, anchors: transformAnchors(m, a), fill: C[s.role] });
    }
  };

  if (showShadow) {
    art(multiply(translate(p.rootX, 0), scale(p.shadowSX * p.rootScale, 1)), SHADOW, "ground");
  }
  const H = hair(variant.hair);
  art(J.head, H.back, "head");
  // Back (screen-left) arm, behind the torso.
  art(J.armUL, UPPER_ARM, "armL");
  art(J.armLL, FOREARM, "armL");
  art(J.handL, hand(p.handPoseL, "l"), "armL");
  art(J.legL, LEG, "legL");
  art(J.legR, LEG, "legR");
  art(J.footL, FOOT_L, "legL");
  art(J.footR, FOOT_R, "legR");
  art(J.hip, HIP, "hip");
  art(J.torsoArt, TORSO, "torso");
  // Head.
  art(J.head, HEAD_BACK, "head");
  art(J.head, HEAD_FACE, "head");
  const blush = blushShapes(p.blush);
  for (const b of blush) {
    const a = toAnchors(b.path!);
    out.push({ key: `head.${b.key}`, anchors: transformAnchors(J.head, a), fill: withAlpha(C.blush, (C.blush.alpha ?? 0.3) * Math.min(1, p.blush)) });
  }
  const eyeP = (side: "l" | "r") => ({
    open: side === "l" ? p.eyeLOpen : p.eyeROpen,
    dy: side === "l" ? p.eyeLY : p.eyeRY,
    lidLower: p.lidLower, lookX: p.lookX, lookY: p.lookY,
  });
  feature(J.head, eye("l", eyeP("l")));
  feature(J.head, eye("r", eyeP("r")));
  feature(J.head, [brow("l", { rot: p.browLRot, dy: p.browLY, sx: p.browLSX }), brow("r", { rot: p.browRRot, dy: p.browRY, sx: p.browRSX })]);
  feature(J.head, mouth(mouthParams));
  art(J.head, H.front, "head");
  if (variant.glasses) art(J.head, GLASSES, "head");
  // Front (screen-right) arm.
  art(J.armUR, UPPER_ARM, "armR");
  art(J.armUR, UPPER_ARM_SHADE_R, "armR");
  art(J.armLR, FOREARM, "armR");
  art(J.handR, hand(p.handPoseR, "r"), "armR");
  return out;
}

/** Character-space bounds of the rest silhouette (for selection gizmos / framing). */
export const REST_BOUNDS = { x: -200, y: -1085, width: 400, height: 1140 };

export { IDENTITY };
