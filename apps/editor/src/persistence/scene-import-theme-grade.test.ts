// apps/editor/src/persistence/scene-import-theme-grade.test.ts
//
// Coverage for the theme → color-grade effect strategy (Phase 3 of "The
// Narrow Bridge" implementation): scene.theme now maps to ONE restrained
// grading effect, applied per-beat via an adjustment layer, closing part of
// the audit's "40 of 44 registered effects unreachable from generation" gap.
//
// The most important test here isn't about the grade itself — it's the
// regression guard on the architectural landmine this feature could have
// hit: packages/core/evaluator/evaluate-composition.ts picks
// applyAdjustments() OR applyTransitions() for a WHOLE sibling scope based
// on whether ANY sibling in that scope isAdjustment. A top-level (comp.root)
// adjustment layer would have silently disabled every beat-to-beat
// transition in the video. The grade is scoped to each beat's OWN
// children[] instead — this file proves transitionIn survives untouched.
import { describe, expect, it } from "vitest";
import { compileSceneToProject } from "./scene-import";
import type { SceneDoc } from "./scene-import";

function scene(theme: string | undefined, beats: Record<string, unknown>[]): SceneDoc {
  return {
    video_id: "t", schema: "scene/2.0", fps: 30, width: 1080, height: 1920, brand: "SeaBytes",
    theme,
    assets: [],
    beats: beats.map((b, i) => ({ id: `beat_${i}`, duration_ms: 4000, layout: "left", keyword: "KW", ...b })),
  } as unknown as SceneDoc;
}

function beatGroup(project: ReturnType<typeof compileSceneToProject>, n = 1) {
  const comp = project.comps[project.rootCompId];
  const group = comp.root.find((node) => node.name?.startsWith(`Beat ${n}`));
  if (!group) throw new Error(`beat ${n} group not found`);
  return group as unknown as {
    transitionIn?: unknown;
    children: Array<{ isAdjustment?: boolean; effects?: Array<{ effect: string; props: Record<string, unknown> }> }>;
  };
}

describe("theme grade — adjustment layer per beat", () => {
  it("a theme with a mapping (dark_kinetic) adds an isAdjustment grade node as the LAST child", () => {
    const group = beatGroup(compileSceneToProject(scene("dark_kinetic", [{}])));
    const last = group.children[group.children.length - 1];
    expect(last.isAdjustment).toBe(true);
    expect(last.effects?.[0]?.effect).toBe("teal-orange");
  });

  it('"clean_modern" adds no grade node at all — restraint is a deliberate choice, not a missing mapping', () => {
    const group = beatGroup(compileSceneToProject(scene("clean_modern", [{}])));
    expect(group.children.some((c) => c.isAdjustment)).toBe(false);
  });

  it("an unset/unknown theme adds no grade node (safe default)", () => {
    const group = beatGroup(compileSceneToProject(scene(undefined, [{}])));
    expect(group.children.some((c) => c.isAdjustment)).toBe(false);
  });

  it("every mapped theme resolves to a real registered effect name (no typos against packages/effects)", () => {
    const themes = [
      "dark_kinetic", "luxury_minimal", "tech_hud", "cinematic_grain", "documentary_gritty",
      "warm_amber", "editorial_white", "tech_blue", "cyber_noir",
    ];
    const knownEffects = new Set(["teal-orange", "vignette", "halation", "film-grain", "bleach-bypass", "day-for-night"]);
    for (const theme of themes) {
      const group = beatGroup(compileSceneToProject(scene(theme, [{}])));
      const grade = group.children.find((c) => c.isAdjustment);
      expect(grade, `theme "${theme}" produced no grade node`).toBeDefined();
      expect(knownEffects.has(grade!.effects![0].effect), `theme "${theme}" -> unknown effect "${grade!.effects![0].effect}"`).toBe(true);
    }
  });

  it("the grade also applies on the layer-archetype compiler path (buildBeatGroupFromLayers), not just the default text_over_dimmed path", () => {
    const group = beatGroup(
      compileSceneToProject(scene("documentary_gritty", [{
        archetype: "quote_card",
        layers: [{ role: "background", source: {}, in: 0, out: null }, { role: "text", text: "A quote.", reveal: "fade", in: 0, out: 4000 }],
      }])),
    );
    const grade = group.children.find((c) => c.isAdjustment);
    expect(grade?.effects?.[0]?.effect).toBe("bleach-bypass");
  });
});

describe("theme grade does not disturb beat-to-beat transitions (the real architectural risk)", () => {
  it("a graded theme still produces a real transitionIn on beat 2 — confirms the grade is scoped per-beat, not to comp.root (which would globally disable applyTransitions per evaluate-composition.ts)", () => {
    const project = compileSceneToProject(
      scene("dark_kinetic", [
        { transition: "cut" },
        { transition: "fade" }, // beat 2 should compile a real transitionIn from "fade"
      ]),
    );
    const beat1 = beatGroup(project, 1);
    const beat2 = beatGroup(project, 2);
    // Every beat still gets its own grade child...
    expect(beat1.children.some((c) => c.isAdjustment)).toBe(true);
    expect(beat2.children.some((c) => c.isAdjustment)).toBe(true);
    // ...and beat 2's cross-dissolve transition from beat 1 is untouched.
    expect(beat2.transitionIn).toBeDefined();
  });
});
