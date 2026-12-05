// packages/characters/src/pose.ts
//
// The character's animatable parameters. Each one is a numeric node prop
// (`props.<name>`) that SeaBytes channels key — so every pose, gesture,
// expression and blink is ordinary timeline data: scrubbable, editable,
// serialisable, and evaluated identically in preview and export.
//
// Units: rotations in degrees (positive = clockwise on screen, MediaGen's
// convention); body offsets in character units (feet at y=0, head top at
// about y=-1030); face offsets in the same units, applied in head space.

export interface ParamDef {
  label: string;
  rest: number;
  group: "body" | "arms" | "legs" | "face" | "mouth";
  /** Discrete params (hand poses) are keyed with "hold", never interpolated. */
  discrete?: boolean;
  /** Simplification tolerance used when baking keys (value units). */
  tol: number;
}

const rot = (label: string, group: ParamDef["group"]): ParamDef => ({ label, rest: 0, group, tol: 0.15 });
const off = (label: string, group: ParamDef["group"]): ParamDef => ({ label, rest: 0, group, tol: 0.35 });
const unit = (label: string, group: ParamDef["group"], rest = 1, tol = 0.004): ParamDef => ({ label, rest, group, tol });

export const PARAMS = {
  // ── Body (root -> hip -> torso -> head) ──────────────────────────────────
  rootX: off("Body X", "body"),
  rootY: off("Body Y", "body"),
  rootRot: rot("Body rotation", "body"),
  rootScale: unit("Body scale", "body"),
  hipX: off("Hip X", "body"),
  hipY: off("Hip Y", "body"),
  hipRot: rot("Hip rotation", "body"),
  torsoX: off("Torso X", "body"),
  torsoY: off("Torso Y", "body"),
  torsoRot: rot("Torso lean", "body"),
  torsoSY: unit("Torso squash", "body"),
  headX: off("Head X", "body"),
  headY: off("Head Y", "body"),
  headRot: rot("Head tilt", "body"),
  shadowSX: unit("Shadow width", "body"),
  // ── Arms (l = screen-left / behind torso, r = screen-right / in front) ───
  // Rest: arms slightly away from the body with a soft elbow bend (a relaxed
  // presenter stance, not a mannequin). Gesture clips are offsets from this.
  armUL: { ...rot("Left upper arm", "arms"), rest: 7 },
  armLL: { ...rot("Left forearm", "arms"), rest: -12 },
  handL: { ...rot("Left hand", "arms"), rest: -4 },
  armUR: { ...rot("Right upper arm", "arms"), rest: -7 },
  armLR: { ...rot("Right forearm", "arms"), rest: 12 },
  handR: { ...rot("Right hand", "arms"), rest: 4 },
  handPoseL: { label: "Left hand shape (0 relaxed, 1 point, 2 open)", rest: 0, group: "arms", discrete: true, tol: 0 },
  handPoseR: { label: "Right hand shape (0 relaxed, 1 point, 2 open)", rest: 0, group: "arms", discrete: true, tol: 0 },
  // ── Legs ─────────────────────────────────────────────────────────────────
  legL: rot("Left leg", "legs"),
  legR: rot("Right leg", "legs"),
  footL: rot("Left foot", "legs"),
  footR: rot("Right foot", "legs"),
  // ── Face ─────────────────────────────────────────────────────────────────
  browLRot: rot("Left brow angle", "face"),
  browLY: off("Left brow raise", "face"),
  browLSX: unit("Left brow length", "face"),
  browRRot: rot("Right brow angle", "face"),
  browRY: off("Right brow raise", "face"),
  browRSX: unit("Right brow length", "face"),
  eyeLOpen: unit("Left eye open", "face", 1, 0.01),
  eyeROpen: unit("Right eye open", "face", 1, 0.01),
  eyeLY: off("Left eye Y", "face"),
  eyeRY: off("Right eye Y", "face"),
  lidLower: unit("Smiling eyes", "face", 0, 0.01),
  lookX: unit("Look left/right", "face", 0, 0.01),
  lookY: unit("Look up/down", "face", 0, 0.01),
  blush: unit("Blush", "face", 0, 0.01),
  // ── Resting mouth (speech visemes are layered on top by lip-sync) ────────
  mouthW: unit("Mouth width", "mouth"),
  mouthH: unit("Mouth height", "mouth"),
  jaw: unit("Mouth open", "mouth", 0, 0.01),
  smile: unit("Smile", "mouth", 0.15, 0.01),
  mouthRound: unit("Mouth round", "mouth", 0, 0.01),
  teeth: unit("Teeth", "mouth", 0, 0.02),
  mouthSkew: unit("Mouth skew", "mouth", 0, 0.01),
  mouthY: off("Mouth Y", "mouth"),
} satisfies Record<string, ParamDef>;

export type ParamName = keyof typeof PARAMS;
export type Pose = Record<ParamName, number>;

export const PARAM_NAMES = Object.keys(PARAMS) as ParamName[];

export function restPose(): Pose {
  const p = {} as Pose;
  for (const n of PARAM_NAMES) p[n] = PARAMS[n].rest;
  return p;
}

/** Reads a pose from (sampled) node props, defaulting any missing/invalid param to rest. */
export function poseFromProps(props: Record<string, unknown>): Pose {
  const p = {} as Pose;
  for (const n of PARAM_NAMES) {
    const v = props[n];
    p[n] = typeof v === "number" && Number.isFinite(v) ? v : PARAMS[n].rest;
  }
  return p;
}
