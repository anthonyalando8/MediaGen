import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { generateMotionPhase1Artifacts } from "../../scripts/generate-motion-phase1-artifacts";

describe("Phase 1 deterministic verification artifacts", () => {
  it("writes short/long scenes, compiled projects, manifests and sampled RenderTrees", () => {
    generateMotionPhase1Artifacts();
    for (const kind of ["short", "long"]) {
      for (const name of ["script.json", "timeline.json", "scene.json", "resolved-assets.json", "compiled-project.json", "compilation-manifest.json", "render-tree-contact-sheet.json", "generation.log"]) {
        expect(existsSync(resolve(process.cwd(), "..", "..", "artifacts", "motion-phase1", kind, name))).toBe(true);
      }
    }
  });
});
