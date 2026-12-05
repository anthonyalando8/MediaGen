// characters — native SeaBytes character engine (Phase 4).
//
// A vector presenter rig rendered through the ordinary NodeKind pipeline:
// pose params are `props.*` keyframe channels, art is pre-transformed
// polygons, lip-sync resolves from audio tracks at render time.
// Choreography vocabulary migrated from MediaGen's choreography-engine.
// See docs/architecture/character-engine.md.

export { characterKind, renderCharacter, baseMouth, CHARACTER_KIND, CharacterPropsSchema } from "./kind";
export { PARAMS, PARAM_NAMES, restPose, poseFromProps, type ParamName, type Pose } from "./pose";
export { VARIANTS, DEFAULT_VARIANT, resolveVariant, type Variant } from "./variants";
export {
  ACTIONS, EXPRESSIONS, IDLES, DEFAULT_IDLES, resolveAction, resolveExpression, expressionName,
  ACTION_ALIASES, EXPRESSION_ALIASES, type Clip,
} from "./presets";
export {
  bakePerformance, performanceAt, simplify,
  type PerformanceSpec, type PerfBeat, type PerfAction,
} from "./performance";
export {
  VISEMES, VISEME_SHAPES, PHONEME_TO_VISEME, parseLipsync, parseCues, formatCues, speechAt, audioTimeAt,
  resolveSpeech, combineMouth, type Cue, type Viseme, type LipsyncSegment,
} from "./lipsync";
export { drawCharacter, solveJoints, REST_BOUNDS } from "./rig";
