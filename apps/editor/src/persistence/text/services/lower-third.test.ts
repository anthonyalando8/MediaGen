// A sentence routed to the lower third (`text_intent: "lower_third"`) used to
// render as ONE line that ran off the right edge of the frame once the font hit
// its floor. It must now wrap inside the frame, and drop *emphasis* markers.
import { describe, expect, it } from "vitest";
import { lowerThirdNodes } from "./nodes";
import { measureText } from "./measure";

const W = 1080;
const H = 1920;
const WHITE = { l: 1, c: 0, h: 0 };
const RED = { l: 0.6, c: 0.2, h: 25 };
const SENTENCE =
  "An octopus does not centralize conscious thought, distributing five hundred million *neurons* across eight completely semi-autonomous limbs.";

type TextLike = { kind: string; name: string; transform: { position: { x: number; y: number } }; props: Record<string, any> };

function labels(nodes: unknown[]): TextLike[] {
  return (nodes as TextLike[]).filter((n) => n.kind === "text");
}
function labelText(n: TextLike): string {
  const p = n.props;
  if (typeof p.text === "string") return p.text;
  return (p.spans ?? []).map((s: { text: string }) => s.text).join("");
}
function fontSize(n: TextLike): number {
  const p = n.props;
  return Number(p.fontSize ?? p.spans?.[0]?.fontSize);
}

describe("lowerThirdNodes", () => {
  it("keeps a short label on a single line", () => {
    const ls = labels(lowerThirdNodes("Dr. Jane Doe · Marine Biologist", 0, 90, W, H, WHITE, RED));
    expect(ls).toHaveLength(1);
    expect(ls[0].name).toBe("Lower third label");
  });

  it("wraps a long sentence so no line leaves the frame", () => {
    const nodes = lowerThirdNodes(SENTENCE, 0, 240, W, H, WHITE, RED);
    const ls = labels(nodes);
    expect(ls.length).toBeGreaterThan(1);
    for (const l of ls) {
      const right = l.transform.position.x + measureText(labelText(l), fontSize(l), 700);
      expect(right).toBeLessThanOrEqual(W);
      expect(l.transform.position.y).toBeGreaterThan(H * 0.5);
      expect(l.transform.position.y + fontSize(l)).toBeLessThan(H);
    }
    // Every word survives the wrap, with emphasis markers removed.
    expect(ls.map(labelText).join(" ")).toBe(SENTENCE.replace(/\*/g, ""));
  });

  it("sizes the backing bar to contain every wrapped line", () => {
    const nodes = lowerThirdNodes(SENTENCE, 0, 240, W, H, WHITE, RED) as unknown as TextLike[];
    const bar = nodes.find((n) => n.kind === "shape")!;
    const top = bar.transform.position.y;
    const bottom = top + Number(bar.props.height);
    for (const l of labels(nodes)) {
      expect(l.transform.position.y).toBeGreaterThanOrEqual(top);
      expect(l.transform.position.y + fontSize(l)).toBeLessThanOrEqual(bottom);
    }
  });
});
