# AI Animated Storytelling — Reference Analysis and SeaBytes Upgrade Proposal

**Date:** 2026-10-30
**Companion to:** [AI_VIDEO_PRODUCTION_PIPELINE_AUDIT.md](AI_VIDEO_PRODUCTION_PIPELINE_AUDIT.md)
**Scope:** investigation and architecture design only. No source code, schema, dependency, environment variable or configuration was changed. No paid API calls were made. The only repository additions are this report and evidence images under [`assets/reference-analysis/`](assets/reference-analysis/).

> **Evidence labels used throughout**
> - **[OBS]** Observed in the reference video, by direct frame inspection or by measurement (method stated).
> - **[CODE]** Verified in the SeaBytes source code.
> - **[EXT]** External research: provider documentation or third-party reporting. The source quality is stated.
> - **[EST]** Estimate or inference, with its reasoning shown.
> - **[REC]** Recommendation.

---

## 1. Executive Summary

**The reference is genuinely animated talking-character video, not narration over stills.** [OBS] Measured frame by frame against the audio:
- In 7 of 9 single-speaker close-up shots tested, mouth-region motion while the character speaks is **2× to over 100× higher** than in that shot's pauses. The two exceptions (S06, S51) have hands moving through the measured mouth region.
- In the tightest close-ups, mouth openness tracks the loudness of the speech **at zero frame lag** (Pearson r = 0.62–0.71).
- Mouth *shapes* differ by phoneme: rounded for "you"/"yourself", spread with teeth for "were"/"serving", near-closed for "never".
- Mouths close into a resting smile within 2–3 frames of speech ending.
- In a two-character exchange, only the speaking character's mouth moves, and it stops when that character stops even though crowd noise then gets louder.

Your assessment of excellent lip-sync is supported by the evidence.

**How it was most likely made [EST, high confidence]:**
- Consistent illustrated keyframes for each shot, with characters already placed in the set.
- Animated by an **audio-driven, generative talking-character model**. The evidence is soft "ghost" blending on mouth transition frames, whole-face micro-motion, and gestures timed with speech, none of which a rigged replacement-mouth system produces.
- Cut into roughly 3-second shots.
- Projection-screen inserts **composited separately**. The screen content changes mid-shot while the presenter's animation continues uninterrupted.
- Word-by-word captions and a light audio mix on top.

**SeaBytes today [CODE]** has none of the visual half:
- no characters, no image generation, no image-to-video, no lip-sync;
- one narrator voice;
- media embedded as base64 in `scene.json`;
- a single in-memory worker.

It *does* already have the finishing half the reference needs:
- an async job API with progress and storyboard review;
- multi-provider LLM scripting;
- TTS with word timing;
- word-synced captions;
- an editor that composites **MP4 video layers**, image inserts, track mattes, grades and multi-track audio;
- client-side MP4 export.

**Critical provider finding [EXT]:** the best-known lip-sync specialist, **Sync Labs (sync.so), states in its own docs that its models "don't currently support animals or non-humanoid characters."** Our characters are humanoid bodies with animal muzzles, so suitability is unproven and must be tested. The providers with public evidence of animal or cartoon talking characters are:
- **Hedra Character-3**: official examples include a talking fox, a cat and a panda;
- **ByteDance OmniHuman**: third-party reports of cartoon and animal support;
- **Kling Avatar**: no explicit statement either way.

Pipelines where the video model generates its own speech (for example **Veo 3.1**) produce strong lip-sync but **give no control over persistent character voices**.

**Recommendation [REC]: Architecture C, hybrid.**
- Generate the character bible, sets and per-shot keyframes with a reference-conditioned image model.
- Generate dialogue with persistent per-character TTS voices **first**.
- Animate **talking shots with an audio-driven talking-character model** (start frame + audio → video).
- Animate **non-talking shots** with image-to-video.
- Composite inserts, captions and audio in the **existing SeaBytes editor**, and export with the existing exporter.

Rigged 2D (Architecture B) is kept as an optional later track for recurring mascots. It is the most reliable and cheapest per video, but it cannot match the reference's painterly, fluid look without substantial art investment.

**Estimated cost per 147 s video [EST, from published rates; see §12]:**

| Tier | Estimated cost |
|---|---|
| Draft | about $8–15 |
| Standard | about $30–70 |
| High quality | about $120–220 |

Character-bible assets (about $2–5) are reusable across videos.

**Next step [REC]:** a provider bake-off with no app changes, then an integrated proof of concept. That is one original anthropomorphic character, one generated set, one generated voice line, real audio-driven lip-sync, an expression change and a gesture, compiled into a SeaBytes project and exported through the existing renderer (§16). Lip-sync acceptance uses the same measurements applied to the reference here.

---

## 2. Reference Video — Technical Analysis

### 2.1 Container and technical properties [OBS — ffprobe]
| Property | Value |
|---|---|
| Container / codecs | MP4; H.264 video; AAC stereo 44.1 kHz |
| Resolution / frame rate | 720×1280 (9:16 portrait), 30 fps |
| Duration / bitrate | 147.12 s; about 746 kb/s |
| Shots | **52 hard cuts** detected (scene threshold 0.25), plus **about 13 secondary cuts and insert swaps** found at threshold 0.08 inside long segments. That gives about 65 editorial events; the median shot is about 2–3 s. |
| Frame holds | 57% of consecutive frames are near-identical at 90×160 (threshold 0.25). Wide shots carry little motion and most motion is concentrated in characters. This is consistent with limited animation, but the native generation frame rate **cannot be established**. |

### 2.2 Method (so findings can be reproduced)
All analysis ran locally on CPU. No tools were installed; it used the existing repo `venv` (whisper-timestamped, numpy, Pillow, soundfile) and the system ffmpeg.
1. **Transcription:** whisper-timestamped `small`, word timestamps. Two obvious ASR errors: "push his cards" → *carts*, and "Rose, one aisle" → probably *Rows*.
2. **Shot detection:** ffmpeg `select='gt(scene,0.25)'`, refined at 0.08 within long segments. First, middle and last frame of every shot are in contact sheets [`sheet_01…09.jpg`](assets/reference-analysis/).
3. **Lip-sync measurement** (12 shots): for each shot, a mouth region and a control region (eyes or forehead) were chosen on full-resolution gridded frames. Per frame at 30 fps:
   - *mouth motion*: mean absolute frame difference in the mouth region;
   - *mouth openness*: fraction of dark pixels, luma < 60;
   - *control motion*: the same difference metric on the control region, as a global and camera baseline;
   - *audio RMS envelope*: computed at 30 fps.

   Reported: mouth motion during Whisper word spans vs. pauses, and the Pearson correlation of envelope against openness and motion at lags of ±6 frames. Raw results: [`lipsync_report.json`](assets/reference-analysis/lipsync_report.json).
4. **Mouth-shape strips:** mouth crops at 10–15 fps labelled with the word being spoken ([`strip_S11.png`](assets/reference-analysis/strip_S11.png), [`strip_S50.png`](assets/reference-analysis/strip_S50.png), [`strip_S15.png`](assets/reference-analysis/strip_S15.png)).
5. **Audio:** per-line median F0 (autocorrelation) to separate speakers; levels in non-speech gaps; spectral flatness to tell tonal music from broadband ambience.

**Limits:** I cannot listen to audio or watch playback in real time. Voice timbre, music presence and subjective naturalness are inferred from measurements and frames, and flagged as such.

### 2.3 Characters [OBS]
| Character | Appearance | Role | Voice (measured F0) |
|---|---|---|---|
| **Wolf presenter** | Grey/tan anthropomorphic wolf, heavy brows, half-lidded smirk, white cartoon gloves, three-piece pinstripe suit, red tie, white pocket square, tail | Main speaker and lecturer | Low male, median F0 about 100–125 Hz |
| **Cat host** | Heavy-set grey tabby, cream suit, brown waistcoat, bow tie, gold watch chain | Opens the show, objects, reacts | Higher, about 180–210 Hz on its lines |
| Audience | Sheep and rabbits (plus others) seen from behind; a pig/sheep couple and shoppers in B&W inserts | Crowd, reactions | Crowd reaction sound around 29.9–38 s |

### 2.4 Art direction and set [OBS]
- **Style:** 2D cel-shaded cartoon, clean ink lines, 1930s–40s design language. Warm sepia/amber grade on the stage. Inserts appear as desaturated "projected film" frames with vignetting. The outro switches to an orange rim-light on black.
- **One continuous set:** an auditorium with stage, curtain, projection screen, lectern with banker's lamp, a demo table holding a top-down supermarket model, a camera on an arm, a spotlight, and a seated audience.
- **Insert library:** about 15 distinct illustrations shown on the screen or full-frame. These are a top-down store maze, a 1916 general-store clerk, a turnstile, candy jars, a woman with a basket, an old two-tier cart, models pushing carts, crowded aisles, a modern cart, eye-level shelves, a product pyramid, a ceiling speaker, and a store with music.

---

## 3. Scene-by-Scene Breakdown [OBS]

Dialogue is the Whisper transcript, lightly corrected where noted. Speaker attribution comes from visible mouth motion, measured where marked ★, plus F0. "Lip-sync" describes what is visible. CU = close-up, MCU = medium close-up, MS = medium shot, WS = wide shot, XCU = extreme close-up. All transitions are **hard cuts** unless noted; the video ends with a cut to black.

| # | Time (s) | Composition / setting | Characters | Speaker → line | Expression / body | Lip-sync |
|---|---|---|---|---|---|---|
| S01 | 0.00–2.97 | MS, cat behind demo table with store model; camera on arm | Cat | **Cat**: "Ladies and gentlemen, the store of tomorrow…" | Broad grin; hand moves a model piece | ★ Visible, synced (speech 8.6 vs pause 2.9) |
| S02 | 2.97–5.10 | Top-down insert of the maze model; a gloved hand points; a sheep with a cart travels the path | Sheep (prop) | Cat VO: "…built around you." | Prop motion | n/a (off-screen) |
| S03 | 5.10–8.13 | WS auditorium from behind the audience; screen shows the maze | Cat (arms wide), wolf enters left | Cat: "Take what you like, total freedom of choice." | Wolf walks on | Too small to read |
| S04 | 8.13–10.40 | MS, wolf steps in beside the cat | Wolf, cat | **Wolf**: "Freedom, lovely, may I?" | Wolf open-palm gesture; cat arms out | Visible mouth opening |
| S05 | 10.40–13.53 | MS two-shot over the table; wolf's hand on the cat's shoulder | Wolf, cat | **Cat** (F0 about 209 Hz): "Ha, sure, one quick word." | Cat hands the wolf an object | Partially visible |
| S06 | 13.53–16.43 | MCU wolf, frontal, holding a sheep-and-cart figurine | Wolf | **Wolf**: "You think you choose what you buy." | Brows lift; hands present the figurine | ★ Synced (12.6 vs 9.3; hands near the mouth region inflate pauses) |
| S07 | 16.43–19.40 | WS auditorium; screen swaps maze → B&W general store | Wolf at lectern, cat | Wolf: "Before 1916, you didn't shop, you asked." | Static | Too small |
| S08 | 19.40–21.87 | MS wolf in front of a B&W store set | Wolf (**brown suit**) | **Wolf**: "A clerk, a counter, your list, his hands." | Gestures with figurine | Clear open/close shapes |
| S09 | 21.87–24.10 | Split: screen insert top (clerk → turnstile at 22.5 s), presenter below | Wolf (pointing), cat seated | Wolf: "Then Clarence Saunders tore the counter out." | Point gesture | Visible |
| S10 | 24.10–25.73 | CU wolf (**brown suit**) holding figurine | Wolf | **Wolf**: "He called it self-service." | Wide grin → smirk | ★ Openness r = 0.36 |
| S11 | 25.73–27.43 | **XCU wolf face** | Wolf | **Wolf**: "You were never serving yourself." | Brows lower, sly | ★ **Best evidence**: r = 0.62; phoneme-specific shapes; closes at end (speech 13.4 vs pause 2.7) |
| S12 | 27.43–28.93 | MS; wolf walks back to the table, cat seated | Wolf, cat | — (pause) | Walk cycle | — |
| S13 | 28.93–32.17 | MS; wolf standing, cat raises a hand | Wolf, cat | **Cat**: "I think that's enough." | Cat raises palm, worried brows | ★ **Only the cat's mouth moves**; it stops after "enough" while crowd noise rises |
| S14 | 32.17–33.47 | WS auditorium; audience raises fists | Audience | — (crowd noise, -15.8 dBFS) | Crowd gesture | — |
| S15 | 33.47–35.13 | MS; wolf turns his head to the cat; the cat is sweating and teary | Wolf, cat | **Wolf**: "Let me continue, please." | **Head turn** to three-quarter profile; cat expression shifts | Visible in profile on "continue" and "please" (initial measurement region invalid due to the head turn; confirmed visually) |
| S16 | 35.13–37.60 | WS; wolf walks to the lectern; audience fists | All | — (crowd) | Walk | — |
| S17 | 37.60–40.33 | MS wolf at lectern; insert maze → turnstile | Wolf | Wolf: "A turnstile at the door, one way in…" | Lean on lectern | Small but present |
| S18 | 40.33–42.77 | MCU wolf at lectern | Wolf | **Wolf**: "…aisles you had to walk." | **Raises arm, finger up** | Visible "o" shape on "you" |
| S19 | 42.77–45.70 | MS lectern; insert turnstile → candy jars (43.3 s) | Wolf | Wolf: "And the candy, right by the register." | Point gesture | Small |
| S20 | 45.70–47.77 | CU wolf | Wolf | **Wolf**: "Theft went up, it didn't matter." | Wide open → smug closed | ★ r = 0.43 (16.1 vs 4.6) |
| S21 | 47.77–49.97 | MS wolf three-quarter view, candy insert, cat right | Wolf, cat | Wolf: "Impulse buys paid for it." | Hand gesture | Small |
| S22 | 49.97–53.47 | WS; insert of a woman with a basket | All | Wolf: "1937, Sylvan Goldman sees a problem." | — | — |
| S23 | 53.47–56.00 | MS lectern; a heavy basket prop appears | Wolf | **Wolf**: "Customers stop shopping when the basket's heavy." | Head tilt | Visible |
| S24 | 56.00–57.83 | MS lectern; insert basket → old cart | Wolf | Wolf: "So he puts the basket on wheels." | — | Small |
| S25 | 57.83–58.90 | CU wolf | Wolf | **Wolf**: "Nobody touches it." | Mouth wide → grin | ★ Speech 11.9 vs pause 0.06 |
| S26 | 58.90–63.93 | MS lectern; insert cart → models with carts (59.8), cut to WS (61.1) | Wolf | Wolf: "So Goldman hires people. Attractive models, paid to push his carts." | — | Small |
| S27 | 63.93–65.63 | MS cat by a spotlight and curtain (**reaction shot**) | Cat | Wolf VO: "Pretending to shop." | Surprised → grumpy expression change | Cat silent (correct) |
| S28 | 65.63–73.40 | 3 sub-shots: MS lectern, wolf raises a hand (65.6–67.8); WS stage (67.8–70.4); WS auditorium (70.4–73.4) | Wolf, audience | Wolf: "Smiling down every aisle. Shoppers watch them and copy. Within weeks…" | Raised hand | Small / too small |
| S29 | 73.40–75.20 | MS lectern; crowd insert | Wolf | Wolf: "Nobody chose the cart." | — | Small |
| S30 | 75.20–77.03 | WS stage with cat and audience | All | Wolf: "They copied the crowd." | — | — |
| S31 | 77.03–81.03 | MS stage; insert crowd → 1937 cart (77.7) → modern cart; presenter continuous | Wolf | Wolf: "The cart, 1937. The cart today." | — | Small |
| S32 | 81.03–83.07 | WS auditorium | Wolf (finger up) | Wolf: "Spot the difference." | Raised finger | — |
| S33 | 83.07–84.20 | MS wolf, finger raised, modern cart insert | Wolf | **Wolf**: "The same cart…" | Finger raised | Visible |
| S34 | 84.20–86.30 | WS | Wolf | Wolf: "…just a bigger hole to fill." | — | — |
| S35 | 86.30–91.03 | MS; insert cart → shelves with sheep shopper (88.7) | Wolf | Wolf: "An empty cart feels unfinished. Now look at the shelves." | — | Small |
| S36 | 91.03–93.63 | CU wolf, shelves behind | Wolf | **Wolf**: "Eye level, rented." | **Finger to temple**, sly | Visible |
| S37 | 93.63–96.90 | MS lectern, shelves behind | Wolf | **Wolf**: "Brands pay for where your eyes land." | Hand to chin → open palm | Visible |
| S38 | 96.90–99.10 | CU wolf; pyramid insert above | Wolf | **Wolf**: "The end of the aisle, sold." | Smug | Visible |
| S39 | 99.10–101.30 | WS; pyramid insert | All | Wolf: "The shelf itself is for sale." | — | — |
| S40 | 101.30–102.40 | CU wolf (low in frame); speaker insert | Wolf | **Wolf**: "And the music, 1982." | — | ★ Speech 14.7 vs pause 7.4 |
| S41 | 102.40–104.60 | MS lectern | Wolf | Wolf: "One study." | Lean | Visible |
| S42 | 104.60–107.37 | CU wolf | Wolf | **Wolf**: "Slow songs, shoppers walk slower." | **Slow palm-down hand motion matching "slow"** | Visible |
| S43 | 107.37–109.93 | WS; crowded-aisle insert | All | Wolf: "Sales climb 38%." | — | — |
| S44 | 109.93–112.17 | MS lectern; shoppers insert | Wolf | Wolf: "The music sets your pace." | Head bob | Small |
| S45 | 112.17–113.37 | CU wolf; maze insert | Wolf | **Wolf**: "Look around you." | Eyes glance | Visible (caption overlaps the mouth) |
| S46a | 113.37–115.63 | **Over-the-shoulder reverse shot**: wolf's back, sheep audience | Wolf, audience | Wolf: "Rows, one aisle." | — | n/a |
| S46b–c | 115.63–121.20 | XWS from the back of the hall down the aisle; screen maze → cart | All | Wolf: "Everyone facing where they're told. So, you took a cart you didn't need." | — | — |
| S46d | 121.20–125.67 | WS stage; insert pyramid → shelves | All | Wolf: "You grabbed the pyramid at the end. You took what was at eye level." | — | — |
| S46e | 125.67–127.67 | MS lectern; music insert | Wolf | Wolf: "You slowed down with the music." | Point gesture | Small |
| S47 | 127.67–129.80 | WS; candy insert | All | Wolf: "You picked up candy at the till." | — | — |
| S48 | 129.80–133.03 | Top-down over the maze model, camera arm visible | — | Wolf: "Every step, drawn before you walked in." | — | — |
| S49a | 133.03–137.97 | WS; screen goes blank; wolf walks to centre stage | Wolf | Wolf: "So who did the shopping? You can keep pushing the cart." | Walk | — |
| S49b | 137.97–139.37 | Full shot, wolf standing on dark ground | Wolf | Wolf: "Or go quiet." | Stance | Small |
| S49c | 139.37–141.30 | MS wolf, **orange rim light on black** | Wolf | **Wolf**: "Watch. Learn." | — | Visible |
| S50 | 141.30–143.07 | CU wolf, rim light | Wolf | **Wolf**: "Like. Subscribe." | Grin | ★ Openness r = 0.64 at 0 lag, 0.71 at +1 frame; shapes differ between "Like" and "Sub-scribe" |
| S51 | 143.07–146.20 | XCU wolf; gloved hand enters frame | Wolf | **Wolf**: "And evolve quietly. Until you're the wolf." | **Hand gesture near the face** | Visible (weak correlation: hand motion in the region) |
| S52 | 146.20–147.12 | Black | — | — | — | — |

**Shot taxonomy [EST from the table]:**

| Shot type | Shots | Screen time | Share |
|---|---|---|---|
| Speaker on camera with a legible mouth (CU/MCU/MS) | about 23 | about 51 s | about 35% |
| Speaker at lectern, mouth small but animated (MS) | about 12 | about 30 s | about 20% |
| Wide shots, inserts, top-down, reaction shots | about 17 sub-shots | about 66 s | about 45% |

**Strongest lip-sync shots:** S11 (XCU), S50 (CU), S13 (two-character exchange), S25 and S20. They convince because:
- shapes differ per phoneme class (rounded vs spread vs closed);
- openness tracks loudness at zero lag;
- the mouth closes promptly at line end and stays closed through crowd noise;
- teeth and tongue appear only on open vowels;
- the rest of the face (brows, cheeks, eyes) moves with the delivery instead of staying frozen.

---

## 4. Detailed Lip-Sync Analysis

### 4.1 Quantitative results [OBS — measured]
| Shot | Framing | Mouth motion: speech / pause | Control-region motion | r(envelope, openness) at lag 0 (best lag) | Read |
|---|---|---|---|---|---|
| S01 cat | MS | 8.6 / 2.9 | 2.1 | 0.01 | Moves on speech; openness proxy weak at MS scale |
| S06 wolf | MCU | 12.6 / 9.3 | 4.0 | -0.03 | Hands near the mouth contaminate the region |
| S10 wolf | CU | 14.1 / 6.5 | 3.8 | 0.36 | Synced |
| **S11 wolf** | **XCU** | **13.4 / 2.7** | 1.1 | **0.62** | **Strong sync** |
| **S13 cat** | MS | **12.6 / 1.5** (wolf: 1.7 mean) | 2.8 | n/a (crowd noise follows) | **Correct speaker-only animation** |
| S20 wolf | CU | 16.1 / 4.6 | 6.4 | 0.43 | Synced |
| S25 wolf | CU | 11.9 / 0.06 | 7.8 | -0.38 (0.54 at -5 frames) | Moves only on speech; very short shot |
| S40 wolf | CU | 14.7 / 7.4 | 3.1 | 0.13 (0.67 at -6 frames) | Synced; possible lag |
| **S50 wolf** | CU | 9.9 / 4.8 | 0.6 | **0.64 (0.71 at +1)** | **Strong sync** |
| S51 wolf | XCU | 8.4 / 6.4 | 0.8 | 0.25 | Hand enters the region; still moves on speech |

Motion units are mean absolute 8-bit luma difference per frame inside the region. "Pause" means frames inside the shot with no Whisper word.

### 4.2 Qualitative findings [OBS — mouth strips]
- **Phoneme differentiation (S11, 15 fps):**
  - "You" (25.85–26.05 s): rounded, dark O-shaped opening (lip rounding for /u/).
  - "were": wide spread with teeth.
  - "never": near-closed teeth (/n/, /v/).
  - "serving": alternating teeth and open.
  - "your-" (26.71–26.78 s): rounded O again.
  - "-self": teeth.
  - End of speech (27.18 s onward): closed resting smile.

  This is **viseme-class** variation, not generic flapping.
- **Prompt closure:** S11, S13 and S50 return to a closed mouth within about 2–3 frames (70–100 ms) of the last word, and stay closed through non-speech audio (S13: crowd noise).
- **Multiple characters:** S13 (cat speaks, wolf still) and S15 (wolf speaks in three-quarter profile while the cat is visibly distressed but silent). Dialogue handling is per-speaker and per-shot. Most exchanges are cut as **single-speaker shots** or **speaker plus silent listener**, which is what an audio-driven single-face model needs.
- **Speaking rate:** quick lines ("Like." 0.2 s) get a single open-close; longer phrases get a continuous viseme sequence. Pauses inside a line produce partial closures.
- **Artefacts suggesting the technique [EST]:** transition frames show **soft ghosting and double contours** around the mouth (S50 at 142.32 and 142.72 s; S11 at 27.25 s) and slight warping of muzzle lines. Rigged replacement mouths (Rhubarb, Character Animator, Live2D) produce crisp discrete shapes or clean mesh deformation. These artefacts are characteristic of **neural, diffusion-based audio-driven face re-synthesis**. Teeth and tongue appear consistently, which also points to a generative model rather than a small hand-drawn mouth set.

### 4.3 Conclusion
Verified: audio-synchronised mouth animation, viseme-class shape differences, correct start/stop behaviour, and per-speaker animation in multi-character shots. Inferred: the method is a generative audio-driven model applied per shot to a still keyframe or a short generated clip. **Not established:** the exact tool, the generation frame rate, and whether any manual cleanup was done.

---

## 5. Character Animation Analysis [OBS]

**Facial animation**
- Brows raise and lower (S06, S11, S13).
- Eyes alternate between half-lidded smirk and wider (S10, S45). Glances happen (S45). Blinks were **not confirmed** in the sampled frames.
- Expression changes inside shots: S10 grin → smirk; S27 cat surprised → grumpy; S15 cat sweating and teary.
- Expressions fit the dialogue: smug on the punchlines, worried on the cat's objections.

**Body and gesture**
- Walk cycles (S03, S12, S16, S49a).
- Head turn (S15).
- Raised arm and finger (S18, S32, S33).
- Pointing (S09, S19).
- Finger to temple on "eye level" (S36).
- Hand to chin, then open palm (S37).
- **A slow palm-down motion on "slow songs, shoppers walk slower" (S42)**: a gesture semantically matched to the line.
- Hand-to-face (S51).
- Cat raises a palm to object (S13).
- Prop handling: the figurine (S06, S08, S10) and the model piece (S01).
- Audience raises fists (S14, S16).

Gestures are mostly small, upper-body and plausible. Large full-body acting is limited to walks.

**Consistency**

| Element | Consistent across shots? | Notes |
|---|---|---|
| Wolf face, fur pattern, gloves, tie, proportions | Yes | Holds across CU, MS and WS |
| Wolf suit | **No** | Turns **brown/tan** in S08 and S10 (charcoal pinstripe elsewhere); fur warmer orange in S11 |
| Cat | Yes | Cream suit, bow tie, tabby markings |
| Set (lectern, lamp, screen, table model) | Yes | |
| Audience | n/a | Generic |

The wardrobe slip is a typical generative continuity error and a useful benchmark: the reference is **not perfect**, so "comparable quality" tolerates small drift.

**Close-up vs wide:** wides hold the identity at low detail with mostly static characters. CUs carry the lip-sync and expression. This is a sensible way to spend a generation budget.

---

## 6. Visual Storytelling Analysis

**Structure [OBS]:**
1. **Cold open in-world:** the cat host's pitch, 0–8 s.
2. **Interruption and takeover:** the wolf steps in and the cat objects, 8–38 s, including a comic reaction beat.
3. **Lecture with evidence:** 38–113 s, the history of each manipulation, with one insert per claim.
4. **Turn to the audience:** 113–133 s, reverse shots of the sheep and a second-person recap.
5. **Direct address and CTA:** 133–147 s, rim-light outro with "Watch. Learn. Like. Subscribe… until you're the wolf."

**Devices:**
- **Diegetic explainer screen.** Facts are illustrated *inside the world* on the projection screen, so the presenter and the evidence share a frame. The screen content is swapped independently of the character animation (S07, S09, S19, S24, S26, S31, S35), which is strong evidence of **layered compositing** [EST, high confidence].
- **Shot rhythm:** about 3 s per shot. The video alternates CU punchlines with WS context, and the CUs land on the key words.
- **Reaction shots** (S27 cat, S14 audience) add character and comedy without dialogue cost.
- **Captions:** a single word at a time, uppercase bold italic, white with a black outline, lower-centre, synced to each word. This is essentially SeaBytes' word-caption mode.
- **Audio [OBS/EST]:**
  - Two distinct voices (§2.3). Dialogue sits at about -18 dBFS. Non-speech gaps sit at about -31 to -37 dBFS, broadband and noise-like (spectral flatness 0.35–0.54), consistent with room tone or reverb.
  - Crowd reaction at 29.9–38 s.
  - **Background music: cannot be established** from measurements. No clearly tonal sustained bed was detected in gaps.
  - Cuts line up with sentence boundaries; no cut was observed mid-word.

---

## 7. SeaBytes Capability Comparison

I re-checked the companion audit's key claims against the current tree [CODE]:
- `_EXECUTOR = ThreadPoolExecutor(max_workers=1)` (`apps/python/src/server.py:102`);
- `MAX_VIDEO_BYTES = 6 MB` (`media_resolve.py:49`);
- node kinds are only `group/image/video/text/shape/null/comp` (`packages/nodekinds/src/register-builtins.ts:12`);
- `packages/characters` is a stub;
- no image, video or lip-sync provider exists anywhere in `apps/` or `packages/`.

New findings from this pass:
- Video decode is **MP4 via mp4box + WebCodecs only**. There is **no alpha-channel video** (no WebM VP9 alpha or ProRes) and **no chroma-key effect**.
- **Luma/alpha track mattes exist** (`packages/core/src/types/matte.ts`, `renderer-webgl/src/passes/matte-pass.ts`). A character clip could be composited over a background using a separate matte video, *if* a provider or a background-removal step supplies one.

**Correction to the companion audit:** its Appendix A listed reference lip-sync as an open question. This analysis resolves it: lip-sync is audio-driven and phoneme-sensitive.

Classification key: **I** = already implemented · **P** = partial · **N** = not implemented · **EXT** = needs an external AI provider · **ARCH** = needs architectural change · **?** = cannot be established yet.

| Capability | Reference video | Existing SeaBytes [CODE] | Class | Required upgrade |
|---|---|---|---|---|
| Story generation | Two-act comedic lecture with dialogue | LLM script of narration beats per format recipe (`llm.py`) | P | Story/dialogue prompt with speakers, acts, reaction beats; structured output |
| Scene breakdown | about 65 shots, about 3 s, CU/MS/WS grammar | Beat = sentence = one visual, about 7–8 s | P, ARCH | Shot-list layer above beats (§13) |
| Character creation | 2 named + generic crowd | None | N, EXT | Character bible generation (image model) |
| Character reference management | Implied by consistency | None (`packages/characters` stub) | N, ARCH | Character registry + reference asset store |
| Character consistency | High, with one wardrobe slip | n/a (stock photos) | N, EXT | Reference-conditioned keyframes; QC |
| Background generation | One persistent set + inserts | Stock search only (`media_resolve.py`) | N, EXT | Image generation for sets and inserts |
| Scene illustration | Per-shot keyframes with characters in set | n/a | N, EXT | Keyframe generation with refs |
| Character facial animation | Brows, eyes, expressions | Procedural transforms on stills only | N, EXT | Audio-driven model / i2v |
| Phoneme-level lip-sync | Yes (§4) | None | N, EXT | Audio-driven talking-character provider |
| Character body animation | Walks, turns, upper body | None | N, EXT | i2v for action shots; avatar models for speaking gestures |
| Gesture generation | Semantically matched (S42) | None | N, EXT | Prompted gestures per shot (LLM selects); provider prompt control |
| Multi-character dialogue | Cat ↔ wolf, per-speaker shots | One narrator; `dialogue_card` is text only | N, ARCH | Speaker-attributed lines, per-character voices, shot-per-speaker planning |
| Voice generation | 2 distinct persistent voices | Kokoro / ElevenLabs, one voice per video (`tts.py`) | P | Voice per character (ElevenLabs voice IDs / Kokoro voices) |
| Camera movements | Mostly locked-off; framing variety by cut | Procedural push, pull, shake (`scene-import.ts` `cameraChannels`) | P | Framing comes from keyframes; keep procedural moves as polish |
| Scene transitions | Hard cuts, end on black | Rich transition set (`mapTransition`) | I | Just use cuts |
| Subtitles | Word-by-word, single word | Word-synced captions from Whisper timings (`timeline.py`, scene-import) | I | Add a "single word" style preset if missing; use TTS timestamps |
| Audio synchronisation | Line-accurate; cuts on sentence boundaries | Per-beat VO tracks at beat starts | P | Line-level tracks aligned to shots; fix the ducking gap (companion audit §9) |
| Final video composition | Character clips + screen inserts + captions + audio | Editor composites video, image, text, mattes, audio; MP4 export (`packages/export`) | I (P for scale) | Referenced assets instead of data URLs; server render for long videos |
| Insert compositing (screen swaps) | Yes | Image nodes with transform; track mattes | I | Place insert layers at the screen rectangle |
| Alpha-channel character layers | Not required by the reference | MP4 only; no alpha, no chroma key | N | Only if separate character/background layers are wanted (Architecture B or C variants) |
| Async provider jobs | Implied | Sync `Provider.generate()`; single worker | N, ARCH | Async submit/poll provider contract, durable queue |
| Asset storage at video scale | about 65 clips | base64 in `scene.json`, 6 MB/clip cap | N, ARCH | Object store + URL references (`apps/api` CAS exists) |
| Exact tool and frame rate used by the reference | — | — | ? | Not determinable from the file |

---

## 8. AI Provider and API Comparison [EXT]

Pricing source quality: **(O)** = official provider page or docs; **(T)** = third-party aggregator or reseller, often citing official pages; prices can change. Retrieved 2026-10-30.

### 8.1 Character and image generation
| Provider / model | Character consistency approach | Multi-reference | Price per image | Notes |
|---|---|---|---|---|
| **OpenAI GPT Image (2 / 2.5)** | Image edits with input images | Yes (multiple input images) | GPT Image 2: about $0.006 low / $0.053 medium / $0.211 high at 1024² **(T)** | Strong prompt adherence and text rendering; GPT Image 1.5 and 1 Mini retire 2026-12-01 **(T)** |
| **FLUX.1 Kontext [pro]/[max]** (Black Forest Labs) | In-context editing, "character-consistent multi-turn editing" (vendor and third-party description) | Kontext Multi variants | $0.04 / $0.08 **(O)**; FLUX.2 $0.014–0.07 **(O)** | Also on fal and Replicate; [dev] open weights are non-commercial |
| **Google Gemini image ("Nano Banana")** | Multi-image fusion, character consistency | Yes (about 3–5 refs, secondary source) | 2.5 Flash Image $0.039 (legacy, retiring 2027-03-15); Nano Banana 2 $0.045–0.101 **(T)** | Gemini API key already configured in SeaBytes `.env` (name only checked) |

**Assessment [REC]:** all three can produce turnaround sheets, expression sheets and in-set keyframes from references. None guarantees wardrobe continuity (the reference itself slips), so the pipeline needs a **reference set per character** (front, three-quarter, profile, plus an expression sheet) and **vision QC** per keyframe. The choice should come from the bake-off on our style. Start with two providers behind one `ImageProvider` interface.

### 8.2 Image-to-video and character animation
| Provider | Capability | Price | Talking / lip-sync? |
|---|---|---|---|
| **Kling 3.x image-to-video** | High-quality motion from a start frame (+ end frame); prompts for action | about $0.084–0.168/s by mode **(T)** | Separate Lip Sync and Avatar endpoints (§9) |
| **Runway Gen-4 Turbo / Gen-4.5** | i2v | $0.05/s and $0.12/s ($0.01/credit) **(T citing API page)** | **Act-Two**: drives a character image from a *human performance video*, $0.05/s **(T)**. Needs an actor recording, so not fully automatable |
| **Google Veo 3.1** | i2v/t2v **with native audio including speech**; up to 3 reference images (secondary sources disagree, 3–4) | Lite $0.05–0.08/s, Fast $0.10–0.12/s, Standard $0.40/s (4K $0.60) **(T citing Google page 2026-10-13)** | Generates its own dialogue and lip-sync from quoted prompt text. **No voice-ID control found**, and speech pronunciation is reported as inconsistent **(T)** |
| **Wan 2.2 S2V** (Alibaba, open weights Apache-2.0) | Speech-to-video: portrait + audio → lip, face and body motion | Hosted on WaveSpeed and RunComfy (async); or self-host on GPU | Audio-driven; **stylised/cartoon performance untested** |

**Key point [REC]:** generic image-to-video does **not** give dialogue lip-sync driven by our own TTS audio. Veo-style native audio does lip-sync, but to a voice we don't control, which breaks persistent character voices across shots. So for talking shots, use an **audio-driven** model (§9). Use i2v for walks, reactions, wides and insert animation.

---

## 9. Dedicated Lip-Sync Technology Assessment [EXT]

| Solution | Input → output | Cartoon / animal support (evidence) | Quality signals | API & async | Price |
|---|---|---|---|---|---|
| **Sync Labs (sync.so)**: lipsync-2, lipsync-2-pro, sync-3 | Video + audio → re-lipped video | **Docs: "our models don't currently support animals or non-humanoid characters."** Says it works on "animations" generally. Our muzzled humanoid wolf is **unproven** | Active-speaker detection; sync-3 preserves speaker style and emotion, handles profiles and occlusion, can open silent lips (generic); lipsync-2 needs existing speaking motion | REST, async | (O) lipsync-2 $0.04–0.05/s; 2-pro $0.067–0.083/s; sync-3 $0.107–0.133/s; pricing page also shows a flat $0.05/s |
| **Hedra Character-3** | Start image + audio (+ text prompt) → talking video | **Official model page examples: talking fox, cat podcast host, panda, claymation, stop-motion**; third parties report cartoons, animals and illustrations accepted | Expressive face and upper body; weaker body and environment control (third party) | REST API, prepaid wallet; 1:1, 16:9, 9:16 | (O) 540p $0.025/s, 720p $0.05/s, 1080p $0.0625/s |
| **ByteDance OmniHuman (v1.5 / v2)** via fal or BytePlus | Image + audio (+ prompt) → talking or performing video incl. gestures | Third-party article: works with cartoon characters and animals; fal docs focus on humans | Full-body gestures and expression; audio up to 30–60 s | fal queue API (async) | (T) fal v1.5 $0.14–0.16/s; v2 $0.105/s; BytePlus about $0.07/s |
| **Kling Avatar / Kling Lip Sync** | Avatar: image + audio → video. Lip Sync: video + audio, with face-identification step | **No statement found**; a third-party doc says the identify step detects "human faces" | Two-step identify → sync; async with callback | Official Kling API | (O, reported) Avatar 0.4 units/s at 720p, 0.8 at 1080p; (T) unit about $0.14 → about $0.056/0.112/s; resellers $0.045–0.15/s; Lip Sync about $0.012–0.017/s (T) |
| **Veo 3.1 native dialogue** | Prompt / image → video with speech | Generates any style; voice not controllable | Strong reported lip-sync; speech errors reported | Gemini API | see §8.2 |
| **Rhubarb Lip Sync** (open source) | WAV/OGG (+ optional transcript) → mouth-cue timeline (A–F, optional G/H/X; Preston Blair mapping) | **Designed for 2D cartoon replacement mouths** | Deterministic; no face synthesis; needs a rig with drawn mouths | Local CLI; JSON output | Free (licence to confirm in repo) |
| **Rive** (state machines, web runtime) | Viseme input drives the mouth state machine | Any 2D character you rig (Duolingo-style) | Deterministic, crisp | Web runtime; would need a new SeaBytes node kind (`packages/characters` stub already names Rive) | Tooling cost + art |
| **Live2D Cubism** | Audio volume → mouth-open parameter (official SDK samples) | Any rigged 2D art | Volume-based, **not phoneme-based** officially | SDK (web, native) | Licence-based |
| Adobe Character Animator / Moho / Cartoon Animator | Desktop lip-sync from audio and transcript | 2D rigs | Good, but manual | **No API found** for Character Animator (2024 community statement); Moho only via scripts | Not automatable for SeaBytes |
| ElevenLabs timestamps | TTS + **character-level** alignment (`/with-timestamps`) | n/a | Exact timing for captions and cue planning | Sync REST | Included with TTS |

**Conclusions [REC]:**
1. **Primary candidates for our animal characters:** Hedra Character-3 (strongest public evidence of animal and cartoon talking characters) and OmniHuman (gestures and full body). Kling Avatar is the third candidate, untested on muzzles.
2. **Sync Labs** is a *candidate to test* on our humanoid wolf, but must not be assumed suitable. Its own docs exclude animals and non-humanoids.
3. **Audio-driven avatar models generate the character and the visible background together** from the start frame. Lip-sync therefore requires **audio first** and a **finished keyframe** (character already in set). Background, character art and audio can be *authored* independently, but they must be **fused into the keyframe before animation**, and the audio must be final before the talking clip is generated. Anything outside the generated frame (screen inserts, captions, music, SFX) can be composited later in the editor, exactly as the reference does.
4. A **deterministic fallback** exists for recurring mascots: Rhubarb cues → Rive or a sprite mouth rig in a new SeaBytes node kind (Architecture B).

---

## 10. Production Architecture Comparison

**Architecture A — fully generative video.** Per-shot clips straight from a video model with native speech (Veo 3.1), or i2v plus lip-sync for everything.

**Architecture B — rigged 2D characters.** AI writes the story, picks expressions and gestures, and designs sets. Characters are pre-built rigs (Rive, Spine, or sprite sheets with replacement mouths) animated deterministically from Rhubarb or TTS visemes, inside SeaBytes via a new node kind.

**Architecture C — hybrid.** AI character bible and sets → reference-conditioned keyframes → per-character TTS → audio-driven talking clips for dialogue shots → i2v for action and wides → editor composites inserts, captions and audio. Rigs are optional for recurring mascots later.

Scores: 1 = poor, 5 = excellent. These are judgements based on §§4–9 and are [EST].

| Criterion | A: fully generative | B: rigged 2D | C: hybrid |
|---|---|---|---|
| Visual quality vs reference | 5 | 2–3 (limited animation unless heavy art investment) | 4–5 |
| Lip-sync quality | 3–4 (good, but voice not ours with native audio) | 4 (deterministic, crisp, simpler shapes) | 4–5 (audio-driven on our voices) |
| Character consistency | 2–3 (drift per clip) | 5 | 4 (reference sets + QC) |
| Natural movement | 4–5 | 2–3 | 4 |
| Production time per video | Medium–long (many retries) | Fast once rigged | Medium |
| API cost per video | High ($150–400+ at Veo Standard with retries) | Lowest marginal ($1–5) but high up-front art cost | Medium ($30–70 standard) |
| Implementation complexity | Medium | High (rigging pipeline, new renderer node kind, art) | Medium–high |
| Reliability | Low–medium | High | Medium (fallbacks per stage) |
| Scalability (new characters / topics) | High | Low (each character needs a rig) | High |
| Fit with SeaBytes | Medium (editor reduced to captions) | Medium (needs `characters` node kind) | **High** (editor stays the compositor; existing captions, audio, export) |

**Recommendation [REC]: Architecture C.**
- It is the only option that reproduces the reference's *look* (painterly, fluid, generative) **and** its *voices* (persistent per character) **and** keeps SeaBytes' editor as the assembly stage.
- A's native-speech models can't hold a character voice across 50 shots.
- B is excellent for a long-running mascot series, but it is a separate art-production investment and visually below the reference.
- C also degrades gracefully. A failed talking clip can fall back to a still keyframe with the line as a caption, or to a wide shot. A failed provider can fall back to another behind the same interface.

---

## 11. Recommended Architecture (Architecture C, detailed)

| # | Stage | Recommended tech (candidates) | Input → output | SeaBytes integration point | Async | Parallel | Failure modes | Cost driver |
|---|---|---|---|---|---|---|---|---|
| 1 | Topic / story intake | Existing `AISceneModal` + `ingest.py` | Topic or source → brief | Extend modal (new "Animated story" format) | No | — | Bad input | — |
| 2 | Narrative + dialogue | Existing LLM chain (Gemini/OpenRouter/Ollama) + structured output | Brief → story JSON (acts, lines, speakers) | `llm.py` + new `prompts/formats/animated_story/` | Yes (job) | No | Invalid JSON → retry (existing) | Negligible |
| 3 | Cast & speakers | LLM | Story → `characters[]` (look, wardrobe, voice, personality) | New `animation/characters.py` registry | Yes | — | Vague descriptions | Negligible |
| 4 | Character bible | Image model (GPT Image / FLUX Kontext / Gemini image) | Description → turnaround + expression sheet (about 8–12 images) | New `ImageProvider` adapters; assets stored and reused | Yes | Yes (per character) | Off-model art → user approval gate | $0.3–2.5 per character, reusable |
| 5 | Storyboard / shot list | LLM | Story + cast → `shots[]` (speaker, line ids, framing, action, expression, insert, duration about 2–4 s) | New `animation/shots.py`; replaces beat segmentation for this format | Yes | — | Too many or too long shots → validator (pattern of `llm._validate`) | Negligible |
| 6 | Sets & inserts | Image model | Set and insert prompts → images | `ImageProvider` | Yes | Yes | Style drift → style refs | about $0.04–0.2 per image |
| 7 | Dialogue audio | ElevenLabs (voice ID per character) / Kokoro (free path) / OpenAI TTS | Lines → WAV per line + timestamps | Extend `tts.py` into a `TTSProvider` interface; per-character voice map | Yes | Yes (per line) | Quota or 5xx → retry; pronunciation fixes | about $0.08 / 1k chars (ElevenLabs v3) |
| 8 | Timing analysis | ElevenLabs character timestamps or Whisper (existing) + optional Rhubarb | WAV → word timings, speech spans | Existing `captions/timeline.py` | Yes | Yes | Misalignment → Whisper fallback | Free |
| 9 | Shot keyframes | Image model with character + set refs | Refs + framing/expression prompt → keyframe | `ImageProvider`; storyboard review UI (existing preview grid pattern) | Yes | Yes | Identity drift → auto-QC + reroll | 1.5–3 attempts per shot |
| 10 | Talking-shot animation | Hedra Character-3 / OmniHuman / Kling Avatar (bake-off); Sync Labs as an optional polish pass if it handles our characters | Keyframe + line audio (+ gesture prompt) → MP4 | New `LipSyncProvider` (async submit/poll/fetch) | **Yes (minutes)** | Yes (rate-limited) | Face not detected on muzzle; mouth artefacts; identity drift → retry, fallback provider, or fallback to still + caption | $0.025–0.16/s |
| 11 | Action / wide / reaction shots | Kling i2v / Runway Gen-4 / Veo 3.1 Fast (silent) | Keyframe (+ end frame) + action prompt → MP4 | New `VideoProvider` | Yes | Yes | Morphing, extra limbs → retry | $0.05–0.17/s |
| 12 | Clip validation | Lip-sync metrics (§4 method) + vision-LLM identity check + duration check | Clip → pass/fail + scores | New `animation/qc.py`; extends `verify_watchability` concept | Yes | Yes | False negatives → human review | Small |
| 13 | Subtitles | Existing caption system (single-word style) | Timings → caption nodes | `scene-import.ts` text pipeline | No | — | — | — |
| 14 | Assembly | Editor compiles an extended `scene.json` (shot → video node + insert layers + per-line audio tracks + captions) | Scene → Project | `compileSceneToProject` + new `animated_shot` archetype | No | — | — | — |
| 15 | Render | Existing `exportToMp4` (browser); later `renderworker` | Project → MP4 | `packages/export` | Yes (client) | — | Long-video memory → server render (later) | Free / compute |

**Independent vs joint generation [REC]:**

| Element | Authored separately? | Combined when? |
|---|---|---|
| Audio | Yes, and it must be **final first** | Drives the talking clip |
| Character art | Yes | **Inside the keyframe**, before animation |
| Background / set | Yes | **Inside the keyframe**, before animation |
| Talking animation + visible background | **No** | Generated together from keyframe + audio |
| Screen inserts, captions, music, SFX | Yes | In the editor after animation |
| Separate character layer over a live background | Only with an alpha or matte source | Needs background removal or matte output, plus the existing track-matte pass. Not needed to match the reference. |

---

## 12. Cost Estimates (147 s video, about 52–65 shots) [EST]

**Assumptions** (from §3):
- About 50 s of talking CU/MCU/MS and about 30 s of lectern MS, all treated as talking shots: **about 80 s talking**.
- About 66 s of wides, inserts and reactions; about 60% of it animated with i2v.
- About 15 inserts, 6 sets or angles, 2 main characters and 1–2 secondary.
- About 2,200 characters of dialogue.
- Retry multipliers are stated per tier. Billing minimums (for example 5 s clip minimums on some i2v APIs) raise costs, so billed seconds are rounded up.

Prices come from §§8–9, with source quality noted there. **All totals are estimates**, not quotes.

| Line item | Draft | Standard | High quality |
|---|---|---|---|
| LLM (story, shots, QC prompts) | <$0.10 | <$0.20 | <$0.50 |
| Character bible (one-time, reusable) | 16 imgs × $0.04 = $0.64 | 30 × $0.05 = $1.50 | 40 × $0.13–0.21 = $5–8 |
| Sets + inserts | 21 × $0.04 = $0.84 | 21 × 1.5 tries × $0.05 = $1.60 | 21 × 2 × $0.13–0.21 = $5.5–9 |
| Shot keyframes | 55 × 1.2 × $0.04 = $2.6 | 60 × 2 × $0.05 = $6 | 65 × 2.5 × $0.13–0.21 = $21–34 |
| Dialogue TTS (ElevenLabs) | Kokoro: $0 | 2,200 × 2 takes × $0.08/1k = $0.35 | × 3 takes = $0.53 |
| Talking-shot animation | 80 s × 1.3 × $0.025 (Hedra 540p) = **$2.6** | 80 s × 1.8 × $0.05–0.14 (Hedra 720p / OmniHuman) = **$7–20** | 80 s × 2.5 × $0.0625–0.16 (1080p) = **$12.5–32** |
| Optional lip-sync polish (sync-3, *if* it supports our characters) | — | — | 50 s × 1.5 × $0.107–0.133 = $8–10 |
| Action / wide i2v | 40 s × 1.2 × $0.05–0.07 (Veo Lite / Kling std) = $2.4–3.4 | 50 s × 1.8 × $0.084–0.12 = $7.5–11 | 66 s × 2.5 × $0.168–0.40 (Kling pro / Veo Std) = $28–66 |
| Rendering | Browser: $0 | Browser: $0 | Server render about $0.1–0.5 compute (later phase) |
| **Total per video** | **about $8–15** (incl. bible; about $7–13 reusing it) | **about $30–70** (wide range from the provider choice in two lines) | **about $120–220** |

**Reuse savings:** with a fixed cast and set (as in the reference series format), the character bible, set plates and many insert styles carry over. Reusing approved **keyframe poses** (lectern MS, CU) as start frames for new lines saves about 30–50% of keyframe cost and improves consistency. Talking-clip seconds dominate the cost and cannot be reused across lines.

**Not included:** human review time, failed-job overhead beyond the multipliers, provider minimum top-ups (for example Runway's $10 minimum), subscription tiers, music licensing.

---

## 13. Proposed SeaBytes Integration Architecture

**Design principles [REC]:**
- Preserve everything that works.
- Add an **animation production module** in the Python service with **capability-specific provider adapters**.
- Keep `scene.json` as the hand-off.
- Let the editor remain the compositor.

| Component | Action | Notes |
|---|---|---|
| `apps/editor` editor, renderer, effects, export | **Untouched** core; small extension | New `animated_shot` handling in `scene-import.ts` uses existing `video` / `image` / `text` node kinds and `AudioTrack` |
| `AISceneModal` | **Extend** | New "Animated story" format; cast approval → storyboard (keyframes) approval → animate; per-shot reroll (reuse the existing reroll pattern) |
| `apps/python/src/llm.py`, `generation.py`, `providers/` (LLM) | **Extend** | Add structured-output / system-prompt support; story and shot prompts as new format recipes |
| `tts.py` | **Extend → `TTSProvider`** | Voice per character; return timestamps; existing Kokoro and ElevenLabs as adapters |
| `captions/timeline.py` | **Reuse** | Line-level timings |
| `media_resolve.py` (stock) | **Keep** | Still useful for non-animated formats; not used by the animated format |
| New `apps/python/src/animation/` | **Introduce** | `story.py`, `characters.py` (registry), `shots.py`, `orchestrator.py` (per-shot state machine), `qc.py` (lip-sync metrics + vision identity check) |
| New `providers/image/`, `providers/video/`, `providers/lipsync/`, `providers/tts/` | **Introduce** | Common async contract: `submit(req) → job_ref`, `poll(job_ref) → status`, `fetch(job_ref) → asset`, plus `estimate_cost(req)` and `capabilities` (e.g. `supports_non_human_faces`) |
| Job orchestration (`_JOBS`, single thread) | **Replace for this module**, keep for legacy formats | Persistent job + shot table, worker pool with per-provider rate limits; SQLite first, Postgres later (`infra/docker-compose.yml` already sketches Postgres/MinIO) |
| Asset storage | **Introduce referencing** | Write generated media to the `apps/api` disk CAS (`POST /assets/upload`, served at `GET /assets/:id/object/:variant` with CORS); `scene.json` carries URLs, not data URLs; `AssetRef.provenance = "generated"`, `meta` = prompt, refs, model, seed, cost |
| Cost ledger | **Introduce** | Per call: provider, model, seconds or images, price, job, shot |
| `apps/renderworker` | **Later** | Headless export for long videos |
| `packages/characters` | **Optional later** (Architecture B track) | Rive / sprite-rig node kind driven by Rhubarb cues |

```mermaid
flowchart LR
    subgraph Editor["apps/editor (React + Pixi) — existing"]
        M[AISceneModal<br/>+ Animated story format<br/>cast / storyboard / shot review]
        CI[scene-import.ts<br/>+ animated_shot archetype]
        ED[Editor timeline<br/>video · image · text · mattes · audio]
        EX[packages/export<br/>exportToMp4]
        M -->|approve & import| CI --> ED --> EX
    end

    subgraph Py["apps/python — FastAPI"]
        API[server.py<br/>+ /api/story/* /api/shots/* endpoints]
        subgraph Anim["NEW animation/ module"]
            ST[story.py<br/>narrative + dialogue]
            CH[characters.py<br/>registry + bible]
            SH[shots.py<br/>shot list]
            OR[orchestrator.py<br/>per-shot state machine]
            QC[qc.py<br/>lip-sync metrics · identity check]
        end
        EXI[existing: llm.py · generation.py<br/>tts.py · captions/timeline.py]
        subgraph Prov["providers/ — adapters (async contract)"]
            PL[llm: gemini · openrouter · ollama]
            PI[image: gpt-image · flux-kontext · gemini-image]
            PT[tts: elevenlabs · kokoro · openai]
            PS[lipsync/avatar: hedra · omnihuman · kling-avatar · sync]
            PV[video: kling · runway · veo]
        end
        DB[(NEW job/shot store<br/>+ cost ledger)]
    end

    subgraph Store["apps/api — existing Fastify"]
        CAS[(disk CAS object store<br/>/assets/upload · /assets/:id/object)]
    end

    M -->|submit / poll| API --> OR
    OR --> ST & CH & SH & QC
    ST & SH --> EXI --> PL
    CH --> PI
    OR --> PI & PT & PS & PV
    OR <--> DB
    PI & PT & PS & PV -->|generated media| CAS
    API -->|scene.json with asset URLs| M
    CI -->|fetch media by URL| CAS
```

```mermaid
stateDiagram-v2
    [*] --> Planned: shot in shot list
    Planned --> AudioReady: TTS line(s) generated + timed
    AudioReady --> KeyframeDraft: image provider (refs + framing)
    KeyframeDraft --> KeyframeApproved: auto-QC pass / user approve
    KeyframeDraft --> KeyframeDraft: reroll
    KeyframeApproved --> Animating: talking? lipsync provider : i2v provider
    Animating --> Validating: clip fetched to CAS
    Animating --> Fallback: provider error / timeout (after retries)
    Validating --> Done: lip-sync + identity + duration pass
    Validating --> Animating: fail → retry or alternate provider
    Fallback --> Done: still keyframe + caption, or alternate shot
    Done --> [*]
```

---

## 14. Mermaid Diagrams — Reference Production Model (inferred) and End-to-End Flow

```mermaid
flowchart TD
    subgraph Inferred["How the reference was most likely built [EST]"]
        A1[Script with 2 speakers] --> A2[Character + set design<br/>consistent illustrated keyframes]
        A1 --> A3[Two distinct voices]
        A2 & A3 --> A4[Audio-driven talking clips per shot<br/>neural mouth re-synthesis]
        A2 --> A5[Non-talking clips: walks, wides, reactions]
        A2 --> A6[Insert illustrations]
        A4 & A5 --> A7[Edit: about 3 s shots, hard cuts]
        A6 -->|composited on the projection screen| A7
        A7 --> A8[Word-by-word captions + crowd SFX + mix]
    end
```

```mermaid
sequenceDiagram
    participant U as User (AISceneModal)
    participant P as Python API / orchestrator
    participant L as LLM
    participant I as Image provider
    participant T as TTS provider
    participant S as Lip-sync / avatar provider
    participant V as i2v provider
    participant C as apps/api CAS
    participant E as Editor + exporter
    U->>P: topic + "Animated story"
    P->>L: story + dialogue + cast
    P->>I: character bible (if new cast)
    P-->>U: approve cast
    P->>L: shot list
    par per line
        P->>T: synthesize line (character voice) + timestamps
    and per shot
        P->>I: keyframe (character refs + set)
    end
    P-->>U: storyboard review (keyframes + audio)
    par per talking shot
        P->>S: submit(keyframe, line audio, gesture prompt)
        S-->>P: poll... done
    and per action shot
        P->>V: submit(keyframe, action prompt)
        V-->>P: poll... done
    end
    P->>C: store clips, audio, inserts
    P-->>U: scene.json (URLs)
    U->>E: import → composite inserts, captions, audio → export MP4
```

---

## 15. Implementation Roadmap

| Phase | Scope | Components affected | New integrations | Outcome | Dependencies | Risks | Acceptance criteria |
|---|---|---|---|---|---|---|---|
| **0. Provider bake-off** (no app changes) | Standalone scripts in a scratch folder: one original character, 3 keyframes, 2 voice lines; run through 3 talking-character providers + 2 i2v | None | Hedra, OmniHuman (fal), Kling Avatar; optional Sync Labs test; one image provider | Evidence-based provider choice | API keys and budget (about $20–40) | Muzzle not detected; ToS on generated characters | Lip-sync metrics within reach of the reference (§16); identity is stable across 3 clips |
| **1. Integrated POC** | One animated scene end to end inside SeaBytes | `providers/` (async contract), new `animation/` (minimal), `server.py` new endpoint, `scene-import.ts` `animated_shot`, AISceneModal "POC" format | Chosen image, TTS and lip-sync providers | §16 spec met | Phase 0 | 6 MB data-URL cap (keep the POC clip under 6 MB, or use the CAS URL path) | §16 checklist |
| **2. Story & character system** | Story/shot IR, character registry + bible, storyboard approval UI | `animation/story.py`, `characters.py`, `shots.py`, modal | Second image provider | Multi-shot single-character videos | Phase 1 | Shot-count explosion → cost | 10+ shot video with consistent identity (vision QC ≥ threshold) |
| **3. Dialogue & composition** | Multi-character dialogue, per-character voices, reaction shots, insert compositing, single-word captions | `tts.py` → `TTSProvider`, scene-import inserts, caption preset | ElevenLabs voices per character | Reference-style 2-character scene | Phase 2 | Two faces in frame confuse lip-sync → single-speaker shot rule | Correct speaker animated in 95% of dialogue shots |
| **4. Production hardening** | Durable job/shot store, retries, server-side cancel, cost ledger + budget caps, CAS asset referencing | Orchestrator, storage, `apps/api` integration | — | Reliable 2–3 min videos | Phase 3 | Migration of the legacy pipeline (keep separate) | Restart-safe resume; cost per video reported within 10% |
| **5. Quality & scale** | Automated QC gates, provider routing and fallback, server render, prompt libraries for gestures and expressions | `qc.py`, `renderworker` | Fallback providers | Hands-off generation with review | Phase 4 | Provider price or model churn | 147 s video in the target cost band; human-rated quality ≥ the reference on a rubric |
| **6. (Optional) Rigged mascot track** | Rive or sprite node kind + Rhubarb visemes for recurring characters | `packages/characters`, renderer | Rive runtime, Rhubarb | Cheap, deterministic series production | Independent | Art investment | Lip-sync cue accuracy; 60 fps playback in the editor |

---

## 16. Proof-of-Concept Specification

**Goal:** prove *actual synchronised character speech* inside the SeaBytes pipeline, not a still with narration over it.

**Content:**
- One **original** anthropomorphic character, inspired by the reference's style but not a copy of it: an original species or design, suit, gloves.
- One generated illustrated set (for example a lectern on a stage).
- One 6–10 s line of dialogue with a natural pause.
- One expression change (for example neutral → sly smile).
- One gesture (for example a raised index finger on the key word).

**Pipeline:**
1. Generate a character reference sheet (front, three-quarter, 3 expressions) with an image provider.
2. Generate the set plate.
3. Generate a keyframe: the character at the lectern in MCU, conditioned on the refs and the set.
4. Generate the TTS line (ElevenLabs voice ID, or Kokoro on the free path), with timestamps.
5. Talking clip: keyframe + audio + prompt ("raises index finger on '<word>', shifts to a sly smile") → provider chosen in Phase 0.
6. Optional second shot: a CU from a second keyframe of the same character, to test identity across shots.
7. Emit `scene.json` with an `animated_shot` beat (video asset + audio track + word captions). Import into the editor, add a screen-insert image layer, export MP4 with `exportToMp4`.

**Acceptance criteria** (measured with the §2.2 method, using the reference as the benchmark):

| # | Criterion | Threshold |
|---|---|---|
| 1 | Mouth motion, speech vs pause | ≥ 2.5× (reference CUs: 2.0–200×) |
| 2 | Openness correlation with the audio envelope at the best lag | r ≥ 0.4, with best lag within ±2 frames (reference: 0.36–0.71) |
| 3 | Closure after the last word | Mouth closed within ≤ 4 frames |
| 4 | Viseme variety | Visibly different rounded vs spread vs closed shapes in a 15 fps mouth strip |
| 5 | Identity across 2 shots | Same face markings, wardrobe and proportions (vision-LLM check + human sign-off) |
| 6 | Expression change | Visible within the clip |
| 7 | Gesture | Visible within the clip, roughly timed to the key word |
| 8 | Editor round trip | Clip imports as a `video` node, plays in preview, and the exported MP4 keeps sync (A/V offset ≤ 1 frame) |
| 9 | Cost | Total POC API spend ≤ $25, logged per call |

**Explicit non-goals for the POC:** multi-character dialogue, durable queue, server render, story generation (the line can be hand-written).

---

## 17. Risks, Assumptions and Unresolved Questions

**Risks**
- **Muzzle lip-sync support.** Sync Labs excludes animals and non-humanoids. Hedra shows animal examples, but there is no SLA. Mitigation: Phase 0 bake-off across 3 providers, and a design that suits muzzle-friendly animation (the reference's wolf has human-like lips on a muzzle).
- **Identity drift across 50+ clips**, as in the reference's own wardrobe slip. Mitigation: reference sheets, reusing approved keyframe poses, vision QC.
- **Price and model churn.** Several models are retiring (GPT Image 1.5 on 2026-12-01; Gemini 2.5 Flash Image on 2027-03-15), and third-party prices conflict. Mitigation: adapters, a cost ledger, and checking official pages before committing.
- **Provider terms of service** on generated characters, likeness and content policies, and on API vs studio credit wallets (Hedra API uses a separate wallet).
- **Asset scale.** The current data-URL design breaks beyond a POC (6 MB/clip cap, localStorage overflow). Phase 4 is required for full videos.
- **Browser export** of 147 s with about 60 video layers could be memory-heavy. Mitigation: server render (Phase 5), or pre-concatenating clips.
- **Long provider latencies** (minutes per clip) against the single-worker executor. A worker pool is needed by Phase 2.
- **Originality.** The reference is third-party content. Build original characters and style; don't replicate the reference's characters.

**Assumptions**
- About 80 s of talking-shot screen time per 147 s video, matching the reference mix.
- 1.2–2.5× retry multipliers.
- ElevenLabs remains the voice provider for persistent voices (a key is already present in `.env`; only the name was checked).

**Unresolved questions**
- The exact tool and settings behind the reference's lip-sync, and whether any manual cleanup was done.
- Whether a background music bed is present (not established acoustically).
- The reference's native generation frame rate.
- Kling Avatar / Lip Sync behaviour on non-human faces (no documentation found; the face-identify step is described as human-face detection by a third party).
- Hedra and OmniHuman API terms for commercial use of generated stylised characters.
- Whether talking-model output supports **9:16 at 1080p** for every candidate. Hedra lists 9:16 at up to 1080p; OmniHuman v1.5 lists 1080p only for ≤30 s audio.

---

## 18. Source Code References [CODE]

| Area | Location |
|---|---|
| Job API, single worker, reroll | `apps/python/src/server.py` (`_EXECUTOR` line 102, `_run_pipeline`, `reroll`) |
| LLM script generation + validation | `apps/python/src/llm.py` (`generate_script`, `_validate`, `assign_composition`) |
| LLM provider abstraction | `apps/python/src/generation.py`, `apps/python/src/providers/base.py`, `providers/__init__.py` (`REGISTRY`) |
| TTS (Kokoro / ElevenLabs, one voice) | `apps/python/src/tts.py` (`synthesize`, `_resolve_voice`), `providers/elevenlabs_tts.py` |
| Word timing / captions | `apps/python/src/captions/captions.py`, `captions/timeline.py`, `captions/caption_director.py` |
| Stock visuals + 6 MB cap | `apps/python/src/media_resolve.py` (`MAX_VIDEO_BYTES` line 49, `resolve_visual`) |
| Scene assembly | `apps/python/src/scene_export.py` (`build_scene`, `_ARCHETYPE_SYNTHESIZERS`) |
| Format recipes | `apps/python/prompts/formats/*/{format.yaml,prompt.txt}`, `apps/python/src/formats.py` |
| Editor client for generation | `apps/editor/src/persistence/scene-generate.ts` |
| Generate / preview / reroll UI | `apps/editor/src/components/AISceneModal.tsx` |
| Scene → Project compiler | `apps/editor/src/persistence/scene-import.ts` (`compileSceneToProject`, `buildBeatGroupFromLayers`, `cameraChannels`, `mapTransition`) |
| Node kinds (no character / rig kind) | `packages/nodekinds/src/register-builtins.ts` |
| Video decode (MP4 / WebCodecs only) | `packages/media/src/decoder.ts`, `decode-cursor.ts`, `mp4-demux.ts` |
| Track mattes (alpha / luma) | `packages/core/src/types/matte.ts`, `packages/renderer-webgl/src/passes/matte-pass.ts` |
| Export | `packages/export/src/index.ts` (`exportToMp4`), `audio-render.ts` |
| Asset model (`provenance: "generated"`) | `packages/core/src/types/project.ts` |
| Audio track (gain automation) | `packages/core/src/types/audio-track.ts` |
| Disk CAS + upload / transcode | `apps/api/src/storage/object-store.ts`, `apps/api/src/routes/upload.ts`, `apps/api/src/transcode/worker.ts` |
| Stubs relevant to animation | `packages/characters/src/index.ts` (Rive/Spine/puppet planned), `packages/renderer-three`, `apps/renderworker` |

### Evidence files
[`assets/reference-analysis/`](assets/reference-analysis/):
- `sheet_01–09.jpg`: first, middle and last frame of every detected shot.
- `subshots.jpg`: sub-shots inside long segments.
- `strip_S11.png`, `strip_S50.png`, `strip_S15.png`: word-labelled mouth crops.
- `S11_wolf_XCU.png`, `S13_cat_vs_wolf.png`, `S50_wolf_CU.png`: audio envelope vs mouth motion, openness and control-region plots.
- `lipsync_report.json`: raw metrics.

### External sources consulted (2026-10-30)
- Sync Labs: [Lipsync models](https://sync.so/docs/models/lipsync), [Billing](https://sync.so/docs/product/billing), [Pricing](https://sync.so/pricing)
- Hedra: [Character-3 model page](https://www.hedra.com/models/video/hedra/character-3), [Character-3 docs](https://hedra.com/docs/pages/studio/getting-started/character-3)
- ByteDance OmniHuman on fal: [v1.5](https://fal.ai/models/fal-ai/bytedance/omnihuman/v1.5), [v2](https://fal.ai/models/bytedance/omnihuman/v2), [MindStudio overview](https://www.mindstudio.ai/blog/bytedance-omnihuman-2-0)
- Kling: [API pricing](https://kling.ai/dev/pricing) (page did not render for direct verification; figures via search summaries), [lip-sync flow (GMI Cloud docs)](https://docs.gmicloud.ai/model-quickstarts/video/kling-lip-sync.md), [FairStack Kling LipSync](https://fairstack.ai/models/kling-lipsync-a2v), [CostBench Kling API](https://costbench.com/software/ai-media-apis/kling-api/), [Pika Kling Avatar v2 pricing](https://dev.pika.art/models/kling/kling-ai-avatar-v2/avatar/pricing)
- Runway: [developersdigest Runway pricing](https://www.developersdigest.tech/models/video-generation/runway), [Act-Two specs (CometAPI)](https://www.cometapi.com/models/runway/act-two/)
- Google Veo: [Veo 3 in Gemini API](https://developers.googleblog.com/veo-3-now-available-gemini-api/), [Veo 3.1 pricing (benchlm)](https://benchlm.ai/media-pricing/veo), [Veo 3.1 review (getimg)](https://getimg.ai/blog/google-veo-3-1-review)
- Images: [BFL pricing](https://docs.bfl.ai/quick_start/pricing), [OpenAI images calculator (costgoat)](https://costgoat.com/pricing/openai-images), [developersdigest OpenAI images](https://www.developersdigest.tech/models/image-generation/openai), [Nano Banana pricing (benchlm)](https://benchlm.ai/media-pricing/nano-banana)
- Voice: [ElevenLabs with-timestamps](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps), [ElevenLabs pricing (developersdigest)](https://www.developersdigest.tech/models/speech/elevenlabs), [gpt-4o-mini-tts (PromptLayer)](https://blog.promptlayer.com/gpt-4o-mini-tts-steerable-low-cost-speech-via-simple-apis/)
- Open source / rigs: [Wan 2.2 S2V (ComfyUI wiki)](https://comfyui-wiki.com/en/news/2025-08-26-wan-s2v-audio-driven-video-generation), [Rhubarb Lip Sync](https://github.com/DanielSWolf/rhubarb-lip-sync), [Duolingo visemes with Rive](https://blog.duolingo.com/world-character-visemes), [Live2D lip-sync (web)](https://docs.live2d.com/en/cubism-sdk-tutorials/native-lipsync-from-wav-web), [Character Animator API thread](https://community.adobe.com/questions-571/api-254010)
