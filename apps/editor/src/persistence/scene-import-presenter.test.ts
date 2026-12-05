// apps/editor/src/persistence/scene-import-presenter.test.ts
//
// Character presenter compilation (./presenter.ts). Locks in: no cast ->
// byte-identical behaviour (no character nodes); presenter / corner shots
// produce ordinary, schema-valid character nodes whose lip-sync references
// the beat's VO asset; the result evaluates through the real evaluator and
// keeps lip-sync aligned when the VO clip is moved.
import { describe, expect, it } from "vitest";
import { evaluateComposition, toFrame, type Node } from "core";
import { ProjectSchema } from "schema";
import { compileSceneToProject, type SceneDoc } from "./scene-import";
import { createRegistry } from "../bootstrap/register-kinds";

const words = (list: string[], t0 = 0.1) => list.map((text, i) => ({ text, start_s: t0 + i * 0.35, end_s: t0 + i * 0.35 + 0.3 }));

function scene(withCast: boolean): SceneDoc {
  return {
    video_id: "p", schema: "scene/2.0", fps: 30, width: 1080, height: 1920, brand: "SeaBytes",
    palette: { accent: "#4ab0f5", bg: "#09090b", fg: "#f4f2ef" },
    assets: [
      { id: "img_0", kind: "image", url: "data:image/png;base64,AAAA" },
      { id: "img_1", kind: "image", url: "data:image/png;base64,AAAA" },
      { id: "vo_0", kind: "audio", url: "data:audio/wav;base64,AAAA" },
      { id: "vo_1", kind: "audio", url: "data:audio/wav;base64,AAAA" },
      { id: "vo_2", kind: "audio", url: "data:audio/wav;base64,AAAA" },
    ],
    ...(withCast ? { cast: { presenter: { variant: "presenter_maya", mode: "auto" } } } : {}),
    beats: [
      {
        id: "b0", archetype: "text_over_dimmed", keyword: "ALIEN ON EARTH", body: "Look at this strange creature.",
        duration_ms: 4000, layout: "center", visual: { asset_id: "img_0", fit: "cover" }, audio: { asset_id: "vo_0" },
        word_times: words(["Look", "at", "this", "strange", "creature."]),
        presenter: { shot: "presenter", expression: "focused", energy: 1.1, actions: [{ name: "wave", at: 1.0 }], lipsync: "0:rest,0.1:D_T_N,0.2:AH_AA,0.45:EE_IH,0.7:rest" },
      },
      {
        id: "b1", archetype: "broll_montage", duration_ms: 3000, audio: { asset_id: "vo_1" },
        layers: [{ role: "background", asset_id: "img_1", kind: "image", in: 0, out: null }],
        word_times: words(["It", "escapes."]),
        presenter: { shot: "corner", expression: "surprised", actions: [{ name: "react", at: 0.3 }], lipsync: "0:rest,0.1:EE_IH,0.4:rest" },
      },
      {
        id: "b2", archetype: "text_over_dimmed", keyword: "THE END", body: "Thanks.", duration_ms: 2000, layout: "center",
        audio: { asset_id: "vo_2" }, presenter: { shot: "off" },
      },
    ],
  } as SceneDoc;
}

function all(nodes: Node[]): Node[] {
  return nodes.flatMap((n) => [n, ...all(n.children ?? [])]);
}

describe("compileSceneToProject — character presenter", () => {
  it("adds no character when the scene has no cast (existing behaviour preserved)", () => {
    const p = compileSceneToProject(scene(false));
    const nodes = all(p.comps[p.rootCompId].root);
    expect(nodes.some((n) => n.kind === "character")).toBe(false);
    expect(p.comps[p.rootCompId].root[0].name).not.toContain("presenter");
  });

  it("stages presenter and corner shots as ordinary character nodes", () => {
    const p = compileSceneToProject(scene(true));
    const comp = p.comps[p.rootCompId];
    const chars = all(comp.root).filter((n) => n.kind === "character");
    expect(chars).toHaveLength(2);
    const [main, corner] = chars;
    expect(comp.root[0].name).toBe("Beat 1 · presenter");
    expect(main.props.variant).toBe("presenter_maya");
    expect(JSON.parse(main.props.lipsync as string)).toEqual([{ a: "vo_0", c: "0:rest,0.1:D_T_N,0.2:AH_AA,0.45:EE_IH,0.7:rest" }]);
    expect(main.channels.length).toBeGreaterThan(10); // baked performance
    expect(main.channels.every((c) => c.path.startsWith("props.") || c.path === "opacity" || c.path.startsWith("transform."))).toBe(true);
    // Corner inset is smaller and sits inside the footage beat.
    expect(corner.transform.scale.x).toBeLessThan(main.transform.scale.x);
    expect(comp.root[1].children!.includes(corner)).toBe(true);
    // Right-side placements are mirrored so gestures reach toward the content.
    expect(corner.props.flip).toBe(true);
    expect(main.props.flip).toBeUndefined(); // portrait: centred, unmirrored
    // Editing a keyframe must not silently move the base transform (no shared objects).
    const posCh = main.channels.find((c) => c.path === "transform.position")!;
    expect(posCh.keys.every((k) => k.value !== main.transform.position)).toBe(true);
    expect(JSON.parse(corner.props.lipsync as string)[0].a).toBe("vo_1");
    // "off" beat compiles as before.
    expect(comp.root[2].name).not.toContain("presenter");
    expect(all([comp.root[2]]).some((n) => n.kind === "character")).toBe(false);
  });

  it("is deterministic and schema-valid (save/open round trip)", () => {
    const a = compileSceneToProject(scene(true));
    const b = compileSceneToProject(scene(true));
    const perf = (p: typeof a) => all(p.comps[p.rootCompId].root).filter((n) => n.kind === "character").map((n) => n.channels.map((c) => [c.path, c.keys]));
    expect(JSON.stringify(perf(a))).toBe(JSON.stringify(perf(b)));
    const parsed = ProjectSchema.safeParse(JSON.parse(JSON.stringify(a)));
    expect(parsed.success).toBe(true);
  });

  it("degrades gracefully with missing assets and bad presenter data", () => {
    const s = scene(true);
    // Presenter beat with no footage and no VO; corner beat whose VO asset is
    // missing, with a malformed lip-sync string and unknown expression/action.
    delete (s.beats[0] as { visual?: unknown }).visual;
    delete (s.beats[0] as { audio?: unknown }).audio;
    s.beats[1].audio = { asset_id: "vo_missing" };
    s.beats[1].presenter = { shot: "corner", expression: "no_such_face", actions: [{ name: "no_such_move", at: 0.2 }], lipsync: "garbage::,," };
    const p = compileSceneToProject(s);
    const comp = p.comps[p.rootCompId];
    const chars = all(comp.root).filter((n) => n.kind === "character");
    expect(chars).toHaveLength(2);
    expect(chars[0].props.lipsync ?? "").toBe(""); // no VO -> no lip-sync reference
    // No footage: the panel becomes a text card with the beat's body copy.
    const cardText = all([comp.root[0]]).filter((n) => n.kind === "text" && n.name.includes("presenter card")).map((n) => n.props.text).join(" ");
    expect(cardText).toBe("Look at this strange creature.");
    expect(chars[1].props.lipsync ?? "").toBe("");
    expect(ProjectSchema.safeParse(JSON.parse(JSON.stringify(p))).success).toBe(true);
    const reg = createRegistry();
    for (const f of [0, 30, 90, 140]) expect(() => evaluateComposition(comp, toFrame(f), reg)).not.toThrow();
    // The presenter still renders (character shapes present) on the footage-less beat.
    expect(evaluateComposition(comp, toFrame(30), reg).nodes.some((n) => String(n.id).includes(":head"))).toBe(true);
  });

  it("evaluates through the real evaluator, mouth following the VO clip position", () => {
    const p = compileSceneToProject(scene(true));
    const comp = p.comps[p.rootCompId];
    const reg = createRegistry();
    const mouthOpenAt = (frame: number) =>
      evaluateComposition(comp, toFrame(frame), reg).nodes.some((n) => String(n.id).endsWith(":head.mouth.in"));
    // VO 0 starts at frame 0; AH_AA at 0.2–0.45 s of the file -> frame 9 open, frame 1 closed.
    expect(mouthOpenAt(9)).toBe(true);
    expect(mouthOpenAt(0)).toBe(false); // (frame 1 already anticipates the first consonant)
    // Drag the VO clip 15 frames later: the open mouth moves with it.
    const vo = comp.audioTracks!.find((t) => t.assetId === "vo_0")!;
    vo.startFrame += 15;
    expect(mouthOpenAt(9)).toBe(false);
    expect(mouthOpenAt(24)).toBe(true);
  });
});
