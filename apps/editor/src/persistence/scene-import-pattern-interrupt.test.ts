// apps/editor/src/persistence/scene-import-pattern-interrupt.test.ts
//
// Regression coverage for two P0/P1 findings in "The Narrow Bridge" audit:
//
//  1. `pattern_interrupt` values "slam" / "iris" / "tilt" / "freeze" fell
//     through scene-import.ts's patternBurst() to a silent `default: return
//     null` — despite being LLM-legal in every format's prompt.txt, and
//     "slam" specifically being both the prompts' own worked hook-beat
//     example AND visuals.py's default/hook auto-pick value. Only
//     chroma/invert/flash actually rendered anything.
//
//  2. `beat.composition` (crop-low/tilt/corner/sparse) was written into every
//     scene.json beat by scene_export.py and never read anywhere in the
//     compiler — 100% dead end to end.
//
// These tests exercise `compileSceneToProject` directly (the same public
// entry point scene-generate.ts / the "Import Scene…" flow use) rather than
// the private per-function helpers, so they lock in the actually-compiled
// Project shape.
import { describe, expect, it } from "vitest";
import { compileSceneToProject } from "./scene-import";
import type { SceneDoc } from "./scene-import";

function scene(beat: Record<string, unknown>, W = 1080, H = 1920): SceneDoc {
  return {
    video_id: "t", schema: "scene/2.0", fps: 30, width: W, height: H, brand: "SeaBytes",
    assets: [],
    beats: [{ id: "beat_1", duration_ms: 4000, layout: "left", keyword: "SOMEWHAT LONGER KEYWORD PHRASE", ...beat }],
  } as unknown as SceneDoc;
}

function beatGroup(project: ReturnType<typeof compileSceneToProject>) {
  const comp = project.comps[project.rootCompId];
  const group = comp.root.find((n) => n.name?.startsWith("Beat 1"));
  if (!group) throw new Error("beat 1 group not found");
  return group as unknown as {
    transform: { rotation: number };
    channels: Array<{ path: string; keys: Array<{ frame: number; value: unknown }> }>;
    effects?: Array<{ effect: string }>;
    children: Array<{ name?: string; channels?: Array<{ path: string; keys: unknown[] }> }>;
  };
}

function keywordNode(project: ReturnType<typeof compileSceneToProject>) {
  const group = beatGroup(project);
  const node = group.children.find((n) => n.name?.includes("keyword"));
  if (!node) throw new Error("keyword node not found");
  return node as unknown as { transform: { position: { x: number; y: number } }; props: { fontSize: number } };
}

describe("pattern_interrupt — every LLM-legal value now renders something", () => {
  it("empty/unset pattern_interrupt adds no extra channels or effects (back-compat baseline)", () => {
    const group = beatGroup(compileSceneToProject(scene({ pattern_interrupt: "" })));
    expect(group.effects ?? []).toHaveLength(0);
    // No camera, no interrupt → no transform channels at all on the group.
    expect(group.channels.filter((c) => c.path.startsWith("transform."))).toHaveLength(0);
  });

  it('"slam" (previously dropped) adds a transform.scale punch when the beat has no scale-moving camera', () => {
    const group = beatGroup(compileSceneToProject(scene({ pattern_interrupt: "slam", camera: "static" })));
    const scaleChannels = group.channels.filter((c) => c.path === "transform.scale");
    expect(scaleChannels).toHaveLength(1);
    expect(scaleChannels[0].keys.length).toBeGreaterThanOrEqual(3); // 1 -> punch -> 1
  });

  it('"slam" layers onto an EXISTING push_in transform.scale channel instead of adding a second, competing one', () => {
    const group = beatGroup(compileSceneToProject(scene({ pattern_interrupt: "slam", camera: "push_in" })));
    const scaleChannels = group.channels.filter((c) => c.path === "transform.scale");
    // Exactly one channel claims this path — never two fighting for it.
    expect(scaleChannels).toHaveLength(1);
    // push_in alone would produce 2 keyframes; the slam punch splices 3 more in.
    expect(scaleChannels[0].keys.length).toBeGreaterThan(2);
  });

  it('"iris" (previously dropped) adds a vignette effect burst', () => {
    const group = beatGroup(compileSceneToProject(scene({ pattern_interrupt: "iris" })));
    expect((group.effects ?? []).some((e) => e.effect === "vignette")).toBe(true);
  });

  it('"tilt" pattern_interrupt (previously dropped) adds a transient transform.rotation burst', () => {
    const group = beatGroup(compileSceneToProject(scene({ pattern_interrupt: "tilt" })));
    const rot = group.channels.filter((c) => c.path === "transform.rotation");
    expect(rot).toHaveLength(1);
    const peak = Math.max(...rot[0].keys.map((k) => Number(k.value)));
    expect(peak).toBeGreaterThan(0); // jitters away from level, then back to 0
  });

  it('"freeze" (previously dropped) holds the b-roll Ken Burns drift flat across a window instead of leaving it silently unimplemented', () => {
    const project = compileSceneToProject({
      video_id: "t", schema: "scene/2.0", fps: 30, width: 1080, height: 1920, brand: "SeaBytes",
      assets: [{ id: "img_0", kind: "image", url: "data:image/png;base64,AAAA" }],
      beats: [{
        id: "beat_1", duration_ms: 4000, layout: "left", pattern_interrupt: "freeze",
        visual: { asset_id: "img_0", fit: "cover" },
      }],
    } as unknown as SceneDoc);
    const group = beatGroup(project);
    const broll = group.children.find((n) => n.name === "B-roll (image)") as unknown as {
      channels: Array<{ path: string; keys: unknown[] }>;
    };
    const kenBurnsScale = broll.channels.find((c) => c.path === "transform.scale")!;
    // Plain Ken Burns is 2 keyframes; a freeze hold splices 2 more in.
    expect(kenBurnsScale.keys.length).toBeGreaterThan(2);
  });

  it('every non-empty pattern_interrupt value across all 8 formats\' vocabulary compiles without throwing and produces SOME channel/effect (chroma/invert/flash were already covered before this fix; this locks in the full set together)', () => {
    // "freeze" is deliberately excluded here: it has nothing of its own to
    // add — it only holds a transform.* channel ALREADY animating this beat
    // (camera move or b-roll Ken Burns) flat, so with no camera and no
    // visual (this fixture has neither) it correctly produces nothing. Its
    // real effect is covered by the dedicated "freeze" test above, which
    // does give it a visual to freeze.
    for (const pi of ["slam", "chroma", "iris", "tilt", "flash", "invert"]) {
      const project = compileSceneToProject(scene({ pattern_interrupt: pi, camera: "static" }));
      const group = beatGroup(project);
      const hasEffect = (group.effects ?? []).length > 0;
      const hasExtraChannel = group.channels.some((c) => c.path === "transform.rotation" || c.path === "transform.scale");
      expect(hasEffect || hasExtraChannel, `pattern_interrupt "${pi}" produced neither an effect nor a channel`).toBe(true);
    }
  });
});

describe("composition — previously written by generation, never read; now implemented for the default (text_over_dimmed) archetype", () => {
  it('empty/unset composition leaves the keyword at its default position and width, group unrotated', () => {
    const project = compileSceneToProject(scene({ composition: "" }));
    const group = beatGroup(project);
    expect(group.transform.rotation).toBe(0);
    const kw = keywordNode(project);
    expect(kw.transform.position.y).toBe(Math.round(1920 * 0.2));
  });

  it('"tilt" composition sets a STATIC -2deg group rotation (distinct from pattern_interrupt\'s "tilt", a transient jitter) — transform.rotation is degrees, not radians', () => {
    const group = beatGroup(compileSceneToProject(scene({ composition: "tilt" })));
    expect(group.transform.rotation).toBeCloseTo(-2, 5);
  });

  it('"crop-low" composition pushes the keyword down toward the bottom of the frame, without forcing right-alignment', () => {
    const project = compileSceneToProject(scene({ composition: "crop-low", layout: "left" }));
    const kw = keywordNode(project);
    expect(kw.transform.position.y).toBe(Math.round(1920 * 0.46));
    expect(kw.transform.position.y).toBeGreaterThan(Math.round(1920 * 0.2)); // lower than default
  });

  it('"corner" composition forces bottom-right placement regardless of the beat\'s own layout', () => {
    const W = 1080;
    const defaultProject = compileSceneToProject(scene({ layout: "left" }));
    const cornerProject = compileSceneToProject(scene({ composition: "corner", layout: "left" }));
    const defaultKw = keywordNode(defaultProject);
    const cornerKw = keywordNode(cornerProject);
    // Pushed further right than the left-aligned default.
    expect(cornerKw.transform.position.x).toBeGreaterThan(defaultKw.transform.position.x);
    // And down, toward the bottom.
    expect(cornerKw.transform.position.y).toBe(Math.round(1920 * 0.46));
  });

  it('"sparse" composition narrows the keyword to ~35% column width, shrinking font size for text that fits fine at full width', () => {
    const defaultProject = compileSceneToProject(scene({}));
    const sparseProject = compileSceneToProject(scene({ composition: "sparse" }));
    const defaultKw = keywordNode(defaultProject);
    const sparseKw = keywordNode(sparseProject);
    expect(sparseKw.props.fontSize).toBeLessThan(defaultKw.props.fontSize);
  });
});
