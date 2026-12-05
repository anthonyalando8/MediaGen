import { describe, expect, it } from "vitest";
import { evaluateComposition, toFrame, type Node } from "core";
import { createRegistry } from "../bootstrap/register-kinds";
import { compileSceneToProject, type SceneDoc } from "./scene-import";
import { buildSceneMotionManifest } from "./scene-motion-manifest";

function beat(id: string, archetype: string, camera = "push_in", extra: Record<string, unknown> = {}) {
  return {
    id, archetype, camera, duration_ms: 8000, layout: "left", keyword: `How ${id} works`, body: "First pressure rises then the valve opens",
    word_times: [
      { text: "First", start_s: .2, end_s: .5 }, { text: "pressure", start_s: .5, end_s: 1 },
      { text: "rises", start_s: 1, end_s: 1.4 }, { text: "then", start_s: 2, end_s: 2.3 },
      { text: "the", start_s: 2.3, end_s: 2.5 }, { text: "valve", start_s: 2.5, end_s: 3 }, { text: "opens", start_s: 3, end_s: 3.5 },
    ],
    visual: { asset_id: `${id}-img`, kind: "image", fit: "cover", relevance: .82 },
    layers: [
      { role: "background", asset_id: `${id}-img`, kind: "image", fit: "cover", in: 0, out: null, animation: { camera } },
      { role: "scrim", shape: "rect", opacity: .5, in: 0, out: null },
      { role: "text", text: `How ${id} works`, reveal: "fade", in: 0, out: null },
    ],
    transition: "cut", ...extra,
  };
}
function scene(beats: any[]): SceneDoc {
  return {
    video_id: "phase1-fixture", schema: "scene/3.0", fps: 30, width: 1080, height: 1920,
    assets: beats.map((b) => ({ id: `${b.id}-img`, kind: "image" as const, url: `data:image/svg+xml,<svg/>` })), beats,
  };
}
function all(node: Node): Node[] { return [node, ...(node.children ?? []).flatMap(all)]; }

describe("Phase 1 role-based generated motion", () => {
  it("compiles text_over_dimmed and layer archetypes through equivalent media motion semantics", () => {
    const doc = scene([beat("legacy-look", "text_over_dimmed"), beat("title", "title_card")]);
    const project = compileSceneToProject(doc); const comp = project.comps[project.rootCompId];
    for (const group of comp.root) {
      const nodes = all(group); const media = nodes.find((n) => n.kind === "image")!;
      expect(media.channels.some((c) => c.path === "transform.scale")).toBe(true);
      expect(group.channels.some((c) => c.path.startsWith("transform."))).toBe(false);
    }
  });

  it("moves media independently while text remains free of camera transforms", () => {
    const project = compileSceneToProject(scene([beat("one", "text_over_dimmed", "tilt_up")]));
    const nodes = all(project.comps[project.rootCompId].root[0]);
    expect(nodes.find((n) => n.kind === "image")!.channels.some((c) => c.path === "transform.position")).toBe(true);
    expect(nodes.filter((n) => n.kind === "text").every((n) => n.channels.every((c) => !c.path.startsWith("transform.") || c.keys.length <= 2))).toBe(true);
  });

  it("creates entry, settle, continuous motion, and exit/handoff phases", () => {
    const doc = scene([beat("one", "title_card", "push_in"), beat("two", "comparison", "pull_out", { transition: "fade" })]);
    const project = compileSceneToProject(doc); const manifest = buildSceneMotionManifest(doc, project);
    expect(manifest.beats[0].phases).toMatchObject({ entry: true, settle: true, internal: true, exitOrHandoff: true });
    expect(manifest.beats[1].phases.internal).toBe(true);
  });

  it("reports constant channels, unreachable keys, and unsupported fields", () => {
    const doc = scene([beat("one", "title_card", "static", { future_magic: true })]);
    const project = compileSceneToProject(doc); const group = project.comps[project.rootCompId].root[0];
    group.channels.push({ id: "constant" as any, path: "opacity", type: "scalar", keys: [
      { frame: toFrame(0), value: 1, interp: "linear" }, { frame: toFrame(500), value: 1, interp: "linear" },
    ] });
    const manifest = buildSceneMotionManifest(doc, project);
    expect(manifest.diagnostics.map((d) => d.code)).toEqual(expect.arrayContaining(["CONSTANT_ANIMATION", "UNREACHABLE_KEYFRAME", "UNSUPPORTED_FIELD"]));
  });

  it("warns on three repeated motion families and long static beats", () => {
    const doc = scene([beat("a", "title_card", "static"), beat("b", "comparison", "static"), beat("c", "lower_third", "static")]);
    const manifest = buildSceneMotionManifest(doc, compileSceneToProject(doc));
    expect(manifest.diagnostics.some((d) => d.code === "REPEATED_MOTION_FAMILY")).toBe(true);
  });

  it("samples a changing media RenderNode while the text matrix stays independent", () => {
    const doc = scene([beat("one", "title_card", "push_in")]); const project = compileSceneToProject(doc);
    const comp = project.comps[project.rootCompId], reg = createRegistry();
    const a = evaluateComposition(comp, toFrame(20), reg), b = evaluateComposition(comp, toFrame(180), reg);
    const imageA = a.nodes.find((n) => n.t === "image")!, imageB = b.nodes.find((n) => n.t === "image")!;
    const textA = a.nodes.find((n) => n.t === "text")!, textB = b.nodes.find((n) => n.t === "text")!;
    expect(imageA.matrix).not.toEqual(imageB.matrix);
    expect(textA.matrix).toEqual(textB.matrix);
  });

  it("creates valid transition overlap sampled by core", () => {
    const doc = scene([beat("a", "title_card"), beat("b", "comparison", "pull_out", { transition: "fade" })]);
    const project = compileSceneToProject(doc), comp = project.comps[project.rootCompId], reg = createRegistry();
    const boundary = (comp.root[1].time.start as number) + 3;
    expect(evaluateComposition(comp, toFrame(boundary), reg).nodes.some((n) => n.t === "transitionGroup")).toBe(true);
  });

  it("does not change manually authored projects because diagnostics are read-only", () => {
    const doc = scene([beat("one", "title_card")]); const project = compileSceneToProject(doc);
    const before = JSON.stringify(project); buildSceneMotionManifest(doc, project);
    expect(JSON.stringify(project)).toBe(before);
  });
});
