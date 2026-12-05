# SeaBytes Automatic Video Generation — Forensic Motion and Watchability Audit

**Audit date:** 2026-09-01  
**Scope:** investigation only; no production fixes were made  
**Repository state:** the working tree already contained uncommitted changes in generation, import, media, audio, motion, and export files. This report evaluates that working tree as found. Historic generated runs predate at least some of those edits, so artifact evidence and present-code reachability are identified separately.

## 1. Executive summary

SeaBytes can render substantially better motion than its automatic pipeline currently authors. The weak output is not primarily caused by one broken WebGL primitive. It is caused by a narrow, lossy creative contract followed by hard-coded compilation into a small fraction of the editor's vocabulary, compounded by long narration-sized beats, repetitive full-screen stock treatment, weak asset relevance, and inadequate end-to-end quality gates.

The normal automatic path does not generate editor-native nodes, channels, masks, effects, or compositions. It generates a higher-level `scene/3.0` beat document. `compileSceneToProject()` then invents the actual channels and nodes from a handful of strings (`camera`, `transition`, `pattern_interrupt`, `archetype`, `text_intent`). This is a sensible architectural boundary, but the current intermediate representation has almost no semantic choreography: no visual event timeline, attention target, relationship graph, camera subject, motion role, exit plan, beat markers, or continuous-action specification. Consequently, the compiler can only apply generic zooms, fades, group moves, and templated text reveals.

The five highest-impact causes are:

1. **Narration beat equals visual scene.** Long-form samples average 7.71–8.34 seconds per beat, with maxima of 9.43–10.75 seconds. A beat usually receives one stock asset and one templated composition, so semantic and visual event density is far below narration density.
2. **The generated motion contract is categorical, not choreographic.** The LLM emits labels such as `push_in`, `fade`, and `slam`; deterministic code turns them into generic curves. There is no representation of what should move, why, toward what, or on which spoken word.
3. **Automatic generation reaches only a small fraction of editor capability.** Four manual motion presets exist in `MotionPanel`, dozens of registered effects exist, and core supports spans, masks, parenting, precomps, effect animation, and Bézier channels. Automatic import directly uses only Ken Burns plus hard-coded camera/pattern curves, a small transition mapping, and a theme/effect subset.
4. **Structural variety is still dominated by stock-plus-text.** In two long-form runs, `text_over_dimmed` occupies 13/24 and 13/25 beats. The most common layer signature is `background+scrim+text` (14 beats in each run). Newer layer archetypes have no per-shot Ken Burns at all; they move only at group level.
5. **Quality assurance proves mechanics, not final watchability.** There are isolated evaluator/import tests, but no generated-video golden sequence, motion-density gate, unsupported-field report, semantic-change metric, repetition gate, or browser preview/export frame comparison. Current renderer tests also have two text failures, and export orchestration tests fail to collect headlessly.

The most damaging confirmed correctness/design defect is the **split automatic compiler**: `text_over_dimmed` stays on the legacy compiler (`COMPILE_TEXT_OVER_DIMMED_VIA_LAYERS = false`) while other archetypes use the layer compiler, and the latter explicitly has “no per-shot motion.” This makes motion behavior depend on layout implementation path rather than visual intent. It is not the only reason videos are boring, but it is the clearest confirmed propagation defect in current code.

The largest unused capability is **semantic, multi-element and per-span choreography over the existing channel/effect system**. Core and WebGL can animate transforms, opacity, effects, nested transforms, and glyph runs, but generation mostly produces one camera label and word-color timing.

## 2. Current architecture

### Verified live path

```text
Editor: AISceneModal
  apps/editor/src/components/AISceneModal.tsx:350 generateScene()
    → apps/editor/src/persistence/scene-generate.ts:157
      POST /api/scene/generate
      poll /api/scene/status/{id}
      GET /api/scene/result/{id}
    → preview raw beat storyboard
    → AISceneModal.tsx:413 compileGeneratedScene()
      → scene-generate.ts:219 compileSceneToProject()
        → apps/editor/src/persistence/scene-import.ts:1391
          → Project / Composition / Node[] / AudioTrack[]
    → store.reset(project)
    → Viewport RAF
      → apps/editor/src/store/selectors.ts:39 evaluateComposition()
      → packages/core/src/evaluator/evaluate-composition.ts:17
      → evaluateNode() / sampleChannels() / transitions / effects
      → RenderTree
      → packages/renderer-webgl scene graph / Pixi

ExportWindow.tsx:249
  → packages/export/src/index.ts:191 exportToMp4()
  → virtual clock, one frame at a time
  → same evaluateComposition()
  → renderer.prepareFrame() (await video seek/load)
  → renderer.render()
  → Mediabunny CanvasSource (H.264) + offline audio (AAC)
```

### Python generation path

```text
POST /api/scene/generate                         server.py:428
  → background job                               server.py:_run_job
  → load format prompt/profile                   formats.py
  → generate_script()                            llm.py:521
     → generation.generate()                     generation.py:141
     → priority provider fallback
       Gemini / Ollama / OpenRouter / Groq       providers/*
     → parse, normalize, enforce type variety
     → deterministic assign_composition()
     → deterministic assign_text_intent()
     → profile validation, up to 3 attempts
  → TTS per narration beat                       tts.py / providers/elevenlabs_tts.py
  → transcript/captions                          captions/captions.py
  → word-sync timeline                           captions/timeline.py:102
  → build_scene()                                scene_export.py:796
     → _build_beat_contracts()                   visuals.py:488
     → synthesize archetype layers
     → resolve_visual()                          media_resolve.py:438
     → embed stock images/videos and beat WAVs
     → music automation / BGM
     → scene.json
  → optional run QC                              server.py:_run_qc_safely
  → result endpoint                              server.py:496
```

### Alternate and legacy paths

- `apps/python/src/main.py` is a CLI using the same script → TTS → timeline → `build_scene()` chain and writes workspaces under `apps/python/workspace/runs` when run from `apps/python`.
- `--rebuild --from scene` reuses prior audio/timeline and rebuilds only the scene document.
- `services/scene-gen/README.md` describes a legacy placeholder and is not the normal UI path.
- `apps/api` handles project/assets/transcoding, not AI scene generation.
- `apps/renderworker` is not the editor's current client-side MP4 export path.
- Inside import there are two active composition implementations: legacy `buildBeatGroup()` and `buildBeatGroupFromLayers()`. The compatibility flag at `scene-import.ts:72` keeps `text_over_dimmed` on the legacy path.

## 3. Actual generation flow: run `090_8804b887`

The existing run is a 26.36-second product explainer, “Stop Procrastinating with Sprintly,” with seven narration beats.

1. `script.json` contains rhetorical beat fields and narration.
2. Per-beat WAV files define actual duration; `timeline.json` attaches word timing.
3. `scene_export.build_scene()` produces `scene/3.0`, seven embedded voice assets and beat visuals. It does **not** emit editor channels.
4. Beat 1 contains `camera: push_in`, `transition: slam_cut`, `pattern_interrupt: slam`, `archetype: title_card`, and a `background+scrim+text` layer set. These are intentions, not executable curves.
5. Import maps `slam_cut → slam` (`scene-import.ts:139`), builds group-scale camera channels (`:246`), resolves the interrupt, and creates nodes through the layer compiler because the archetype is not `text_over_dimmed` (`:1492-1507`).
6. `evaluateNode()` time-gates and samples the absolute-frame channels, composes the group matrix, wraps effects, and evaluates children (`evaluate-node.ts:62`).
7. Preview and export call the same evaluator. Export additionally awaits `prepareFrame()` before capture (`packages/export/src/index.ts:233-241`), which is the intended fix for stale video textures.

What survives: beat duration, asset, categorical camera, mapped transition, mapped interrupt, text representation, word timing, VO, and music automation. What never existed: semantic sub-beats, object relationships, subject-aware crop trajectory, exit choreography, masks, nested compositions, animated diagram state, SFX cues, or low-level authored Bézier handles.

## 4. Capability/reachability matrix

Legend: **Full**, **Partial**, **Unreachable**, **Missing**, **Unknown**. “Export” means the static path supports it; only items explicitly noted as proven have pixel-level evidence.

| Capability | Editor/core | Auto-generated | Import | Evaluated | Preview | Export | Frequent/effective | Classification and evidence |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Position animation | Yes | label-derived | Yes | Yes | Yes | path yes | Limited | **Partial** — camera Y/jitter, Ken Burns drift, templated text offsets; no semantic paths (`cameraChannels`, `kenBurnsPreset`). |
| Scale animation | Yes | label-derived | Yes | Yes | Yes | path yes | Common/subtle | **Partial** — push/pull/snap/slam/Ken Burns; often whole-scene zoom. |
| Rotation animation | Yes | interrupt only | Yes | Yes | Yes | path yes | Rare | **Partial** — `tilt` interrupt; no routine object rotation. |
| Opacity animation | Yes | implicit | Yes | Yes | Yes | path yes | Common | **Full mechanically, weak creatively** — group/text entrances and word states. |
| Anchor-aware animation | Yes | No | Preserved for authored projects | Yes | Yes | path yes | No | **Implemented but unreachable** from generator. |
| Bézier interpolation | Yes | Compiler-created | Yes | Yes | Yes | path yes | Generic | **Partial** — easing exists, but LLM never specifies handles and many keys omit explicit handles. |
| Custom easing | Yes | No | Yes | Yes | Yes | path yes | No | **Implemented but unreachable** automatically. |
| Motion presets | 4 in UI | Not by ID | Ken Burns called directly | Yes | Yes | path yes | One family | **Partial** — `MotionPanel.tsx:19`; only `kenBurnsPreset` is reused by import. |
| Per-word text animation | Yes | word timings | Compiled as separate nodes | Yes | Yes | path yes | Common | **Operational but narrow** — highlight/reveal, not rich choreography. |
| Per-span text animation | Yes | No | Avoided | Yes | Yes | path yes | None | **Implemented but unreachable**; importer header cites scalar-only persistence schema and emits word nodes instead. |
| Staggered text | Yes/manual | Representation templates only | Yes | Yes | Yes | path yes | Some | **Partial** — deterministic template stagger, not narration-aware phrase choreography. |
| Text emphasis | Yes | `emphasis_times` / `text_intent` | Yes | Yes | Yes | path yes | Sparse | **Partial** — long runs had only 5/24 and 8/25 beats with timed emphasis. |
| Shape animation | Yes | Divider/scrim templates | Yes | Yes | Yes | path yes | Rare | **Partial** — basic reveal only. |
| Path/stroke animation | Shape paths exist | No | No generated contract | Geometry rendered | Yes | path yes | None | **Not implemented automatically**; no trim-path/stroke-progress language. |
| Image motion | Yes | Camera label | Legacy path yes | Yes | Yes | path yes | Generic | **Partial** — legacy gets Ken Burns; layer archetypes explicitly lack per-shot motion (`scene-import.ts:1351-1355`). |
| Video motion | Texture advances | Stock clips selected | Same transform treatment | Yes | Yes | awaited path | Infrequent long-form | **Partial** — 1 video in each long run; internal motion depends on asset. |
| Camera-like movement | Yes via group | 7 labels | Yes | Yes | Yes | path yes | Common but categorical | **Partial** — moves text and media together; no subject/camera model. |
| Parallax/depth | Manual preset exists | No | No | Core can transform layers | Yes | path yes | None | **Implemented but unreachable**. |
| Masks | Yes | No | No | PassSpec emitted | Renderer supports pass | path yes | None | **Implemented but unreachable**. |
| Groups/nested transforms | Yes | Beat group only | Yes | Yes | Yes | path yes | Structural | **Operational**, but generated hierarchy is shallow and templated. |
| Effects | ~44 registered | Small mapping/theme | Yes | Yes | Resolver supports | path yes | Limited | **Partial** — source comment identifies 40/44 formerly unreachable; current theme mapping broadens use but not semantic selection. |
| Effect animation | Yes | Interrupt ramps only | Yes | Yes | Yes | path yes | Rare | **Partial**. |
| Transitions | Built-ins | 7 categorical names | 6 mappings + cut | Yes with overlap | Yes | path yes | Mostly cuts | **Operational mechanically, ineffective distribution** — 18/24 and 21/25 cuts in long runs. |
| Transition overlap | Yes | Implied | Import extends outgoing tail | Yes | Yes | path yes | Only mapped transitions | **Operational** in isolated tests; no browser pixel parity proof. |
| Composition nesting | Yes | No | No generated precomps | Yes | Yes | path requires resolver | None | **Implemented but unreachable**. |
| Pattern interrupts | Mapped effects/channels | Yes, profile dependent | Yes | Yes | Yes | path yes | Zero in both long runs | **Partial/unreliably reached**. Focused importer tests pass. |
| Layout changes | Many archetypes | Deterministic assignment | Yes | Yes | Yes | path yes | Moderate | **Partial** — still dominated by stock/text; calm/format profiles may opt out. |
| Background movement | Yes | Camera/stock video | Legacy per-shot or group | Yes | Yes | path yes | Low-amplitude | **Partial**. |
| Decorative graphics | Shape support | Minimal | Template-specific | Yes | Yes | path yes | Rare | **Partial**. |
| Data visualizations | Basic stat/list text | Sometimes `items` | Static templates | Yes | Yes | path yes | Very rare | **Partial; charts genuinely missing**. |
| Asset changes within beat | Layers can be timed | Montage layers | Layer in/out honored | Yes | Yes | path yes | Rare | **Partial**. |
| Video speed changes | Type/editor lacks generated control | No | No | No verified path | Unknown | Unknown | None | **Not implemented** end-to-end. |
| Sound effects | Audio tracks possible | No SFX plan | No | Audio engine can mix tracks | Yes | Yes | None | **Implemented substrate, unreachable generation**. |
| Music ducking | Yes | Envelope generated | Preserved | Audio engine | Yes | export audio render | Current working tree | **Operational path**, focused audio tests not part of visual parity. |
| Beat synchronization | Word timing exists | No musical beat plan | Word timing preserved | Yes | Yes | path yes | Speech only | **Partial** — speech sync, not music-beat choreography. |
| Subject-aware crop/motion | No automatic vision metadata | No | No | N/A | N/A | N/A | None | **Missing**. |
| Connectors/process diagrams | Shapes possible manually | No semantic graph | No | N/A | N/A | N/A | None | **Missing automatically**. |

## 5. Evidence from generated artifacts

### Corpus

Five complete workspace runs were found; four representative runs were deeply counted. Runs `084` and `089` are long-form; `086` and `090` are short-form/product-style.

| Run | Beats | Runtime | Avg beat | Max beat | Dominant archetype | Cuts | Videos | Low-relevance visuals (<0.6) |
|---|---:|---:|---:|---:|---|---:|---:|---:|
| 084, “The Quiet Architect” | 24 | 184.99s | 7.71s | 9.43s | `text_over_dimmed` 13 | 18 | 1 | 20 |
| 086, “The Mile 20 Wall” | 6 | 36.07s | 6.01s | 7.02s | `text_over_dimmed` 3 | 2 | 0 | 5 |
| 089, “The Recall That Took Twelve Years” | 25 | 208.55s | 8.34s | 10.75s | `text_over_dimmed` 13 | 21 | 1 | 21 |
| 090, “Stop Procrastinating with Sprintly” | 7 | 26.36s | 3.77s | 4.46s | mixed | 3 | 3 | 5 |

Asset relevance is the resolver's own heuristic, not human judgment, but the distribution is still diagnostic: mean relevance was 0.36, 0.478, 0.47, and 0.413 respectively. The pipeline is accepting weak matches as the normal case.

### Representative source beat

```json
{
  "duration_ms": 8896,
  "archetype": "title_card",
  "camera": "static",
  "transition": "fade",
  "pattern_interrupt": null,
  "layers": [
    {"role":"background","kind":"image","animation":{"camera":"static"}},
    {"role":"scrim","shape":"rect","opacity":0.5},
    {"role":"text","text":"TALKING TO MACHINES","reveal":"fade"}
  ],
  "visual": {"kind":"image","relevance":0.55}
}
```

This is almost nine seconds of narration represented by a still, a scrim, and one title. `word_times` contains 23 words, but the layer is not a sequential explanation of those 23 words.

### Structural repetition

- Run 084: `background+scrim+text` occurs 14/24 times; solid background is specified on all 24 beats; no pattern interrupts; only two non-null composition mutations.
- Run 089: the same layer signature occurs 14/25 times; 24/25 backgrounds are solid; no pattern interrupts; 21 hard cuts.
- Camera labels vary more than pixels do. A group `push_in` and an image Ken Burns can both read as a slow zoom; categorical diversity therefore overstates perceptual diversity.
- Long-form “static camera” beat time totals 65.58 seconds in run 084 and 95.29 seconds in run 089. Some non-static internal media may exist, but these are still very long intervals without planned semantic action.

## 6. Motion-quality findings

### Timing and density

Beat duration is derived from narration audio (`captions/timeline.py:119-183`), which is correct for synchronization but insufficient for visual pacing. There is no second visual-event clock. A 9-second narration beat therefore remains one composition unless the archetype happens to synthesize timed layers.

Entrances are short (typically 2–10 frames), after which captions settle. Camera channels often span the whole beat with only 5–16% scale change. That prevents literal stillness but does not create meaningful events. The pipeline conflates continuous low-amplitude motion with watchability.

Observed long-form meaningful visual changes are approximately one composition change every 7.7–8.3 seconds, or 7–8 scene changes/minute. Recommended initial guardrail: 12–20 meaningful events/minute for calm explainers and 20–40 for short-form, with no universal mandate; rhetorical pauses may intentionally violate it.

### Easing and spacing

Core supports Bézier sampling, and compiler templates use Bézier labels. The LLM does not select handles or motion profiles. Many generated curves are generic full-span zooms; `cameraChannels()` uses fixed formulas based on intensity. Thus easing is technically non-linear while remaining perceptually repetitive.

### Choreography

No generated contract describes dependencies such as “arrow grows, then label lands, then value increments.” Elements largely reveal independently. Camera animation applies to the whole beat group, so text and background frequently move together; this removes foreground/background separation and makes the move feel like a slide transform rather than a camera directing attention.

### Continuity

Transitions use adjacent beat overlap and are mechanically sound in core tests. Planning does not connect outgoing geometry to incoming geometry. `entry_vector` is used mainly to aim a whip; it does not establish continuity of subjects, edges, or motion paths. New scenes reset into archetype templates.

### Pattern interrupts

The importer currently implements the allowed set and focused tests pass. Yet the two long-form artifacts contain zero interrupts. This is a planning/profile reachability failure, not a renderer failure. Short-form samples use them, but mostly at beat onset rather than at an internal rhetorical reveal.

## 7. Preview/export findings

Preview and export share `evaluateComposition()`, the node-kind registry, and WebGL renderer. Export uses a deterministic virtual frame clock and awaits `renderer.prepareFrame()` before capture, while preview uses RAF and real-time playback. Static inspection therefore supports likely transform/effect parity.

Parity is **not proven at the pixel level**:

- No browser-exported videos or matching preview screenshots were present in the sampled run directories.
- The WebGL suite currently reports 84/86 passing; two text adapter tests fail because expected Pixi `Text` properties are undefined.
- The export suite passes 28 tests but `src/index.test.ts` cannot collect because `navigator` is undefined. Those tests use fake renderers even when collectable; they prove call order, not MP4 pixels.
- Headless transition tests explicitly degrade to the FROM side when GPU context is unavailable. They prove non-crashing behavior, not blending appearance.

Confirmed export strengths: exact frame iteration, awaited video preparation, explicit timestamps/durations, shared evaluator, and offline audio render. Unknowns: real-browser text rasterization, shader output equivalence, codec timestamp behavior with real video, and audio/video sync in a final MP4.

## 8. Root causes

| Severity | Category | Finding and evidence | User-visible consequence | Why tests missed it | Status |
|---|---|---|---|---|---|
| Critical | Generation intelligence / timing | Narration beats are the only scene clock; samples average 7.7–8.3s long-form (`timeline.py`, artifacts 084/089). | Long stretches with one visual idea. | Tests validate duration correctness, not event density. | Confirmed |
| Critical | Motion-language / prompt contract | Contract has categorical `camera`, `transition`, `pattern_interrupt`, but no visual-event sequence or motion roles (`llm.py`, format prompts, `scene_export.py`). | Generic zoom/fade motion unrelated to explanation. | Enum validation treats presence as success. | Confirmed |
| High | Import/composition | Split compiler: legacy path has per-visual Ken Burns; layer path explicitly has none (`scene-import.ts:72, 703, 1199, 1351-1355`). | Motion consistency depends on archetype; diversified layouts can look flatter. | Fixture tests check channels individually, not cross-archetype parity. | Confirmed |
| High | Composition | 13/24 and 13/25 beats use `text_over_dimmed`; 14 scenes in each use background+scrim+text. | Slideshow/caption aesthetic. | Archetype-count checks do not measure pixel/layout similarity. | Confirmed |
| High | Asset problem | Mean resolver relevance 0.36–0.478; 51/62 audited beats below 0.6. | Weak semantic connection; motion has little informative material to reveal. | Resolver tests test scoring mechanics, not human relevance. | Confirmed (metric), human severity inferred |
| High | Product quality | No automatic generated-project capability summary, static interval, unsupported field, or final-frame parity report. | Regressions reach users unnoticed. | Existing tests are local unit/fixture tests. | Confirmed |
| High | Export reliability | Real export orchestration test cannot collect headlessly; no browser parity test. | Export correctness remains uncertain. | Fake orchestration and headless fallbacks cannot validate pixels. | Confirmed gap |
| Medium | Generation intelligence | Long-form profiles/artifacts emit no pattern interrupts and mostly cuts. | Predictable rhythm. | Validation permits zero depending on profile. | Confirmed in artifacts |
| Medium | Schema expressiveness | Scene IR cannot express subject focus, object relations, connector semantics, action dependencies, or sound cues. | Deterministic compiler cannot create explanatory choreography. | Schema tests only validate existing fields. | Confirmed |
| Medium | Schema mismatch | Per-span arrays conflict with scalar-only persisted props according to importer header, so generator uses individual word nodes. | Existing rich span machinery is bypassed; huge node counts and narrower text motion. | Span tests operate in memory, not generated save/reopen path. | Confirmed by code comment; persistence behavior should be re-tested |
| Medium | Rendering | Two current scene-graph text tests fail. | Potential text child/rasterization regression; real impact unknown. | Tests caught it; no resolved root cause yet. | Confirmed test failure, impact unknown |
| Medium | Audio-visual | Word timing drives color/highlight, but motion events are not aligned to emphasis words; no SFX/impact plan. | Motion lacks punch and reinforcement. | Audio tests validate mixing, not perceptual sync. | Confirmed contract gap |
| Low | Evaluation | Adjustment layers take precedence over transitions globally at a level (`evaluate-composition.ts:34-54`). | A top-level adjustment can suppress transitions. Generated grade nodes are intentionally nested to avoid this. | Current generated compiler works around it. | Confirmed architectural edge case, low current reach |

## 9. Capability gaps versus unused capability

### Existing but unused automatically

- Per-span opacity/offset/scale/color channels and stagger controls.
- Manual `pop`, `slam-punch`, and `parallax` presets.
- Masks, mattes, parenting, nested compositions, anchor animation.
- Most registered effects and animated effect uniforms.
- Shape/path editing and multi-element transforms.
- Rich transition set beyond the small scene-name mapping.

### Generated but narrowed or path-dependent

- `camera` becomes fixed template curves, usually on the entire beat group.
- `pattern_interrupt` becomes a short predefined burst at a fixed beat-relative location.
- `transition` becomes one preset with fixed props and overlap.
- `layers[].animation.camera` is not independently honored as a per-shot trajectory on the layer compiler path.
- `composition` has only a few static mutations (`tilt`, `corner`, `crop-low`, `sparse`).

### Technically used but visually ineffective

- Slow full-beat scale drift.
- Repeated group fade/entrance.
- Word highlight without explanatory visuals.
- Hard cuts between near-identical full-screen stock-plus-text layouts.
- Categorical variety that resolves to similar pixel motion.

### Genuinely missing from automatic SeaBytes

- Semantic diagram/process/chart construction.
- Subject detection and crop-safe focal trajectories.
- Visual-event/sub-beat timeline independent of narration scene boundaries.
- Motion dependency/choreography graph.
- Video retiming.
- Generated SFX and impact-cue track.
- Geometric match transitions and cross-scene continuity planning.

## 10. Recommended target motion system

Introduce a structured **Visual Plan IR** between script/timeline and `scene.json`; do not ask the LLM to emit raw keyframes.

```text
LLM: rhetorical purpose + entities + relationships + candidate visual metaphor
  → deterministic beat splitter: narration beat → visual events/sub-beats
  → layout planner: choose compatible layout family and safe regions
  → motion choreographer: assign roles, dependencies, timing anchors, intensity
  → preset compiler: roles → editor-native channels/effects/transitions
  → validator/repair: reachability, overlap, density, repetition, amplitude
  → current evaluator/renderer/export
```

Suggested IR fields:

- `visualEvents[]`: `at_word`, `duration`, `purpose` (`introduce`, `explain`, `compare`, `emphasize`, `resolve`, `interrupt`).
- `subjects[]` and `relations[]`: entities, values, arrows, containment, before/after, cause/effect.
- `layoutFamily`: hero, split comparison, process, timeline, stat, map, annotated media, quote, montage.
- `motionRoles[]`: camera, primary subject, supporting object, label, connector, background, exit carrier.
- `choreography[]`: dependency edges and attention target; e.g. connector follows node reveal.
- `timingAnchor`: word timestamp, sentence boundary, music beat, or absolute local time.
- `continuousMotion`: subtle background/asset trajectory separate from event motion.
- `assetTreatment`: focal point, crop-safe box, depth layers, duration, speed policy.
- `transitionIntent`: continuity, contrast, passage of time, impact, calm reset.
- `audioCues[]`: optional SFX class and ducking/impact strength.

Boundaries:

- **LLM decides:** rhetorical intent, semantic entities/relations, metaphor candidates, which words deserve emphasis.
- **Deterministic planners decide:** beat subdivision, safe layout, non-repetition, event spacing, motion-role assignment, collision avoidance, amplitude, transition overlap.
- **Preset system produces:** exact keyframes, handles, springs, stagger, camera paths, effect curves, and exits.
- **Validators reject/repair:** unsupported fields, unreachable keys, static intervals, repeated families, insufficient amplitude, caption overflow, duplicate assets, invalid overlap.
- **Renderer executes:** editor-native nodes/channels only; it should not infer creativity.

## 11. Prioritized remediation plan

| Priority | Recommendation | Root cause | Viewer impact | Effort | Risk | Dependencies | Likely files |
|---:|---|---|---|---|---|---|---|
| P0 | Add generation diagnostics and compile manifest (requested/created/dropped capabilities) | Product quality/schema mismatch | Makes hidden failures visible | M | Low | None | `scene_export.py`, `scene-import.ts`, server result/QC |
| P0 | Unify per-shot motion across both compiler paths; test equivalent archetypes | Import/composition | Removes flat diversified scenes | M | Med | Golden frames | `scene-import.ts`, text compiler tests |
| P0 | Fix renderer text test regressions and export test environment; add browser smoke export | Rendering/export | Restores confidence in final pixels | M | Med | Browser CI/WebGL | renderer tests, export Vitest config |
| P1 | Add visual sub-beats/events anchored to word timing | Timing/generation | Largest pacing gain | L | Med | Visual Plan IR | `llm.py`, timeline, `scene_export.py`, scene types/import |
| P1 | Add semantic motion roles and deterministic choreography presets | Motion language | Meaningful multi-element motion | L | Med | Visual IR | `packages/motion`, importer/compiler |
| P1 | Add static/repetition/amplitude quality gates | Product quality | Prevents obviously dull output | M | Low | Diagnostics | `verify_watchability.py`, tests |
| P1 | Improve asset acceptance: threshold, rerank, focal metadata, duplicate semantics | Asset | More relevant, usable motion | M/L | Med | Provider metadata/vision | `media_resolve.py`, scene schema |
| P2 | Add diagram/comparison/timeline/chart primitives and planners | Composition/schema | Converts narration into explanation | L | Med | Relations IR | scene exporter, text/layout, node kinds |
| P2 | Phrase/span text compiler with save/reopen-compatible schema | Unused capability/schema mismatch | Cleaner kinetic type | M/L | Med | Schema migration | `packages/schema`, core text types, importer |
| P2 | Add SFX cue plan and keyword-aligned impacts | Audio-visual | Stronger perceived motion | M | Low/Med | Asset library | Python audio plan, AudioTrack import |
| P3 | Subject-aware crop/parallax and geometric continuity transitions | Asset/motion | Professional continuity | L | High | Vision/focal metadata | resolver, IR, motion presets |

## 12. Proposed implementation phases

### Phase 1 — Evidence and correctness baseline

- **Scope:** compile manifest, artifact analyzer, keyframe reachability, motion density, unsupported-field warnings; unify per-shot motion behavior; fix current text/export test harness failures.
- **Systems:** `verify_watchability.py`, `scene_export.py`, `scene-import.ts`, renderer/export test configs.
- **Acceptance:** every generated scene prints requested/preserved/emitted capability counts; no unsupported fields; every non-static intent emits reachable changing values; all current suites collect and pass.
- **Tests:** real run fixture through import/evaluation at entrance/mid/exit/overlap frames; browser smoke export.
- **Visual verification:** six-frame contact sheet plus preview/export image diff for one generated fixture.
- **Risk:** changing legacy `text_over_dimmed` look.
- **Out of scope:** new LLM prompts, new node kinds, charts, SFX.

### Phase 2 — Visual event clock

- **Scope:** split narration beats into 1–3 semantic visual events anchored to words; progressive reveal and internal pattern interrupts.
- **Systems:** prompt contract, timeline, scene schema, importer.
- **Acceptance:** no normal narration segment >4 seconds without a planned meaningful event unless marked `hold`; events align within 100 ms of anchor words.
- **Tests:** deterministic fixtures, event bounds, no collisions, caption readability.
- **Visual verification:** annotated frame strip showing each event and spoken anchor.
- **Risk:** over-animation and cognitive overload.
- **Out of scope:** new charts/vision-based crops.

### Phase 3 — Choreography library

- **Scope:** motion roles, dependencies, entrances/holds/exits, foreground/background separation, controlled camera intensity.
- **Systems:** Visual Plan IR, `packages/motion`, importer compiler.
- **Acceptance:** at least three elements interact in diagram/comparison families; exits prepare next scene; adjacent motion-family repetition is bounded.
- **Tests:** exact channel generation, dependency timing, amplitude gates, evaluator samples.
- **Visual verification:** golden frame sequences, not single snapshots.
- **Risk:** combinatorial presets.
- **Out of scope:** arbitrary LLM keyframes.

### Phase 4 — Explainer primitives and asset intelligence

- **Scope:** process, comparison, stat, timeline, callout, connectors; focal boxes and crop trajectories.
- **Systems:** scene schema, layout/text modules, shapes/node kinds, media resolver.
- **Acceptance:** eligible explanatory beats use a semantic primitive rather than stock-plus-caption; subject remains within crop-safe box.
- **Tests:** schema/import/evaluator/golden sequences; duplicate and relevance thresholds.
- **Visual verification:** human review rubric across at least ten topics.
- **Risk:** layout overflow and bad semantic extraction.
- **Out of scope:** 3D scenes.

### Phase 5 — Audio reinforcement and production parity

- **Scope:** SFX cues, music-beat markers, impacts, ducking validation, full browser preview/export parity CI.
- **Acceptance:** cue timing within one frame; no clipping; selected preview/export frames within documented tolerance; A/V drift <1 frame at end.
- **Tests:** audio envelope, mux duration, browser capture and MP4 decode.
- **Risk:** browser codec variability and licensing.
- **Out of scope:** generative music.

## 13. Objective quality gates

Initial guardrails, to be tuned against human-rated samples:

- Maximum unintentional static interval: **4.0s short-form, 6.0s calm long-form**.
- Meaningful visual changes: **≥20/min short-form, ≥12/min calm long-form**.
- No single layout family: **>45%** of videos with ≥8 scenes unless format explicitly allows it.
- No identical motion family on **>2 adjacent scenes**.
- Keyframe reachability: **100%** of keys intersect node visibility or are documented transition linger keys.
- Unsupported generated fields: **0**; ignored optional fields must be reported.
- Intended-motion verification: every non-static intent must change a sampled pixel-relevant value above threshold.
- Visible amplitude: translation ≥1% frame dimension, scale delta ≥3%, or effect delta above calibrated just-noticeable threshold, unless tagged `ambient`.
- Transition validity: declared mapped transition has real overlap and reaches progress samples near 0, 0.5, and 1.
- Asset duplication: exact duplicates **0**; near-duplicate semantic cluster not adjacent.
- Asset relevance: warn below **0.6**, reject/reroll below **0.45** unless intentionally abstract.
- Caption density: no full narration duplication outside caption formats; max two visual text levels competing with narration.
- Scene duration: warn above **6s** without internal events; reject above **10s** without explicit hold.
- Preview/export: representative decoded-frame difference under a calibrated tolerance; video time and audio time drift **<1 frame**.
- Renderer capability manifest: requested = compiled = evaluated for every non-optional planned capability.

These gates prevent obvious failure; they do not guarantee taste, clarity, or originality. Human comparative review remains necessary.

## 14. Tests and observability

Add:

- A deterministic generator mode with provider output fixtures.
- Golden raw `scene.json`, compiled `Project`, sampled `RenderTree`, and multi-frame sequences.
- A CLI report per video: node counts, channel paths, changing intervals, motion families, layouts, asset clusters, unsupported fields.
- Cross-stage IDs so one planned event is traceable into a node/channel/RenderNode.
- Browser-run real Pixi/WebGL tests for effects/transitions/text.
- Preview/export frame extraction and diff at entrance, settled, mid, exit, overlap.
- Real-video advancement test with decoded source and exported MP4.
- Watchability regression dashboard with static interval and repetition distributions.

Current tests prove valuable local mechanics: 24 focused importer tests and all 43 core tests passed during this audit. They do not prove final watchability. Renderer was 84/86; export had 28 passing tests plus one suite that failed to collect.

## 15. Required experiments: results and limits

### A — Generated video trace

Completed statically and through artifacts for run 090. Raw request-to-provider wire text was not retained, but script, timeline, scene output, import mapping, evaluator path, and export path were traced.

### B — Manual capability comparison

Existing core/editor fixtures collectively exercise position, scale, rotation, Bézier interpolation, span animation, transitions, effects, and grouped transforms. A new temporary production composition was not committed. This establishes implementation reachability but not a visual quality comparison in a real browser.

### C — Frame sampling

Evaluator/import tests sample representative frames and passed. Pixel frames could not be captured because no runnable browser/GPU session or exported videos were available. Static channel inspection confirms entrance/full-span motion/transition windows but cannot quantify pixel salience.

### D — Preview/export parity

Not proven. The paths share evaluator/renderer and export awaits video preparation, but real equivalent frames were unavailable; current headless limitations are described in §7.

### E — Repetition analysis

Completed across four videos / 62 beats. Results are in §§5–6.

## 16. Open questions and uncertainties

- Which uncommitted changes are intended for production, and which are experiments?
- Which format is the dominant production format? Artifact behavior differs markedly between long-form and short-form.
- Do current (post-artifact) generation changes materially improve a freshly generated two-topic sample?
- Are low resolver relevance scores calibrated to human relevance?
- Do the two renderer text test failures affect the browser or only Pixi test mocks?
- Does a real browser export preserve animated video, shaders, and audio sync over a multi-minute project?
- Does saved/reopened generated content still need the word-node workaround, or can schema evolve to preserve rich spans?
- What viewer cohort, platform, and target pacing should calibrate the proposed thresholds?

## Final diagnosis

SeaBytes currently generates **a narration-timed stock-media slideshow with templated motion**, not a semantic motion-graphics explanation. Its renderer is capable of more. The first implementation phase should not add random effects; it should make cross-stage capability usage observable, unify the two compiler paths, restore trustworthy renderer/export tests, and establish multi-frame visual baselines. Then the highest-impact product change is a semantic visual-event IR and deterministic choreography compiler anchored to word timing.
