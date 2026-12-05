# Exposé format and lecture-hall presentation

Status: implemented locally (not committed). This document starts with the
investigation that shaped the design (§1). §2 onward describes what was built.

## 1. Investigation

### Where a format reaches today

| Stage | Code | Format-aware through |
|---|---|---|
| Format selection | `formats.load_format` reads `prompts/formats/<id>/format.yaml` + `prompt.txt` | `Format` dataclass (profile, voice, visuals, media) |
| Research | `research.research_notes(topic)` | not format-aware |
| Script | `llm.generate_script`: `prompt.txt` + `storycraft_block(topic, fmt.id, notes)`, one LLM call per attempt | `fmt.id` (structure shortlist), `fmt.profile` (gates) |
| Normalise / gates | `_parse_json` → `_flatten_sections` → `_normalise_schema` → `_validate_basic` (beats, words per beat, totals) | `ValidationProfile` |
| Composition | `enforce_type_variety` → `direct_visuals` → `assign_composition` → `assign_text_intent` | `profile.variety` |
| Narration lint | `storycraft.lint_narration(beats)` | **not format-aware** |
| TTS | `tts.synthesize`: one Kokoro call per beat → `beat_i.wav`, 400 ms between beats | `fmt.voice` |
| Captions / timing | Whisper on `voice.wav` → `transcript.json` → `build_timeline` → beat-relative `word_times` | — |
| Beat contracts | `visuals._build_beat_contracts` copies an explicit list of fields | `fmt.visuals` |
| Layers + stock | `scene_export._synthesize_layers` (per-archetype synthesizer), then every layer with `source.query` is resolved | `media.orientation` |
| Presenter | `presenter.apply_presenter`: per beat shot (`presenter` / `corner` / `off`), gestures from word timings, lip-sync cues | mode only |
| Editor compile | `scene-import.compileSceneToProject`: per beat → one group; `presenter.ts` for presenter shots | `archetype`, `beat.presenter`, `scene.cast` |

### Answers to the questions in the brief

1. **Where format-specific narrative rules live.** Writing rules are in each
   format's `prompt.txt`. Gates are in `format.yaml`. The shared
   storytelling block is `storycraft.py`, keyed by `fmt.id`. The pipeline
   deliberately never branches on a format id (see `formats.py`), so
   Exposé behaviour is switched on by **format flags** (`narration: lines`,
   `presentation: lecture_hall`), not by `if fmt.id == "expose"`.
2. **Why the minimum words per beat conflicts with short lines.**
   `_validate_basic` enforces `words_per_beat.min` (12–15 in every format)
   on each beat's `text`. The storycraft block also demands "a 3–7-word
   sentence *alongside a longer sentence so the beat still meets the word
   count*". A beat is the unit of TTS, timing and composition, so a 4-word
   line could only exist inside a long beat. Fix: an Exposé beat is a
   **section** made of `lines[]`. Words-per-beat gates the section, and a
   separate gate bounds each line.
3. **Where the checker treats deliberate second person as a problem.**
   `lint_narration` flags "you" in more than 75% of beats, flags "no short
   sentences", allows at most one question, and counts three or more repeated
   sentence openings as an issue. All of these are features of the Exposé
   style (direct address, anaphora in the payoff recap). Fix: a
   format-aware lint (`expose.lint_expose`) with its own rules. The original
   `lint_narration` is unchanged for every other format.
4. **How to represent several short shots in one section.** The editor
   already compiles `layers[]` with per-layer `in`/`out` windows (a b-roll
   montage is several background layers inside one beat). Exposé sections
   keep one beat each (so one WAV, one VO track, unchanged timeline
   invariants). Each spoken line gets an exact time window from per-line
   TTS, and each line's visual becomes a timed layer inside the beat.
5. **A persistent lecture hall with existing rendering.** The editor already
   rasterises generated SVG backdrops into image assets (`bgSvgDataUrl`,
   used for the presenter "studio" glow). The hall (back wall, curtains,
   stage, projection screen, podium, audience silhouettes) is drawn the
   same way: vector, palette-tinted, generated once per video, with no new
   provider or dependency.
6. **Showing existing assets inside the screen.** Image nodes accept a
   `box` (fraction of the frame) and `fit: cover` crops into it. Screen
   slides are background layers with `slot: "screen"`, resolved by the
   existing stock path (requested as landscape, since the screen is wide in
   both orientations).
7. **Coordinating presenter, gestures, camera and screen.** Python plans and
   the editor draws. Python knows the line timings and decides, per line,
   the slide, the camera framing (`wide` / `screen` / `presenter`
   close-up), the caption word and the gesture. The editor renders one stage
   inside a "camera" group whose transform cuts between framings with
   `hold` keyframes. The character engine's `PerformanceSpec` already takes
   several timed segments, so expressions can change per line.
8. **Reuse.** No new pipeline, service or dependency:
   * format registry (2 new flags);
   * existing TTS (per-line calls inside a beat);
   * stock resolution (unchanged; layers carry the query);
   * `_close_unresolved_cut_gaps`;
   * presenter planner (new shot kind);
   * character node and lip-sync;
   * beat groups, transitions and audio tracks.

### Constraints that shape the design

* **One WAV per beat** is a hard invariant (TTS, durations, VO tracks,
  lip-sync cues are beat-relative). Per-line TTS concatenates inside the
  beat.
* Lip-sync cues are relative to the beat's VO file, so the presenter node
  must span the whole beat. Camera cuts happen *around* it, not by splitting
  it into nodes.
* Kokoro has one voice per call and multi-voice is out of scope. The cold
  open's "interruption" is carried by structure: the claim appears on the
  screen as a slide, then a pause and a hard cut to the presenter.

## 2. The Exposé format

`prompts/formats/expose/` (format.yaml + prompt.txt). Two new format flags
carry everything; the pipeline never branches on the format id:

| flag | value | effect |
|---|---|---|
| `narration` | `lines` | the script is sections of short `lines[]`; per-line TTS; `expose.lint_expose` instead of `storycraft.lint_narration` |
| `presentation` | `lecture_hall` | every section becomes a `lecture_hall` beat (persistent stage, screen, presenter at the podium) |
| `line_words` | `{min: 1, max: 12}` | per-line word gate (`expose.validate_lines`) |

Other formats leave both flags empty and behave as before (their checker,
TTS path and archetypes are untouched).

### Script shape

Sections are beats (`role`: cold_open, claim, evidence, escalation, return,
payoff). Each line has `say`, `show` (image, compare, date, figure, quote,
text, presenter, hold), `query`/`query_b`, `slide`, `label`, `era`, `key`
(the one word to flash) and `pause` ("beat" = a held reveal).
`expose.lines_to_text` derives each beat's `text`, so everything that reads
beat text (gates, captions, Whisper alignment) keeps working.

### Structures

`storycraft.py` adds `chronological_expose`, `consumer_expose` and
`institutional`; the Exposé menu is those plus `investigative` and
`present_to_past`, ranked by topic signals (shops/brands/spending →
consumer; banks/credit/algorithms/government → institutional;
invented/origin/history → chronological). The research notes go in through
the same `facts_block` as other formats.

### Repair and validation (no extra LLM calls)

`expose.prepare` repairs what the stage can't render instead of retrying:
a missing or repeated photo query becomes `hold`; `compare` without a second
query becomes `image`; a `date`/`figure` without slide text takes the line's
first number (or holds); a section can't open on `hold`; no three presenter
or hold lines in a row; a `key` that isn't in the line is dropped.

`expose.validate_lines` rejects (→ the existing retry loop) a line over
`max + 4` words or a script under 30 lines. On retry the reason is fed back
to the model ("YOUR PREVIOUS DRAFT WAS REJECTED: …"), which is what turned
Flash-Lite's 23-line drafts into 46-line ones.

### Format-aware checker

`lint_expose` treats short fragments, "you", direct questions and recap
anaphora as features. It checks instead: banned signposting and filler;
sentences split across lines; lines over 12 words or an average over 7.5;
more than 3 questions; the same line repeated outside the last two sections;
years and percentages absent from the research notes; chronology jumping
backwards more than once; an ending that never returns to the opening's
words; stock closing lines. Severe results trigger the normal retry. The
narrative checker for other formats is unchanged.

## 3. Multiple shots per section

A section is still one beat: one WAV, one VO track, one lip-sync timeline.
Shots are timed **inside** the beat.

1. **TTS** (`tts._synthesize_lines`) synthesizes each line separately, trims
   its leading and trailing silence and joins the lines with a 160 ms gap
   (550 ms after a `pause: beat` line). It records `line_times` (beat-relative
   seconds per line), so shot timing is exact, not estimated.
2. **Stage plan** (`expose.plan_stage`, run by scene_export's `lecture_hall`
   synthesizer) turns lines into:
   * `slides`: what the screen shows and when. A slide persists until the
     next one, so presenter cutaways don't blank the screen. A short spoken
     date followed by a photo becomes a `stamp` on that photo.
   * `shots`: camera framings (`wide`, `medium`, `screen`, `presenter`) that
     tile the beat. Visual changes under 900 ms merge; no framing three times
     running; shots over 4.6 s are split.
   * `captions`: one word per line, timed to the word's Whisper timestamp.
3. **Stock resolution**: one background layer per photo (`slot: screen`, or
   `screen_left`/`screen_right` for a comparison), resolved by the existing
   `resolve_visual` with landscape orientation (the screen is wide in both
   compositions). `expose.reconcile` then copies the asset ids onto the
   slides and repairs failures: a missing photo extends the previous slide,
   and a half-resolved comparison becomes a single photo.

In the editor, a shot is a held keyframe on the camera group's position
and scale (a hard cut with a 2.5% push within the shot). Slides and captions
are ordinary image and text nodes with their own time ranges. The first
generated video averaged one shot per 2.3 s (36 shots in 83 s).

## 4. The lecture hall

`apps/editor/src/persistence/lecture-hall.ts`, called from scene-import's
`buildLectureHallBeatGroup`. Layout per orientation (`hallLayout`):

| | landscape (16:9) | portrait (9:16) |
|---|---|---|
| screen | left, 56% wide | top, 89% wide, 28% high |
| presenter + podium | right of the screen | below the screen, slightly right |
| captions | 80% height | 83% height |

Layers, back to front, inside one camera group:

1. backdrop SVG: wall panelling, curtains, valance, spotlight pool, floor,
   and the screen frame (`bg_hall` / `bg_hall_np`);
2. the screen's content: section title card, photos (`fit: cover` into the
   screen box), comparisons as two halves, dates and figures as accent
   numerals, quotes and text as ink on a paper card, and date stamps;
3. the presenter (`character` node, `shot: "stage"`), spanning the whole
   beat;
4. front SVG: projector beam, podium and reading lamp, audience silhouettes.

Captions and the brand mark sit outside the camera group, so they don't
zoom. The backdrop SVGs extend 30% past every edge (`HALL_MARGIN`), so camera
framings never reveal the composition background. In portrait the presenter
close-up is tight enough (z 2.2) to keep the screen out of frame, and the
screen framing only pushes slightly so the presenter's head stays clear of
the caption band.

Rendering fix: `packages/media` decoded every image with
`createImageBitmap(blob)`, which rejects SVG blobs in Chromium, so generated
SVG backgrounds silently never loaded. `loadImageTexture` now decodes SVG
through an `<img>` and a canvas. This also fixes the existing presenter
studio backdrop.

Without a presenter (`cast` off), the hall drops the podium and uses an
"audience view" for presenter lines.

### Presenter performance

`presenter.plan_stage_performance` gives the presenter:
* a `present` gesture toward the screen when a slide changes during a wide
  or medium shot;
* lexical gestures (or a shrug on a question) on presenter lines;
* at least 2.2 s between gestures, never the same gesture twice running.

Expression `segments` follow each line's role and wording: questions read
curious or skeptical, negations skeptical, held reveals (`pause: beat`) smug,
and presenter lines take the section role's expression. Lip-sync is unchanged: one cue track per
beat.

## 5. Limitations

* One voice. The cold open's "interruption" is structural (slide, pause, cut
  to the presenter), not a second speaker.
* No image generation: screen photos are stock. A topic with little stock
  coverage falls back to repeated title cards and quote slides.
* Smaller models write shorter scripts than the 60–90-line target. The retry
  feedback helps; Flash-Lite still lands near 45–50 lines (about 80–95 s).
* The hall is a fixed generated illustration, not the hand-drawn 1930s
  cartoon look of the reference video.

## 6. Generating one

Use format id `expose` in the API or UI, with any presenter (or none) and
either orientation. Scripts take one LLM call per attempt; everything after
that is deterministic.
