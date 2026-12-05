// apps/editor/src/persistence/scene-import-lecture-hall.test.ts
//
// Lecture-hall stage (./lecture-hall.ts) compiled through compileSceneToProject.
// Locks in: deliberate layouts for both orientations; the camera's framing
// keys are held (hard cuts) and follow the stage plan; screen slides and
// one-word captions are timed from the plan; the presenter is optional; the
// result is schema-valid and evaluates; other archetypes are untouched.
import { describe, expect, it } from "vitest";
import { evaluateComposition, toFrame, type Node } from "core";
import { ProjectSchema } from "schema";
import { compileSceneToProject, type SceneDoc } from "./scene-import";
import { createRegistry } from "../bootstrap/register-kinds";
import { framingCamera, hallLayout, hallBackdropSvg, hallFrontSvg } from "./lecture-hall";

function all(nodes: Node[]): Node[] {
  return nodes.flatMap((n) => [n, ...all(n.children ?? [])]);
}

const stage = {
  title: "THE STORE",
  slides: [
    { kind: "image", in: 0, out: 2000, query: "vintage grocery", asset_id: "img_0", stamp: "1937" },
    { kind: "figure", in: 2000, out: 3500, text: "38%", label: "more sales" },
    { kind: "compare", in: 3500, out: 6000, query: "old cart", query_b: "new cart", asset_id: "img_1", asset_id_b: "img_2" },
  ],
  shots: [
    { framing: "wide", in: 0, out: 1500 },
    { framing: "screen", in: 1500, out: 3000 },
    { framing: "presenter", in: 3000, out: 4500 },
    { framing: "medium", in: 4500, out: 6000 },
  ],
  captions: [
    { text: "1937", in: 100, out: 900, kind: "number" },
    { text: "SALES", in: 2100, out: 2900, kind: "word" },
    { text: "NOBODY", in: 3100, out: 4000, kind: "word" },
  ],
};

function scene(opts: { cast: boolean; width?: number; height?: number }): SceneDoc {
  const { cast, width = 1080, height = 1920 } = opts;
  return {
    video_id: "lh", schema: "scene/2.0", fps: 30, width, height, brand: "SeaBytes",
    palette: { accent: "#e0a030", bg: "#09090b", fg: "#f4f2ef" },
    assets: [
      { id: "img_0", kind: "image", url: "data:image/png;base64,AAAA" },
      { id: "img_1", kind: "image", url: "data:image/png;base64,AAAA" },
      { id: "img_2", kind: "image", url: "data:image/png;base64,AAAA" },
      { id: "vo_0", kind: "audio", url: "data:audio/wav;base64,AAAA" },
      { id: "vo_1", kind: "audio", url: "data:audio/wav;base64,AAAA" },
    ],
    ...(cast ? { cast: { presenter: { variant: "presenter_maya", mode: "auto" } } } : {}),
    beats: [
      {
        id: "s1", archetype: "lecture_hall", keyword: "THE STORE", duration_ms: 6000, transition: "cut",
        audio: { asset_id: "vo_0" }, stage,
        ...(cast ? { presenter: { shot: "stage", expression: "focused", actions: [{ name: "present", at: 2.0 }],
          segments: [{ start: 0, end: 3, expression: "focused" }, { start: 3, end: 6, expression: "skeptical" }],
          lipsync: "0:rest,0.2:AH_AA,0.5:rest" } } : {}),
      },
      {
        id: "s2", archetype: "text_over_dimmed", keyword: "THE END", body: "Thanks.", duration_ms: 2000, layout: "center",
        audio: { asset_id: "vo_1" },
      },
    ],
  } as unknown as SceneDoc;
}

const hall = (p: ReturnType<typeof compileSceneToProject>) => p.comps[p.rootCompId].root[0];

describe("lecture hall — layout", () => {
  it("composes both orientations deliberately", () => {
    for (const [W, H] of [[1920, 1080], [1080, 1920]]) {
      const L = hallLayout(W, H);
      const s = L.screen, pod = L.podium;
      // Everything inside the frame; screen above the caption band.
      for (const b of [s, pod]) {
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.y).toBeGreaterThanOrEqual(0);
        expect(b.x + b.w).toBeLessThanOrEqual(1);
        expect(b.y + b.h).toBeLessThanOrEqual(1);
      }
      expect(s.y + s.h).toBeLessThan(L.captionY);
      if (L.landscape) {
        // Screen left, presenter right — side by side.
        expect(s.x + s.w).toBeLessThan(pod.x);
      } else {
        // Screen on top, presenter below.
        expect(s.y + s.h).toBeLessThan(pod.y);
        expect(s.w).toBeGreaterThan(0.8);
      }
    }
  });

  it("keeps the screen out of the portrait presenter close-up", () => {
    const L = hallLayout(1080, 1920);
    const cam = framingCamera("presenter", L, true);
    const top = cam.cy - 0.5 / cam.z;   // first visible frame row, in layout units
    expect(top).toBeGreaterThan(L.screen.y + L.screen.h);
  });

  it("produces valid SVG data URLs for both layers", () => {
    for (const has of [true, false]) {
      for (const url of [hallBackdropSvg(1080, 1920, "#e0a030", has), hallFrontSvg(1920, 1080, "#e0a030", has)]) {
        expect(url.startsWith("data:image/svg+xml,")).toBe(true);
        const svg = decodeURIComponent(url.slice("data:image/svg+xml,".length));
        expect(svg).toMatch(/^<svg [^>]*width="\d+" height="\d+"/);
        expect(svg.endsWith("</svg>")).toBe(true);
      }
    }
  });
});

describe("compileSceneToProject — lecture hall", () => {
  it("builds the stage: camera group, slides, captions, presenter", () => {
    const p = compileSceneToProject(scene({ cast: true }));
    const g = hall(p);
    expect(g.name).toBe("Beat 1 · lecture hall");
    const nodes = all([g]);
    const chars = nodes.filter((n) => n.kind === "character");
    expect(chars).toHaveLength(1);
    expect(JSON.parse(chars[0].props.lipsync as string)[0].a).toBe("vo_0");
    // Slide images reference the resolved assets; the compare uses both.
    const imgAssets = nodes.filter((n) => n.kind === "image").map((n) => (n as unknown as { source: { assetId: string } }).source.assetId);
    expect(imgAssets).toEqual(expect.arrayContaining(["img_0", "img_1", "img_2", "bg_hall", "bg_hall_front"]));
    // Captions: one text node per caption, timed from the plan.
    const caps = nodes.filter((n) => n.kind === "text" && n.name.includes("caption") && !n.name.includes("bg"));
    expect(caps.map((n) => n.props.text)).toEqual(["1937", "SALES", "NOBODY"]);
    expect(caps[1].time.start).toBe(Math.round(2.1 * 30));
    // Slide text and the stamp appear.
    const texts = nodes.filter((n) => n.kind === "text").map((n) => String(n.props.text));
    expect(texts).toEqual(expect.arrayContaining(["38%", "1937"]));
  });

  it("cuts the camera on the plan's shot boundaries (held keys)", () => {
    const p = compileSceneToProject(scene({ cast: true }));
    const cam = all([hall(p)]).find((n) => n.kind === "group" && n.channels.some((c) => c.path === "transform.scale"))!;
    expect(cam).toBeDefined();
    const scale = cam.channels.find((c) => c.path === "transform.scale")!;
    const frames = scale.keys.map((k) => k.frame as number);
    for (const ms of [1500, 3000, 4500]) expect(frames).toContain(Math.round((ms / 1000) * 30));
    // A cut is a "hold" key, never an interpolated zoom across a boundary.
    expect(scale.keys.some((k) => k.interp === "hold")).toBe(true);
  });

  it("works without a presenter (no character, audience view)", () => {
    const p = compileSceneToProject(scene({ cast: false }));
    const nodes = all([hall(p)]);
    expect(nodes.some((n) => n.kind === "character")).toBe(false);
    expect(nodes.some((n) => n.kind === "image" && (n as unknown as { source: { assetId: string } }).source.assetId === "bg_hall_np")).toBe(true);
  });

  it("is schema-valid, deterministic and evaluates in both orientations", () => {
    const reg = createRegistry();
    for (const [width, height] of [[1080, 1920], [1920, 1080]]) {
      const a = compileSceneToProject(scene({ cast: true, width, height }));
      const b = compileSceneToProject(scene({ cast: true, width, height }));
      const strip = (x: typeof a) => JSON.stringify(all(x.comps[x.rootCompId].root).map((n) => [n.kind, n.name, n.time, n.channels.map((c) => c.keys)]));
      expect(strip(a)).toBe(strip(b));
      expect(ProjectSchema.safeParse(JSON.parse(JSON.stringify(a))).success).toBe(true);
      const comp = a.comps[a.rootCompId];
      for (const f of [0, 50, 100, 170, 200]) expect(() => evaluateComposition(comp, toFrame(f), reg)).not.toThrow();
    }
  });

  it("leaves the following non-stage beat compiled as before", () => {
    const p = compileSceneToProject(scene({ cast: true }));
    const second = p.comps[p.rootCompId].root[1];
    expect(second.name).not.toContain("lecture hall");
    expect(all([second]).some((n) => n.kind === "character")).toBe(false);
  });
});
