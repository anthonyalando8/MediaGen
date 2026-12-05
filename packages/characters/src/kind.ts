// packages/characters/src/kind.ts
//
// The "character" NodeKind — a native SeaBytes layer. Everything flows
// through the normal pipeline:
//   node.props (static) ⊕ channels (sampled by the evaluator at `frame`)
//     -> poseFromProps -> FK rig (rig.ts) -> polygon RenderNodes
//   + lip-sync resolved from props.lipsync against ctx.audioTracks.
// No second renderer, runtime or overlay video: preview, scrubbing and MP4
// export all evaluate the same node the same way.
//
// Node-local space: character units with the FEET at the origin (0,0) and
// the head top near y = -1040. Place/scale the character with the node's
// ordinary transform (e.g. position = where the feet stand).

import { z } from "zod";
import type { ChannelSpec, EvalCtx, InspectorField, Node, NodeKind } from "core";
import type { RenderNode } from "contract";
import { scale as scaleM, transformAnchors } from "./geometry/path";
import { MOUTH_REST, type MouthParams } from "./art/face";
import { combineMouth, resolveSpeech } from "./lipsync";
import { PARAMS, PARAM_NAMES, poseFromProps, type Pose } from "./pose";
import { drawCharacter, REST_BOUNDS } from "./rig";
import { DEFAULT_VARIANT, VARIANTS, resolveVariant } from "./variants";

export const CHARACTER_KIND = "character";

/** The pose's resting mouth (expression channels) as rig mouth params. */
export function baseMouth(p: Pose): MouthParams {
  const open = Math.max(0, p.jaw) * Math.max(0.3, p.mouthH);
  return {
    ...MOUTH_REST,
    w: p.mouthW,
    open,
    smile: p.smile,
    round: p.mouthRound,
    teethU: open > 0.05 ? p.teeth : 0,
    teethL: open > 0.2 ? p.teeth * 0.6 : 0,
    tongue: open > 0.3 ? 0.35 : 0,
    skew: p.mouthSkew,
    dy: p.mouthY,
  };
}

const paramProps = Object.fromEntries(PARAM_NAMES.map((n) => [n, z.number().optional()])) as Record<string, z.ZodOptional<z.ZodNumber>>;

export const CharacterPropsSchema = z.object({
  variant: z.string(),
  /** Lip-sync cue lists tied to audio assets (see lipsync.ts). */
  lipsync: z.string().optional(),
  /** 0..1.5 how strongly speech drives the mouth. */
  speechIntensity: z.number().optional(),
  /** Mirror horizontally (face screen-left). */
  flip: z.boolean().optional(),
  shadow: z.boolean().optional(),
  /** The PerformanceSpec the channels were baked from (provenance / re-bake). */
  performance: z.string().optional(),
  ...paramProps,
});

const channels: ChannelSpec[] = PARAM_NAMES.map((n) => ({
  path: `props.${n}`, type: "scalar" as const, label: PARAMS[n].label, default: PARAMS[n].rest,
}));

const ranges: Partial<Record<string, [number, number, number]>> = {
  eyeLOpen: [0, 1.6, 0.01], eyeROpen: [0, 1.6, 0.01], lookX: [-1, 1, 0.01], lookY: [-1, 1, 0.01],
  smile: [-1, 1, 0.01], jaw: [0, 1.2, 0.01], teeth: [0, 1, 0.01], mouthRound: [0, 1, 0.01],
  mouthSkew: [-1, 1, 0.01], blush: [0, 1, 0.01], lidLower: [0, 1, 0.01], mouthW: [0.4, 1.6, 0.01],
  handPoseL: [0, 2, 1], handPoseR: [0, 2, 1], rootScale: [0.2, 3, 0.01], torsoSY: [0.7, 1.3, 0.005],
};
const inspector: InspectorField[] = [
  { path: "props.variant", label: "Character", control: "select", options: Object.keys(VARIANTS) },
  { path: "props.flip", label: "Face left", control: "toggle" },
  { path: "props.shadow", label: "Ground shadow", control: "toggle" },
  { path: "props.speechIntensity", label: "Lip-sync strength", control: "number", min: 0, max: 1.5, step: 0.05 },
  ...PARAM_NAMES.map((n): InspectorField => {
    const r = ranges[n];
    const rotation = PARAMS[n].tol === 0.15;
    return r
      ? { path: `props.${n}`, label: PARAMS[n].label, control: "number", min: r[0], max: r[1], step: r[2] }
      : { path: `props.${n}`, label: PARAMS[n].label, control: "number", step: rotation ? 0.5 : 1, ...(rotation ? { unit: "°" } : {}) };
  }),
];

const IDENTITY_M3: RenderNode["matrix"] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const FLIP = scaleM(-1, 1);

export function renderCharacter(node: Pick<Node, "id" | "props">, frame: number, ctx: Pick<EvalCtx, "fps" | "audioTracks">): RenderNode[] {
  const props = node.props as Record<string, unknown>;
  const pose = poseFromProps(props);
  const variant = resolveVariant(typeof props.variant === "string" ? props.variant : undefined);
  const speech = resolveSpeech(props.lipsync, frame, ctx.fps, ctx.audioTracks);
  const si = typeof props.speechIntensity === "number" ? props.speechIntensity : 1;
  const mouth = combineMouth(baseMouth(pose), speech, si);
  const cmds = drawCharacter(pose, variant, mouth, props.shadow !== false);
  const flip = props.flip === true;
  return cmds.map((c) => ({
    id: `${node.id}:${c.key}`,
    matrix: IDENTITY_M3,
    opacity: 1,
    blend: "normal" as const,
    t: "shape" as const,
    geom: { kind: "polygon" as const, points: flip ? transformAnchors(FLIP, c.anchors) : c.anchors, closed: true },
    ...(c.fill ? { fill: c.fill } : {}),
    ...(c.stroke ? { stroke: c.stroke } : {}),
  }));
}

export const characterKind: NodeKind = {
  kind: CHARACTER_KIND as NodeKind["kind"],
  displayName: "Character",
  category: "vector",
  schema: { props: CharacterPropsSchema, channels, inspector },
  defaults: () => ({
    name: "Character",
    props: { variant: DEFAULT_VARIANT, shadow: true },
  }),
  render: (node, frame, ctx) => renderCharacter(node, frame, ctx),
  bounds: () => ({ ...REST_BOUNDS }),
};
