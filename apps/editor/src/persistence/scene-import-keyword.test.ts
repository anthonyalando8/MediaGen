// apps/editor/src/persistence/scene-import-keyword.test.ts
//
// A text_over_dimmed beat on the layer path re-emits its keyword headline as
// "legacy chrome". When its text_intent selects a representation that
// typesets the keyword itself (e.g. "title" → hero-title), the keyword must
// be drawn once, not twice. Caption-type intents keep the chrome headline.
import { describe, expect, it } from "vitest";
import type { Node } from "core";
import { compileSceneToProject, type SceneDoc } from "./scene-import";

function scene(textIntent: string): SceneDoc {
  return {
    video_id: "k", schema: "scene/2.0", fps: 30, width: 1080, height: 1920, brand: "",
    palette: { accent: "#4ab0f5", bg: "#09090b", fg: "#f4f2ef" },
    assets: [{ id: "img_0", kind: "image", url: "data:image/png;base64,AAAA" }],
    beats: [{
      id: "b0", archetype: "text_over_dimmed", keyword: "weathered stone tower", text_intent: textIntent,
      body: "Today that weathered stone tower stands silent against the salt spray.",
      duration_ms: 4000, layout: "center",
      layers: [
        { role: "background", asset_id: "img_0", kind: "image", in: 0, out: null },
        { role: "scrim", shape: "rect", opacity: 0.4, in: 0, out: 4000 },
        { role: "text", text: "Today that weathered stone tower stands silent against the salt spray.", reveal: "fade", in: 0, out: 4000 },
      ],
    }],
  } as unknown as SceneDoc;
}

const textNodes = (nodes: Node[]): Node[] =>
  nodes.flatMap((n) => [...(n.kind === "text" ? [n] : []), ...textNodes(n.children ?? [])]);

describe("text_over_dimmed keyword is drawn once", () => {
  it("title intent: the representation's headline replaces the chrome headline", () => {
    const p = compileSceneToProject(scene("title"));
    const nodes = textNodes(p.comps[p.rootCompId].root);
    expect(nodes.filter((n) => n.name === "b0 · keyword")).toHaveLength(0);
    // The hero title typesets the keyword itself (possibly over several lines).
    const joined = nodes.map((n) => String(n.props.text)).join(" ").toLowerCase();
    expect(joined.startsWith("weathered stone tower")).toBe(true);
  });

  it("caption intent: the chrome headline stays", () => {
    const p = compileSceneToProject(scene("caption"));
    const nodes = textNodes(p.comps[p.rootCompId].root);
    expect(nodes.filter((n) => n.name === "b0 · keyword")).toHaveLength(1);
  });
});
