import type { Channel, Node, Project } from "core";
import type { SceneBeat, SceneLayer } from "./text/scene-types";
import type { SceneDoc } from "./scene-import";

export type DiagnosticDisposition = "warning" | "repair" | "rejected" | "allowed";
export interface MotionDiagnostic {
  code: string;
  disposition: DiagnosticDisposition;
  beatId?: string;
  message: string;
}

export interface ChannelTrace {
  nodeId: string;
  nodeName: string;
  nodeKind: string;
  path: string;
  keyframeRange: [number, number] | null;
  visibilityRange: [number, number];
  unreachableKeyframes: number[];
  constant: boolean;
  pixelRelevant: boolean;
  role: string;
}

export interface BeatCompilationTrace {
  beatId: string;
  archetype: string;
  durationFrames: number;
  durationMs: number;
  layerRoles: string[];
  requestedMotionPerLayer: Array<{ role: string; motion: string }>;
  cameraIntent: string;
  transitionIntent: string;
  patternInterrupt: string;
  textIntent: string;
  createdNodes: Array<{ id: string; kind: string; name: string; role: string }>;
  channels: ChannelTrace[];
  unsupportedFields: string[];
  droppedCapabilities: string[];
  motionFamilies: string[];
  layoutFamily: string;
  assetRelevance: number | null;
  phases: { entry: boolean; settle: boolean; internal: boolean; exitOrHandoff: boolean };
  independentlyMovingRoles: string[];
  staticIntervals: Array<[number, number]>;
}

export interface SceneMotionManifest {
  schema: "seabytes/motion-manifest/1";
  videoId: string;
  fps: number;
  generatedAt: string;
  summary: {
    beats: number;
    nodes: number;
    channels: number;
    unreachableKeyframes: number;
    constantAnimations: number;
    unsupportedFields: number;
    droppedCapabilities: number;
    independentlyMovingRoles: string[];
  };
  beats: BeatCompilationTrace[];
  duplicateAssets: Array<{ beatIds: string[]; assetId: string }>;
  diagnostics: MotionDiagnostic[];
}

const PIXEL_PATHS = new Set(["opacity", "transform.position", "transform.scale", "transform.rotation"]);
const BEAT_FIELDS = new Set([
  "id", "scene", "type", "hud_tag", "keyword", "body", "duration_ms", "accent_override", "beat_index", "beat_total",
  "layout", "camera", "pace", "emotion", "background", "visual_intent", "visual_query", "archetype", "text_intent",
  "items", "accent_span", "kicker", "section_id", "pacing_arc", "composition", "pattern_interrupt", "intensity",
  "camera_style", "transition", "entry_vector", "sz_kw", "word_times", "emphasis_times", "layers", "audio", "visual",
  "intentional_hold",
]);
const LAYER_FIELDS = new Set([
  "role", "source", "fit", "slot", "shape", "opacity", "text", "reveal", "size", "anchor_y", "asset_id", "kind",
  "in", "out", "items", "attribution", "term", "animation", "_source_url",
]);

function same(a: unknown, b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b); }
function roleForNode(node: Node): string {
  const n = node.name.toLowerCase();
  if (node.kind === "image" || node.kind === "video") return n.includes("pip") ? "support" : "media";
  if (node.kind === "text") return "text";
  if (n.includes("scrim") || n.includes("dim")) return "scrim";
  if (node.kind === "shape") return "support";
  if (node.kind === "group") return "group";
  return "other";
}
function flatten(node: Node): Node[] { return [node, ...(node.children ?? []).flatMap(flatten)]; }
function layerMotion(layer: SceneLayer, beat: SceneBeat): string {
  return layer.animation?.camera ?? layer.animation?.motion ?? beat.camera ?? "static";
}
function traceChannel(node: Node, channel: Channel): ChannelTrace {
  const keys = channel.keys ?? [];
  const lo = node.time.start as number, hi = lo + (node.time.duration as number);
  const vals = keys.map((k) => k.value);
  return {
    nodeId: node.id, nodeName: node.name, nodeKind: node.kind, path: channel.path,
    keyframeRange: keys.length ? [keys[0].frame as number, keys[keys.length - 1].frame as number] : null,
    visibilityRange: [lo, hi],
    unreachableKeyframes: keys.filter((k) => (k.frame as number) < lo || (k.frame as number) >= hi).map((k) => k.frame as number),
    constant: vals.length < 2 || vals.every((v) => same(v, vals[0])),
    pixelRelevant: PIXEL_PATHS.has(channel.path) || channel.path.startsWith("props.") || channel.path.startsWith("fx."),
    role: roleForNode(node),
  };
}

export function buildSceneMotionManifest(scene: SceneDoc, project: Project): SceneMotionManifest {
  const comp = project.comps[project.rootCompId];
  const beats = scene.beats ?? [];
  const diagnostics: MotionDiagnostic[] = [];
  const traces: BeatCompilationTrace[] = [];
  const assetUses = new Map<string, string[]>();

  for (let i = 0; i < beats.length; i++) {
    const beat = beats[i];
    const group = comp.root[i];
    if (!group) continue;
    const nodes = flatten(group);
    const channels = nodes.flatMap((n) => (n.channels ?? []).map((c) => traceChannel(n, c)));
    const unsupported = [
      ...Object.keys(beat).filter((k) => !BEAT_FIELDS.has(k)).map((k) => `beat.${k}`),
      ...(beat.layers ?? []).flatMap((l, li) => Object.keys(l).filter((k) => !LAYER_FIELDS.has(k)).map((k) => `layers[${li}].${k}`)),
    ];
    const requested = (beat.layers ?? []).map((l) => ({ role: l.role, motion: layerMotion(l, beat) }));
    const requestedNonStatic = requested.some((r) => !["", "static", "none"].includes(r.motion));
    const changingPixel = channels.filter((c) => c.pixelRelevant && !c.constant && c.unreachableKeyframes.length < ((nodes.find(n => n.id === c.nodeId)?.channels.find(x => x.path === c.path)?.keys.length) ?? 1));
    const roles = [...new Set(changingPixel.map((c) => c.role))];
    const duration = group.time.duration as number;
    const entry = changingPixel.some((c) => c.keyframeRange && c.keyframeRange[0] <= (group.time.start as number) + Math.min(10, duration * .15));
    const internal = changingPixel.some((c) => c.keyframeRange && c.keyframeRange[1] - c.keyframeRange[0] > Math.min(12, duration * .3));
    const exit = !!group.transitionIn || changingPixel.some((c) => c.keyframeRange && c.keyframeRange[1] >= (group.time.start as number) + duration - 8);
    const dropped: string[] = [];
    if (requestedNonStatic && !changingPixel.some((c) => c.role === "media" || c.role === "primary" || c.role === "support")) dropped.push("camera intent did not create independently moving visual media");
    if (beat.pattern_interrupt && !(group.effects?.length || group.channels.length)) dropped.push(`pattern_interrupt:${beat.pattern_interrupt}`);
    const beatId = beat.id ?? `beat_${i + 1}`;
    const relevance = typeof beat.visual?.relevance === "number" ? beat.visual.relevance : null;
    if (beat.visual?.asset_id) assetUses.set(beat.visual.asset_id, [...(assetUses.get(beat.visual.asset_id) ?? []), beatId]);

    for (const u of unsupported) diagnostics.push({ code: "UNSUPPORTED_FIELD", disposition: "warning", beatId, message: `${u} is not consumed by the current compiler` });
    for (const c of channels.filter((x) => x.constant)) diagnostics.push({ code: "CONSTANT_ANIMATION", disposition: "warning", beatId, message: `${c.nodeName}:${c.path} has no value change` });
    for (const c of channels.filter((x) => x.unreachableKeyframes.length)) diagnostics.push({ code: "UNREACHABLE_KEYFRAME", disposition: "warning", beatId, message: `${c.nodeName}:${c.path} keys outside visibility: ${c.unreachableKeyframes.join(",")}` });
    if (requestedNonStatic && changingPixel.length === 0) diagnostics.push({ code: "MOTION_INTENT_NO_CHANGE", disposition: "warning", beatId, message: `${beat.camera} produced no reachable pixel-relevant value change` });
    if (duration / comp.fps > 6 && !internal && !beat.intentional_hold) diagnostics.push({ code: "LONG_STATIC_BEAT", disposition: "warning", beatId, message: `Beat is ${(duration / comp.fps).toFixed(2)}s without internal/continuous motion` });
    if (duration / comp.fps > 10 && !beat.intentional_hold) diagnostics.push({ code: "LONG_BEAT_NO_HOLD", disposition: "warning", beatId, message: "Beat exceeds 10s without intentional_hold" });
    if (relevance !== null && relevance < .6) diagnostics.push({ code: relevance < .45 ? "ASSET_RELEVANCE_REROLL" : "ASSET_RELEVANCE_LOW", disposition: "warning", beatId, message: `Asset relevance ${relevance.toFixed(2)} is below ${relevance < .45 ? ".45 reroll" : ".60 warning"} threshold` });
    for (const d of dropped) diagnostics.push({ code: "DROPPED_CAPABILITY", disposition: "warning", beatId, message: d });

    traces.push({
      beatId, archetype: beat.archetype ?? "text_over_dimmed", durationFrames: duration, durationMs: beat.duration_ms ?? 4000,
      layerRoles: (beat.layers ?? []).map((l) => l.role), requestedMotionPerLayer: requested,
      cameraIntent: beat.camera ?? "static", transitionIntent: beat.transition ?? "cut", patternInterrupt: beat.pattern_interrupt ?? "",
      textIntent: beat.text_intent ?? "", createdNodes: nodes.map((n) => ({ id: n.id, kind: n.kind, name: n.name, role: roleForNode(n) })),
      channels, unsupportedFields: unsupported, droppedCapabilities: dropped,
      motionFamilies: [...new Set([beat.camera ?? "static", beat.pattern_interrupt ?? "", beat.transition ?? "cut"].filter(Boolean))],
      layoutFamily: beat.archetype ?? beat.layout ?? "text_over_dimmed", assetRelevance: relevance,
      phases: { entry, settle: entry, internal, exitOrHandoff: exit }, independentlyMovingRoles: roles,
      staticIntervals: internal || beat.intentional_hold ? [] : [[group.time.start as number, (group.time.start as number) + duration]],
    });
  }

  for (let i = 2; i < traces.length; i++) {
    const a = traces[i - 2].cameraIntent, b = traces[i - 1].cameraIntent, c = traces[i].cameraIntent;
    if (a === b && b === c) diagnostics.push({ code: "REPEATED_MOTION_FAMILY", disposition: "warning", beatId: traces[i].beatId, message: `Camera family ${c} repeats on more than two adjacent beats` });
  }
  if (traces.length >= 8) {
    const counts = new Map<string, number>();
    traces.forEach((t) => counts.set(t.layoutFamily, (counts.get(t.layoutFamily) ?? 0) + 1));
    for (const [layout, count] of counts) if (count / traces.length > .45) diagnostics.push({ code: "LAYOUT_DOMINANCE", disposition: "warning", message: `${layout} occupies ${count}/${traces.length} beats` });
  }
  const duplicateAssets = [...assetUses].filter(([, ids]) => ids.length > 1).map(([assetId, beatIds]) => ({ assetId, beatIds }));
  duplicateAssets.forEach((d) => diagnostics.push({ code: "DUPLICATE_ASSET", disposition: "warning", message: `${d.assetId} is used by ${d.beatIds.join(", ")}` }));
  const allChannels = traces.flatMap((t) => t.channels);
  return {
    schema: "seabytes/motion-manifest/1", videoId: scene.video_id ?? project.id, fps: comp.fps, generatedAt: new Date(0).toISOString(),
    summary: {
      beats: traces.length, nodes: traces.reduce((n, t) => n + t.createdNodes.length, 0), channels: allChannels.length,
      unreachableKeyframes: allChannels.reduce((n, c) => n + c.unreachableKeyframes.length, 0),
      constantAnimations: allChannels.filter((c) => c.constant).length,
      unsupportedFields: traces.reduce((n, t) => n + t.unsupportedFields.length, 0),
      droppedCapabilities: traces.reduce((n, t) => n + t.droppedCapabilities.length, 0),
      independentlyMovingRoles: [...new Set(traces.flatMap((t) => t.independentlyMovingRoles))],
    },
    beats: traces, duplicateAssets, diagnostics,
  };
}
