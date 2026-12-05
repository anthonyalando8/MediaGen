import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { evaluateComposition, toFrame, type Node } from "core";
import { createRegistry } from "../src/bootstrap/register-kinds";
import { compileSceneToProject, type SceneDoc } from "../src/persistence/scene-import";
import { buildSceneMotionManifest } from "../src/persistence/scene-motion-manifest";

type Spec = { id: string; archetype: string; camera: string; transition?: string; duration: number; relevance: number; pattern?: string };
const shortSpecs: Spec[] = [
  { id: "pressure", archetype: "title_card", camera: "push_in", transition: "slam_cut", duration: 4200, relevance: .82, pattern: "slam" },
  { id: "comparison", archetype: "comparison", camera: "tilt_up", transition: "fade", duration: 5200, relevance: .76 },
  { id: "valve", archetype: "text_over_dimmed", camera: "pull_out", transition: "blur_wipe", duration: 4800, relevance: .71 },
  { id: "sequence", archetype: "list_card", camera: "static", duration: 6100, relevance: .68 },
  { id: "result", archetype: "full_bleed_video", camera: "handheld", transition: "dip_black", duration: 4400, relevance: .88 },
  { id: "summary", archetype: "lower_third", camera: "push_in", duration: 5100, relevance: .74 },
];
const longSpecs: Spec[] = Array.from({ length: 16 }, (_, i) => ({
  id: `step_${i + 1}`,
  archetype: ["title_card", "text_over_dimmed", "comparison", "definition_card", "split_screen", "lower_third"][i % 6],
  camera: ["push_in", "static", "pull_out", "tilt_up", "static", "handheld"][i % 6],
  transition: ["fade", "cut", "blur_wipe", "cut"][i % 4], duration: 7600 + (i % 3) * 500,
  relevance: .64 + (i % 5) * .05, pattern: i === 7 ? "flash" : undefined,
}));

function makeScene(name: string, specs: Spec[]): SceneDoc {
  return {
    video_id: name, schema: "scene/3.0", fps: 30, width: 1080, height: 1920, brand: "SeaBytes", theme: "tech_blue",
    assets: specs.map((s) => ({ id: `${s.id}-asset`, kind: "image" as const, url: `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='1080' height='1920'><rect width='100%' height='100%' fill='%23121a2b'/></svg>`, width: 1080, height: 1920 })),
    beats: specs.map((s, i) => ({
      id: s.id, scene: i === 0 ? "hook" : i === specs.length - 1 ? "payoff" : "insight",
      archetype: s.archetype, duration_ms: s.duration, camera: s.camera, transition: s.transition ?? "cut",
      pattern_interrupt: s.pattern ?? null,
      // Keep intent and archetype semantically aligned. An explicit `caption`
      // intent outranks title-card's legacy hero routing and suppresses its
      // keyword entirely; Phase 1C's pixel audit caught that mismatch.
      text_intent: s.archetype === "title_card" ? "title"
        : s.archetype === "comparison" || s.archetype === "split_screen" ? "comparison"
        : s.archetype === "definition_card" ? "definition"
        : s.archetype === "list_card" ? "list"
        : s.archetype === "lower_third" ? "lower_third"
        : "caption",
      layout: i % 3 === 0 ? "left" : i % 3 === 1 ? "center" : "right", intensity: .45 + (i % 4) * .12,
      keyword: i === 0 ? "WHY PRESSURE MOVES WATER" : `STEP ${i + 1}`,
      body: "Pressure rises, the valve opens, and water moves toward the lower-pressure side.",
      word_times: [
        { text: "Pressure", start_s: .2, end_s: .7 }, { text: "rises,", start_s: .7, end_s: 1.1 },
        { text: "the", start_s: 1.5, end_s: 1.7 }, { text: "valve", start_s: 1.7, end_s: 2.1 },
        { text: "opens,", start_s: 2.1, end_s: 2.6 }, { text: "and", start_s: 3, end_s: 3.2 },
        { text: "water", start_s: 3.2, end_s: 3.6 }, { text: "moves", start_s: 3.6, end_s: 4 },
      ],
      visual: { asset_id: `${s.id}-asset`, kind: "image", fit: "cover", relevance: s.relevance, query: `${s.id} water pressure explanation` },
      layers: [
        { role: "background", asset_id: `${s.id}-asset`, kind: "image", fit: "cover", in: 0, out: null, animation: { camera: s.camera } },
        { role: "scrim", shape: "rect", opacity: .5, in: 0, out: null },
        { role: "text", text: i === 0 ? "WHY PRESSURE MOVES WATER" : `STEP ${i + 1}`, reveal: "fade", size: "hero", in: 0, out: null },
      ],
    })) as any,
  };
}

function stripProject(project: ReturnType<typeof compileSceneToProject>) { return project; }
function stripTree(tree: ReturnType<typeof evaluateComposition>) {
  const clean = (n: any): any => ({ id: n.id, t: n.t, matrix: n.matrix, opacity: n.opacity, ...(n.t === "transitionGroup" ? { progress: n.progress, ref: n.ref } : {}), ...(n.children ? { children: n.children.map(clean) } : {}) });
  return { size: tree.size, nodes: tree.nodes.map(clean) };
}
function samples(project: ReturnType<typeof compileSceneToProject>) {
  const comp = project.comps[project.rootCompId], reg = createRegistry();
  const first = comp.root[0], second = comp.root[1];
  const start = first.time.start as number, end = start + (first.time.duration as number), overlap = second.time.start as number;
  const points = { before_entry: start, during_entry: start + 3, settled: start + 12, mid_beat: Math.floor((start + end) / 2), internal_event: start + Math.round((first.time.duration as number) * .72), exit: end - 5, transition_overlap: overlap + 3 };
  return Object.fromEntries(Object.entries(points).map(([name, frame]) => [name, { frame, tree: stripTree(evaluateComposition(comp, toFrame(frame), reg)) }]));
}
function writeFixture(kind: string, specs: Spec[]) {
  const out = resolve(process.cwd(), "..", "..", "artifacts", "motion-phase1", kind); mkdirSync(out, { recursive: true });
  const scene = makeScene(`phase1-${kind}`, specs), project = compileSceneToProject(scene), manifest = buildSceneMotionManifest(scene, project);
  const script = { title: kind === "short" ? "How water pressure moves through a valve" : "How a city water system moves water from reservoir to tap", beats: scene.beats?.map((b) => ({ id: b.id, type: "insight", text: b.body })) };
  const timeline = { fps: 30, total_duration_s: specs.reduce((n, s) => n + s.duration, 0) / 1000, beats: scene.beats?.map((b, i) => ({ id: b.id, duration_ms: b.duration_ms, audio_start_s: specs.slice(0, i).reduce((n, s) => n + s.duration, 0) / 1000 })) };
  const assets = (scene.assets ?? []).map((a, i) => ({ id: a.id, kind: a.kind, width: a.width, height: a.height, relevance: specs[i].relevance, query: scene.beats?.[i].visual?.query }));
  const files: Record<string, unknown> = { "script.json": script, "timeline.json": timeline, "scene.json": scene, "resolved-assets.json": assets, "compiled-project.json": stripProject(project), "compilation-manifest.json": manifest, "render-tree-contact-sheet.json": samples(project) };
  for (const [name, value] of Object.entries(files)) writeFileSync(resolve(out, name), JSON.stringify(value, null, 2));
  writeFileSync(resolve(out, "generation.log"), `[fixture] deterministic provider output\n[fixture] ${specs.length} beats, ${timeline.total_duration_s}s\n[fixture] browser pixels not rendered; RenderTree contact sheet generated\n`);
}
export function generateMotionPhase1Artifacts() {
  writeFixture("short", shortSpecs);
  writeFixture("long", longSpecs);
}
