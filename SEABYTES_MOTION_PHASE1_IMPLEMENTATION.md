# SeaBytes Motion Phase 1A/1B Implementation

**Date:** 2026-09-01  
**Scope:** current-contract baseline, diagnostics, compiler unification, role-based motion, lifecycle motion, tests, and non-pixel visual verification. Phase 2 features were not implemented.

## Baseline repository state

- Branch: `feature/captions`
- Baseline commit: `536611224de08721586c342385ac6c9ca5c38801`
- The repository was dirty before this phase. Pre-existing changes covered audio playback/export, `scene-import.ts`, media resolution, `scene_export.py`, server QC, Ken Burns, image fitting, and associated tests.
- No files were reset, reverted, or overwritten from Git. Phase 1 was layered onto the working tree.
- No commit was created.

The pre-edit dirty inventory is preserved in the session evidence and included modified files under `apps/editor/src/audio`, `scene-import.ts`, `apps/python/src/{media_resolve,scene_export,server,verify_watchability}.py`, `packages/{core,export,motion,nodekinds}`, plus new focused tests.

## What changed

### Compiler unification

`COMPILE_TEXT_OVER_DIMMED_VIA_LAYERS` is now enabled. All modern documents with `layers[]`, including `text_over_dimmed`, compile through `buildBeatGroupFromLayers()`. `buildBeatGroup()` remains only as an isolated compatibility path for old scene documents without layer data.

This is more than a flag flip:

- Layer role inference and shared lifecycle motion are applied in the unified path.
- Camera motion was removed from the modern beat group and placed on media/primary/support children.
- Group transforms are reserved for pattern interrupts and transition handoff.
- Old no-layer documents retain their historical group-camera semantics.
- Per-shot movement and terminal-key reachability use the same end-exclusive timing rules across archetypes.

### Role-to-motion mapping

| Existing scene layer role | Compiler motion role | Behavior |
|---|---|---|
| `background` | media | Brief opacity entry, settle, subtle continuous camera/breath, exit unless transition hands off |
| `foreground` | primary/support | Independent camera motion; PiP/support gets deterministic delayed entry |
| `text`, `lower_third` | text | Existing representation-owned reveal/emphasis; no inherited camera movement |
| `scrim` | scrim | Follows layer timing/layout via opacity; no camera transform |
| `shape`, `icon`, `overlay` | support | Existing reveal; role available to diagnostics and future preset consolidation |
| beat group | group | Entry opacity, pattern interrupt, complete-beat transition handoff only |

This prevents captions and media from moving in lockstep and avoids parent/child double application.

### Motion lifecycle

Generated media layers now receive deterministic phases:

1. Entry opacity over 3–8 frames.
2. Settled visible state.
3. Camera-intent continuous transform, or a 3.5% long-form media-only breath for >6-second static beats.
4. Exit opacity on the last visible frames, or transition overlap handoff.

Supporting layers receive a deterministic index-based delay. `intentional_hold` and `layer.animation.intentional_hold` suppress continuous motion without suppressing diagnostics or entry readability.

Terminal keys now land at `start + duration - 1`. The manifest exposed keys at the exclusive end frame in camera, handheld, scrim, and Ken Burns curves; these were corrected rather than waived.

## Diagnostic manifest

Two complementary manifests now exist:

- Python generation writes `generation_manifest.json` beside `scene.json` in every live run.
- Editor compilation produces `seabytes/motion-manifest/1` through `buildSceneMotionManifest()`. `compileGeneratedSceneWithManifest()` returns it, and the AI modal stores the latest JSON in `localStorage` under `seabytes:last-motion-manifest` and logs it.

The compilation manifest includes:

- video/beat identity, archetype, duration, layout/layer roles;
- camera, transition, pattern-interrupt, text and per-layer motion intent;
- created nodes, inferred role, channels, key ranges and visibility ranges;
- unreachable and constant animations;
- pixel-relevant channel classification;
- unsupported fields and dropped capabilities;
- entry, settle, internal, exit/handoff phase evidence;
- independent moving roles, static intervals and motion families;
- asset relevance and duplicate asset use;
- warning/repair/rejection/allowed disposition vocabulary.

The manifest is deterministic (`generatedAt` is fixed for fixture stability) and read-only with respect to the compiled project.

## Quality guards

Observable warnings were added for:

- unsupported generated fields;
- dropped capabilities;
- constant-value channels;
- keys outside visibility;
- non-static intent with no pixel-relevant sampled change;
- >6-second beat without internal/continuous motion;
- >10-second beat without `intentional_hold`;
- more than two adjacent identical camera families;
- one layout family above 45% for videos with at least eight beats;
- asset relevance below 0.60 and reroll warning below 0.45;
- duplicate assets.

External asset quality remains warning-only, so provider scarcity does not make generation unusable. Near-duplicate detection uses the existing resolver token penalties; the compilation manifest can prove exact duplicate IDs but cannot reconstruct provider similarity tokens not carried into `scene.json`.

## Deterministic current-tree samples

Live provider/TTS/network generation was not used because credentials, provider determinism, and browser execution were not guaranteed. Two realistic deterministic fixtures were generated instead:

- Short explainer: “How water pressure moves through a valve,” 6 beats, 29.8 seconds.
- Calm long-form explainer: “How a city water system moves water from reservoir to tap,” 16 beats, 129.1 seconds.

Each preserves:

- `script.json`
- `timeline.json`
- `scene.json`
- `resolved-assets.json`
- `compiled-project.json`
- `compilation-manifest.json`
- `generation.log`
- `render-tree-contact-sheet.json`

The contact-sheet equivalent samples before entry, during entry, settled, mid-beat, internal event, exit, and transition overlap. It contains sampled RenderTree matrices/opacities/transition progress, not invented pixels.

## Before/after measurements

| Metric | Before | After | Evidence |
|---|---:|---:|---|
| Unsupported/dropped capabilities | Not observable/numerically unknown | 0 / 0 in both fixtures | Compilation manifests |
| Unreachable keyframes | Not automatically reported | 0 short, 0 long | Manifest caught and drove exclusive-end repair |
| Constant-value motion intents | Not automatically reported | 0 short, 0 long | Compilation manifests |
| Maximum unintentional static interval | Long samples had 9.43–10.75s single-composition beats; exact pixel-static interval unmeasured | 0 flagged intervals in deterministic fixtures | Every applicable fixture beat has reachable internal/continuous media change |
| Meaningful internal motion events | Not measurable from old artifacts; mostly one scene change per narration beat | 6/6 short, 16/16 long beats with reachable internal/continuous motion | Per-beat phase manifest |
| Adjacent repeated motion families | No guard | 0 warnings in fixtures | Manifest diagnostics |
| Independently moving layer roles | Camera commonly moved complete group; legacy media differed from layer archetypes | Media and text have independent matrices; scrim remains layout-timed | Cross-stage tests and RenderTree samples |
| Compiler paths | 2 active behavioral paths | 1 modern layer path + isolated old-document fallback | Dispatch and cross-archetype tests |
| Renderer tests | 84/86 | 86/86 | Full renderer suite |
| Export tests | 28 passed; orchestration suite failed collection | 35/35 | Export Vitest setup + suite |
| Preview/export parity | Unproven | Unproven | No real browser/GPU/MP4 frame comparison |

The “meaningful internal motion” count here means a reachable, pixel-relevant, independently assigned visual transform over a substantial portion of the beat. It does not claim semantic creativity.

## Tests added or strengthened

- Cross-archetype equivalent media motion for `text_over_dimmed` and layer archetypes.
- Independent text/media transforms.
- Correct role targeted by camera intent.
- Entry, settle, continuous, and exit/handoff phase reporting.
- Constant channel, unreachable key, unsupported field, static and repetition detection.
- Generated scene → project → sampled RenderTree.
- Transition overlap through the core evaluator.
- Diagnostics do not mutate authored projects.
- Deterministic artifact generation test.
- Existing renderer text tests updated for the real per-run slot container hierarchy.
- Export and editor Node-20 Pixi feature-detection setup (`navigator`).
- Transition resolver tests updated for its required per-node cache key.
- Transition shader structural test aligned to Pixi's implicit `uTexture` FROM sampler.
- Viewport padding expectation aligned with the documented 32px safe padding.

## Verification results

- Editor: **43 files, 304/304 tests passed**.
- Renderer WebGL: **86/86 passed**.
- Export: **35/35 passed**.
- Core: **43/43 passed**.
- Motion: **15/15 passed**.
- Effects: **17/17 passed**.
- Other Turborepo packages passed in the full run; packages without tests exited successfully with `--passWithNoTests`.
- Monorepo build: **18/18 packages passed**.
- Python tests: **not run**. The available Python 3.13 interpreter reports `No module named pytest`. This is an environment dependency, not represented as a pass.

## Files changed by Phase 1

Principal implementation files:

- `apps/editor/src/persistence/scene-import.ts`
- `apps/editor/src/persistence/scene-motion-manifest.ts`
- `apps/editor/src/persistence/scene-generate.ts`
- `apps/editor/src/persistence/text/scene-types.ts`
- `apps/editor/src/components/AISceneModal.tsx`
- `apps/python/src/scene_export.py`
- `packages/motion/src/presets/ken-burns.ts`

Verification/test infrastructure:

- `apps/editor/scripts/generate-motion-phase1-artifacts.ts`
- `apps/editor/src/persistence/scene-motion-phase1.test.ts`
- `apps/editor/src/persistence/motion-phase1-artifacts.test.ts`
- `apps/editor/vitest.config.ts`, `apps/editor/vitest.setup.ts`
- `packages/export/vitest.config.ts`, `packages/export/vitest.setup.ts`
- renderer, transition, motion, effects, viewport, and text-representation tests/helpers noted above.

Existing user-edited audio/media/server/image files were preserved.

## Visual verification

Repeatable command:

```text
pnpm --filter editor motion:artifacts
```

Artifacts live under `artifacts/motion-phase1/{short,long}`. The sampled trees prove:

- text exists at sampled frames;
- media transforms change independently;
- entry and exit opacity values change within visibility;
- transition overlap produces a `transitionGroup` with progress;
- no fixture keyframes are unreachable or constant.

Real preview/export pixel parity, decoded MP4 video advancement, effects appearance, and final A/V drift remain unproven because no real browser/WebGL/WebCodecs run was available.

## Known limitations and Phase 2 readiness

- This phase infers roles from existing layer roles; it does not understand semantic subjects.
- Static long-form beats get a restrained media breath, not a new explanatory event.
- The generator-side manifest records represented intent; only the editor-side manifest proves compiled reachability.
- Compilation diagnostics are stored as the latest browser manifest, not uploaded back to the Python run directory.
- Caption overflow is observable through existing fitting warnings but is not yet normalized into the motion manifest.
- Exact near-duplicate asset similarity is unavailable after provider tokens are discarded.
- Browser pixel parity and Python tests remain outstanding environment tasks.

The repository is ready for a separately authorized Phase 2 at the contract/compiler level: current scene capabilities now have consistent reachability, independent roles, deterministic lifecycle motion, and machine-readable evidence. Phase 2 should not begin until real-browser preview/export parity is added to CI and the Python test dependency is restored.
