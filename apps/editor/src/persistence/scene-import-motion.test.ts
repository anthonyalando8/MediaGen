// apps/editor/src/persistence/scene-import-motion.test.ts
//
// Regression coverage for the motion-system fix in "The Narrow Bridge"
// audit (§08/§19): every b-roll visual used to get the exact same
// unconditional Ken Burns treatment via a hand-rolled duplicate of
// packages/motion's own kenBurns preset, alternating direction purely by
// `beatIndex % 2`. This tests the replacement:
//   - three real motion tiers (static / subtle / normal) instead of "always
//     full Ken Burns", driven by the beat's own camera/intensity
//   - the REAL packages/motion kenBurnsPreset is actually invoked (not a
//     second hand-rolled implementation)
//   - direction/drift comes from a hash of the beat's own content, not
//     positional (beatIndex%2) parity
import { describe, expect, it } from "vitest";
import { compileSceneToProject } from "./scene-import";
import type { SceneDoc } from "./scene-import";

function sceneWithVisual(beat: Record<string, unknown>, id = "beat_1"): SceneDoc {
  return {
    video_id: "t", schema: "scene/2.0", fps: 30, width: 1080, height: 1920, brand: "SeaBytes",
    assets: [{ id: "img_0", kind: "image", url: "data:image/png;base64,AAAA" }],
    beats: [{
      id, duration_ms: 4000, layout: "left",
      visual: { asset_id: "img_0", fit: "cover" },
      ...beat,
    }],
  } as unknown as SceneDoc;
}

function brollChannels(project: ReturnType<typeof compileSceneToProject>) {
  const comp = project.comps[project.rootCompId];
  const group = comp.root.find((n) => n.name?.startsWith("Beat 1"));
  const broll = group?.children?.find((n) => n.name === "B-roll (image)") as unknown as {
    channels: Array<{ path: string; type: string; keys: Array<{ value: unknown }> }>;
  };
  if (!broll) throw new Error("b-roll node not found");
  return broll.channels;
}

describe("motion strategy — static/subtle/normal tiers", () => {
  it('camera:"static" at low intensity (a breath/calm beat) holds genuinely still — zero motion channels, not just a smaller Ken Burns', () => {
    const channels = brollChannels(compileSceneToProject(sceneWithVisual({ camera: "static", intensity: 0.4 })));
    expect(channels).toHaveLength(0);
  });

  it('camera:"static" at ordinary intensity gets a faint breathing zoom (present, but smaller than the normal tier)', () => {
    const subtle = brollChannels(compileSceneToProject(sceneWithVisual({ camera: "static", intensity: 0.65 })));
    const normal = brollChannels(compileSceneToProject(sceneWithVisual({ camera: "push_in", intensity: 0.65 })));
    expect(subtle.length).toBeGreaterThan(0);
    const subtleScale = subtle.find((c) => c.path === "transform.scale")!;
    const normalScale = normal.find((c) => c.path === "transform.scale")!;
    const peak = (ch: typeof subtleScale) => Math.max(...ch.keys.map((k) => (k.value as { x: number }).x));
    // Both start from the same baseline (1.0); subtle's peak zoom should be
    // measurably smaller than normal's for the same intensity.
    expect(peak(subtleScale) - 1).toBeLessThan(peak(normalScale) - 1);
  });

  it("a non-static camera always gets real motion (normal tier), via the actual packages/motion Ken Burns curve shape (bezier in/out handles, not the old linear-after-bezier hand-rolled shape)", () => {
    const channels = brollChannels(compileSceneToProject(sceneWithVisual({ camera: "push_in", intensity: 0.7 })));
    const scale = channels.find((c) => c.path === "transform.scale")!;
    expect(scale).toBeDefined();
    expect(scale.keys.every((k: any) => k.interp === "bezier")).toBe(true); // packages/motion's kenBurns signature — the old hand-rolled version's 2nd key was "linear"
  });

  it("motion ends at exactly baseline scale (1.0) on the flat side of the curve — no permanent over-crop the way the old fixed 1.06 floor had", () => {
    const channels = brollChannels(compileSceneToProject(sceneWithVisual({ camera: "push_in", intensity: 0.7 })));
    const scale = channels.find((c) => c.path === "transform.scale")!;
    const values = scale.keys.map((k: any) => k.value.x as number);
    expect(Math.min(...values)).toBeCloseTo(1, 5);
  });
});

describe("motion direction — content-hashed, not beatIndex%2", () => {
  it("direction varies across beats with different content even though every one of these fixtures is beatIndex 0 (the old code would have picked the SAME direction for all of them, since 0 % 2 is always 0)", () => {
    const directions = new Set<"up" | "down">();
    for (let i = 0; i < 24; i++) {
      const channels = brollChannels(
        compileSceneToProject(sceneWithVisual({ camera: "push_in", intensity: 0.7 }, `beat_${i}_${Math.random()}`)),
      );
      const scale = channels.find((c) => c.path === "transform.scale")!;
      const values = scale.keys.map((k: any) => k.value.x as number);
      directions.add(values[0] < values[values.length - 1] ? "up" : "down");
    }
    // Both directions should appear across enough distinct ids — proves
    // direction is a function of content, not a constant tied to index 0.
    expect(directions.size).toBe(2);
  });

  it("direction is deterministic — compiling the SAME beat id twice always produces the same direction/drift", () => {
    const scene = sceneWithVisual({ camera: "push_in", intensity: 0.7 }, "beat_stable_id");
    const a = brollChannels(compileSceneToProject(scene)).find((c) => c.path === "transform.scale")!;
    const b = brollChannels(compileSceneToProject(scene)).find((c) => c.path === "transform.scale")!;
    const dir = (ch: typeof a) => {
      const v = ch.keys.map((k: any) => k.value.x as number);
      return v[0] < v[v.length - 1];
    };
    expect(dir(a)).toBe(dir(b));
  });
});
