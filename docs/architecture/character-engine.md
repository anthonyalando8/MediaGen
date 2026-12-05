# Character engine & presenter

SeaBytes has a native animated character: a vector presenter that is an ordinary
layer kind (`character`) in the editor. It is rendered by the same evaluator and
WebGL renderer as every other layer, so preview, scrubbing and MP4 export show
the same frames. The video generator can cast it as an on-screen presenter, with
expressions and gestures planned from the script and lip-sync taken from the
real voiceover.

This document is the implementation record: what was migrated from MediaGen,
what was redesigned, how it is represented and animated, how lip-sync works,
how the generator uses it, how it is tested, and its known limitations.

## 1. Where things live

| Concern | Location |
|---|---|
| Rig, art, poses, presets, performance baking, lip-sync, NodeKind | `packages/characters/src/` |
| MediaGen preset bake tool (one-off migration) and baked data | `packages/characters/scripts/bake-mediagen-presets.mjs` → `src/presets/mediagen-presets.json` |
| Contact-sheet preview tool | `packages/characters/scripts/lab-sheet.ts`, `run-lab.mjs` |
| Kind registration | `apps/editor/src/bootstrap/register-kinds.ts` |
| Audio tracks visible to kinds at render time | `EvalCtx.audioTracks` (`packages/core/src/registry/node-kind.ts`, set in `evaluate-composition.ts`) |
| scene.json → presenter nodes / presenter shot | `apps/editor/src/persistence/presenter.ts`, wired in `scene-import.ts` |
| Generator: performance planner | `apps/python/src/presenter.py` |
| Generator: lip-sync cues from audio | `apps/python/src/lipsync.py` |
| Generation request / UI | `GenerateRequest.presenter`, `presenter_mode` (`server.py`); presenter picker in `AISceneModal.tsx` |

## 2. What was migrated from MediaGen, and what was not

MediaGen's choreography engine (`D:/Projects/MediaGen/choreography-engine`) drove
a DOM SVG puppet with GSAP timelines. SeaBytes keeps its **vocabulary** and
**data**, not its runtime:

* **Motion, expression and idle presets.** All 26 actions, 16 expressions and 9
  idles were *baked*: the original GSAP factories run unchanged against plain JS
  objects (GSAP tweens plain objects the same way it tweens DOM nodes) and the
  timeline is sampled at 60 Hz (`bake-mediagen-presets.mjs`). Timings, eases,
  overshoot and follow-through are therefore preserved exactly, with no GSAP or
  React dependency at runtime. Values are converted to this rig's units in
  `presets.ts` (body offsets ×2.6, face offsets ×3.3, rotations unchanged).
* **Visemes.** MediaGen's Preston Blair set (`rest, MBP, F_V, TH, EE_IH, AH_AA,
  EH, OH_OW, WQ, D_T_N`) and its ARPAbet `PHONEME_TO_VISEME` table are kept as
  they were (`lipsync.ts`).
* **Variants.** The idea that a variant is a palette over one shared rig, plus
  MediaGen's four built-in palettes (`hero_default`, `villain_default`,
  `hero_alt`, `neutral`).
* **Not migrated:** the Mixamo/three.js path, the DOM/SVG puppet and its part
  SVGs, GSAP, MediaGen's camera rig (SeaBytes already has camera motion and
  transitions), and MediaGen's runtime lip-sync guesser (replaced by
  audio-driven cues).

Two MediaGen defects were fixed during migration:

* `hands_up`, `celebrate`, `panic` and `jump` used the opposite arm-sign
  convention from `wave` and `point_forward`, which crossed both arms over the
  head on a connected rig. Their arm tracks are mirrored (`MIRROR_ARMS`).
* `sad` and `hurt` brows used the *angry* direction (inner ends down). They now
  raise the inner ends. `think` was re-authored (on a connected FK arm its hand
  stopped at the shoulder instead of reaching the chin).

## 3. Visual redesign

The character was redrawn for 1080×1920 video (`art/body.ts`, `art/face.ts`):

* Presenter proportions: an oversized head (`HEAD_SCALE` 1.1) on a ~3.5-head
  body, large eyes with iris, pupil, highlight and lash line, thick expressive
  brows, and a large mouth (90 u wide, up to 62 u open) so lip-sync can be read
  at phone size.
* A **parametric face**: eyes (openness, smiling lower lid, gaze), brows
  (angle, raise, length) and mouth (width, opening, smile curve, rounding,
  upper/lower teeth, tongue, pressed lips for M/B/P, lower lip tucked for F/V,
  skew). Expressions and visemes are values of these parameters, not swapped
  drawings, so any two blend smoothly.
* Clean filled bezier shapes with form shading (jacket, collar, lapels,
  cuffs, shoe soles, ear inner, jaw shade), relaxed rest pose (soft elbows), and
  three hand shapes (relaxed, point, open).
* Variants: `presenter` (Alex), `presenter_maya` (bob), `presenter_sam` (curly,
  glasses), `presenter_jo` (buzz), plus the four MediaGen palettes. Hair style and
  glasses are style slots; every action, expression and viseme works on all of
  them.

Render contact sheets with:

```
node packages/characters/scripts/run-lab.mjs <outDir>
```

This writes `variants`, `expressions`, `actions`, `visemes` and `framing` sheets
(PNG via headless Chrome) from the same draw list the renderer receives.

## 4. Representation: a native NodeKind

`characterKind` (`kind.ts`) is a normal `NodeKind`:

* **Pose = props.** About 50 numeric parameters (`pose.ts`: root/hip/torso/head
  transforms, arm and leg joint angles, hand shapes, brows, eyes, gaze, blush,
  resting mouth) are `props.*` values. Each has a `ChannelSpec` and an inspector
  field, so every gesture, expression and blink is an ordinary keyframe channel:
  it can be scrubbed, edited, saved and exported. Hand shapes use `hold` keys.
* **Rig.** `rig.ts` is a real forward-kinematics hierarchy (root → hip →
  legs/feet; hip → torso → arms/hands and head). Forearms inherit the upper arm,
  so joints stay connected. MediaGen rotated each segment independently, which
  let joints separate. Torso squash scales the torso art only, never the head.
* **Rendering.** `render()` returns pre-transformed filled polygons (bezier
  anchors) in node-local space with the feet at the origin. The evaluator
  applies the node's transform, opacity and parenting on top, as for any
  layer. There is no second renderer, no canvas overlay and no pre-rendered
  video.
* **Props** (`CharacterPropsSchema`): `variant`, `lipsync`, `speechIntensity`,
  `flip`, `shadow`, `performance` (the spec the channels were baked from, kept
  for provenance and re-baking), plus the pose params. The schema is
  scalar-only, so projects round-trip through `ProjectSchema`.

## 5. Animation: performances bake to keyframes

`performance.ts` turns a small `PerformanceSpec` (per beat: expression and
intensity, gestures with times, spoken word intervals; plus idle set, energy and
seed) into channels:

1. Idle loops (MediaGen `breathe`, `sway`, `idle_look`, `finger_twitch`,
   `weight_shift`) are additive.
2. The expression is applied with a 0.32 s smoothstep cross-fade at beat
   changes.
3. Gestures are additive one-shots. Energy scales their amplitude, and hand
   shapes are held while a gesture plays.
4. Speech motion: a small head nod or tilt at each word onset, and a brow lift on
   long, stressed words.
5. Seeded blinks (2.2–5 s apart, occasional doubles, plus one at most
   expression changes) and gaze darts.
6. Each parameter is sampled per frame and simplified (Ramer–Douglas–Peucker
   with a per-parameter tolerance) to linear keys.

The bake is deterministic: the same spec and seed always produce identical keys
(tested). Keys use absolute composition frames, like every SeaBytes channel.

Expressions available: `neutral, happy, joyful, sad, angry, scared, surprised,
smug, determined, evil_grin, confused, wink, focused, embarrassed, sigh, hurt`
(MediaGen) and `thinking, worried, panicked, laughing, excited, skeptical,
curious, proud` (new). Aliases map script emotions such as `anxious`, `urgent` or
`amused`.

Actions available: all MediaGen motions (`walk_in/out, walk_cycle, run_cycle,
jump, recoil, panic, laugh, shake_head, nod, point_forward, arms_cross,
hands_up, wave, lunge, stand_firm, bow, crouch, kick, think, shrug, celebrate,
taunt, turn_around, fade_in, pop_in`) and new presenter gestures (`explain,
emphasize, present, count, open_arms, lean_in, facepalm, react`). Friendly
aliases such as `waving`, `pointing` and `nodding` resolve too.

## 6. Lip-sync

**Generation side (Python, `lipsync.py`).** For each beat's voiceover WAV:

1. Each Whisper word goes to IPA through the espeak backend Kokoro already ships
   (`Tokenizer.phonemize`; it handles numbers and names). A grapheme fallback is
   used if that is unavailable.
2. IPA is mapped to Preston Blair visemes. Diphthongs are split, for example
   `aɪ` → AH_AA, EE_IH.
3. Phonemes are spread over the word's span, with vowels weighted about twice
   as long as consonants.
4. The real recording's 10 ms RMS envelope gates the result. The mouth closes
   wherever the voice is actually silent (Whisper spans often bleed over
   pauses), including pauses of 120 ms or more inside a span, and openness
   scales with loudness (`amp`).
5. The output is a compact cue string, `t:viseme[:amp],...`, with `t` in seconds
   into the WAV.

**Render side (TypeScript, `lipsync.ts`).** `props.lipsync` holds
`[{ a: <audio asset id>, c: <cues> }]`. At render time the kind finds that
asset's `AudioTrack` in `EvalCtx.audioTracks`, converts the composition frame to
audio-file time (`startFrame`, `trimIn`, `trimOut`, `endFrame`, `muted`) and
blends visemes:

* a 40 ms lead, because the mouth anticipates the sound;
* each viseme holds for at least 60% of its slot, so short closures such as
  M/B/P read, then cross-fades over 50–70 ms;
* speech is layered over the expression's mouth, so a smiling speaker still
  smiles.

Because the cues are tied to the audio clip rather than baked into frames,
**moving, trimming or muting a VO clip in the timeline keeps the mouth in sync**
with no regeneration (tested). Malformed cues degrade to a closed mouth and never
throw. With no words the mouth follows energy only; with no audio it follows word
timing only.

**Validation against real audio.** `lipsync.validate()` compares mouth openness
with the recording's envelope. On real Kokoro voiceovers from earlier runs (12
beats; `test_real_voiceover_alignment`):

| Metric | Range observed |
|---|---|
| Correlation, openness vs voice envelope (best lag) | 0.32 – 0.59 |
| Lag (negative = mouth leads) | −70 … +30 ms |
| Mouth closed during real pauses (≥120 ms) | 0.84 – 0.97 |
| Mouth open while clearly voiced | 0.88 – 0.98 |

## 7. Generator integration

`POST /api/scene/generate` accepts:

* `presenter`: a variant id (`presenter`, `presenter_maya`, `presenter_sam`,
  `presenter_jo`). If it is omitted, the pipeline and scene are exactly as
  before.
* `presenter_mode`: `auto` (balanced), `host` (character-led) or `minimal`
  (intro and outro only).

The editor's generation dialog has a matching Presenter picker.

After the scene is built, `presenter.apply_presenter` writes `scene.cast` and a
`beat.presenter` for each beat. This step is deterministic and makes no extra LLM
calls:

* **Shots.**
  * `presenter`: a character-led shot. It is used for the hook, the outro and
    about 40% of suitable beats, spread out (never three in a row).
  * `corner`: a small inset presenter, used only on text-free footage beats
    (`broll_montage`, `full_bleed_video`).
  * `off`: no presenter on this beat.

  Layouts whose content *is* the visual (lists, comparisons, stats, split
  screens, product posters) are never restaged.
* **Expression** comes from beat type and emotion, for example hook → excited,
  tension → thinking, melancholic → sad, cold → skeptical. The beat type only
  overrides the emotion when the emotion is upbeat or unspecified, so a
  *serious* documentary hook gets `focused`, not `excited`.
* **Gestures:** about one per 2.8 s of speech, placed so they peak on
  emphasised words, lexical cues ("first" → count, "look/this" → present, "you"
  → point, "why" → think, "but" → shrug) or phrase starts. They never overlap,
  never repeat within a beat or back-to-back across beats, and fit inside the
  beat. Waving is reserved for the opening.
* **Tone:** sombre beats (sad, worried or hurt expression) and low-energy beats
  use a calm pool (nod, explain, present, plus calm lexical cues such as count
  and think) and one gesture fewer. They never wave, throw their arms open or
  point at the viewer.
* **Energy** comes from beat energy or pace.
* **Lip-sync** cues come from that beat's real VO.

The editor compiler (`presenter.ts`) stages each shot:

* **Presenter shot** (portrait):
  * a blurred, dimmed copy of the beat's footage behind a studio glow;
  * the footage itself in a framed "screen" panel at the top, cover-cropped;
  * the beat headline under the panel;
  * the presenter in a waist-up medium shot (feet below frame) so gestures stay
    visible;
  * the brand.

  In landscape the footage is on the left and the presenter on the right,
  mirrored (`flip`), so "present" and "point" reach toward the footage rather
  than off the frame edge. Transitions, pattern interrupts and theme grades are
  applied as on any beat.
* **No footage** (visual search found nothing): the panel becomes a text card
  with the beat's body copy. The shot keeps its information and the same
  composition, instead of a lone figure on an empty backdrop.
* **Corner shot:** a waist-up picture-in-picture host, bottom-right and
  mirrored, with the legs running off the bottom edge so it reads as grounded.
  It sits above the footage and below the grade layer. The brand stays
  bottom-left.
* The character slides up into frame when it appears after a non-presenter beat.

Each presenter is a separate, editable `Presenter` layer inside its beat's
group. Its performance channels can be edited, it can be deleted or restyled
(variant select), and its lip-sync follows its VO track.

## 8. Renderer fixes made along the way

* Shape fills honour colour alpha (needed for blush, shadows and lenses).
* `cover` media inside a sub-frame box is now cropped to the box (texture frame
  crop). Previously the scaled sprite spilled outside its panel, which also
  affected split-screen and PiP panels. Full-frame cover is unchanged.

## 9. Testing

| Suite | What it checks |
|---|---|
| `packages/characters/src/characters.test.ts` | FK joint continuity; feet on origin; squash isolation; every variant draws finite geometry with unique ids; flip; required expressions and actions exist and are visibly distinct and finite; migrated preset coverage; arm-sign fix; deterministic bake; baked keys reproduce the un-baked performance within tolerance; blinks; evaluation through the real evaluator (time-gating, identical repeat renders); cue parse/format round-trip and junk tolerance; audio-time mapping through start, trim, mute and end; vowels open, M/B/P closed, rest in silence; smooth transitions; lip-sync follows a moved clip; expression preserved while speaking |
| `packages/characters/src/geometry/path.test.ts` | path and transform utilities |
| `apps/editor/src/persistence/scene-import-presenter.test.ts` | no cast → no character; presenter and corner staging; mirroring of right-side placements; keyframe and base transform are separate objects; lip-sync bound to the beat's VO; deterministic; `ProjectSchema` round-trip; missing footage, missing VO, malformed cues and unknown expression or action (text card, no throw); real evaluator with a VO clip moved 15 frames |
| `apps/python/tests/test_presenter_lipsync.py` (`PYTHONPATH=src`) | viseme table parity with TypeScript; IPA mapping; rest in a real pause with Whisper-style bleed; graceful degradation; no-presenter no-op; shot policy; deterministic, non-overlapping gestures with no repeats within a beat; calm gestures on sombre or low-energy beats; serious hook is not "excited"; lexical gesture matching; **alignment against real generated voiceovers** |

Visual verification uses the lab contact sheets (§3) and full exports through
the Phase-1C headless harness (`apps/editor/phase1c.html`), inspected frame by
frame from the MP4.

## 10. Known limitations

* The character is front-facing 2D. There are no profile or turnaround views
  (`turn_around` is not mapped), and walking is a side-step in place plus a root
  slide.
* Keyframes are absolute composition frames (SeaBytes-wide behaviour). Moving a
  character clip does not move its performance keys. Lip-sync is unaffected
  because it follows the audio track.
* The beat-level plan is rule-based. It reads emotion, type, emphasis and a
  small lexicon, not meaning, so gesture choice is plausible rather than
  scripted.
* Visemes come from text phonemes timed by Whisper word spans and gated by
  audio energy, not from forced phoneme alignment. Expect about ±50 ms accuracy
  within words.
* Presenter shots with footage show the headline only (the presenter speaks
  the body). Without footage the body appears on a text card. Captions inside
  presenter shots are not added.
* Hands can touch the frame edge during open_arms in portrait. They stay inside
  the frame but leave no margin.

## 11. Generated-video evaluation (local, December 2026)

Seven real jobs went through the full pipeline: script, Kokoro VO, Whisper
timings, presenter plan, compile, headless WebGL render, then MP4 export. Each
was judged from frames extracted from the exported MP4.

| Video | Format / mode | Output | Presenter beats |
|---|---|---|---|
| explainer | explainer_1min · auto · Maya | 1280×720, 58.7 s | 3 of 8 |
| story | calm_narrative · auto · Sam | 720×1280, 34 s | 2 of 5 |
| listicle | listicle_top5 · host · Alex | 720×1280, 58 s | 7 of 8 (split screen kept) |
| motivation | shortform_tiktok · auto · Jo | 720×1280, 28 s | 2 + 1 corner of 5 |
| news | documentary · minimal · Alex | 1280×720, 214 s (18 beats) | 2 (intro and outro) |
| promo | ad_commercial · auto · Maya | 720×1280, 33 s | 3 of 7 (product posters kept) |
| control | shortform_tiktok · no presenter | 720×1280 | none (no `cast`, scene unchanged) |

What the viewing found, and the fix applied at the right layer:

| Finding | Fix |
|---|---|
| Gesture-free stretches of up to 5.8 s in continuous speech | Planner adds gap-filler candidates on a 2.8 s grid |
| Landscape "present" reached away from the footage and off the frame edge | Right-side placements are mirrored (`flip`) |
| Beats with no footage showed a lone full-body figure in a void, and the body copy was lost | The panel becomes a text card with the body copy |
| Corner inset was a small floating full figure covering the footage subject | Waist-up picture-in-picture bust, grounded at the bottom edge |
| Portrait "present" hand clipped the right edge | Medium shot scaled 1.15 → 1.05 |
| Melancholic hook waved and threw its arms open with a sad face | Calm gesture pool on sombre or low-energy beats |
| Serious documentary hook got an "excited" face | Type expression only overrides upbeat or unspecified emotions |
| The same gesture twice in one long beat | No repeats within a beat |
| Enter keyframe and base transform were the same object, so an edit moved both | Separate objects, with a regression test |

Browser-level seek and edit check (headless editor runtime, motivation
scene):
* Ten out-of-order seeks gave an identical character render on every revisit.
* Moving the presenter node moved it by exactly the edit.
* Deleting it removed all character output and rendering continued.
* Moving and then restoring the VO clip restored the original frames.

The in-browser mouth probe could not tell open from closed for that variant,
whose idle face always draws the mouth interior. VO-follow is therefore proved
by the evaluator tests (§9), not in the browser.

Issues seen that are **not** character-related (pre-existing; left alone):
* lowercase headlines in calm_narrative;
* low-contrast karaoke body words;
* near-black kinetic_type beats;
* a half-empty comparison beat;
* an occasional off-topic stock visual;
* the list_card outro rendering mostly empty.
