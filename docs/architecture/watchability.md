# Watchability: storytelling and visual direction

Status: implemented locally (not yet committed). Code: `apps/python/src/storycraft.py`,
`apps/python/src/research.py`, `llm.direct_visuals`, and small changes in
`visuals.py`, `scene_export.py` and `presenter.py`. Tests:
`apps/python/tests/test_storycraft.py`.

## 1. Investigation

I traced the pipeline end to end: topic → script (`llm.generate_script`, one
LLM call per attempt) → schema normalisation → type variety → composition
(`assign_composition`) → text intent → TTS (`tts.py`) → beat contracts
(`visuals.py`) → layer synthesis and stock resolution (`scene_export.py` and
`media_resolve.py`) → presenter plan → editor compile → render and export.
To establish a baseline, I generated seven real scripts from the unchanged
pipeline (Gemini Flash): a story, a documentary, an explainer, two
short-forms, a listicle and an ad. I also reviewed the earlier exported test
videos.

### What the baseline output showed

* **Narration:** fact-rich topics came out accurate and readable (the
  Titanic script found the real David Blair locker-key story), but:
  * Every script followed the same line: introduce, explain, next fact, conclude.
  * Openings named the subject instead of creating a question.
  * Rhythm was flat: the Molasses Flood script had 8 sentences, all 15–20
    words, none short.
  * Short-form and listicle scripts addressed the viewer as "you" in every
    beat (8/8 in the brain listicle) and closed on rhetorical questions.
  * Endings moralised ("quiet faithfulness holds the world together") or
    asked a gimmick question.
* **Invented specifics:** the lighthouse story invented dates, distances and
  ship types and presented them as record. The brain listicle stated errors
  as fact (cells "contract by 60%": in fact the space *between* cells
  expands).
* **Visuals:**
  * The calm story used the same composition for all 5/5 beats.
  * Elsewhere, compositions were assigned by rhetorical label: every `flip`
    is eligible for a "comparison" and every `payoff` for a "split screen",
    whatever the sentence says.
  * Both panels of a split, comparison or picture-in-picture beat searched
    the **same query**. The Titanic script's two "comparison" beats were two
    similar ship-bridge photos with a divider. Earlier exports showed a
    doctor/corridor split under "THE SURVIVAL ILLUSION" and a river photo
    inset into a river photo.
* **Image queries** were 2–4 literal nouns by design ("no mood words"). That
  is right for stock search, but nothing asked the query to show what the
  sentence *means*, and nothing marked past versus present. Historical beats
  therefore got modern stock.

### Root causes

| # | Root cause | Where |
|---|---|---|
| 1 | The LLM gets only the topic string. There is no research, so specifics are guesses. | `generate_script` |
| 2 | One fixed arc per format, and the prompts spend most of their words on the JSON schema, motion and query rules, with little on writing craft. Several prompts *ask* for the clichés ("end with a sharp question", "first sentence must create immediate tension"). | `prompts/formats/*/prompt.txt` |
| 3 | The beat `type` vocabulary (hook, insight, tension…) is rhetorical, not narrative. Nothing in the pipeline knows the story's structure or where the turn is. | script schema |
| 4 | Composition is chosen from `type` through a fixed affinity table plus a hash. It is content-blind, so variety is either absent (calm) or arbitrary. | `llm.assign_composition` |
| 5 | Two-panel layouts have no second subject. | `scene_export._synthesize_split_screen_layers`, `_pip_` |
| 6 | Nothing evaluates narration quality, so generic output passes every gate. | `_validate` |

The script, and specifically its lack of structure and direction metadata,
is the primary source. The visual planner amplifies it, because it has
nothing meaningful to work from.

## 2. Changes (inside the existing pipeline: no new service, no extra LLM call)

### Storytelling layer (`storycraft.py`)

`storycraft_block()` is appended to every format prompt (after `str.format`,
so format prompts are untouched). It contains the following.

* **Narrative structures**, as a shortlist per format, ranked by cheap topic
  signals (years and "history" → present-to-past; disasters → chronological;
  why/how → mystery; myth/claim → investigative; habit/app → problem and
  resolution). The model picks one and declares
  `narrative: {structure, question, turn}`.

  | id | for | movements (summary) |
  |---|---|---|
  | chronological | events over time | first stakes → escalation → the turn → unexpected aftermath |
  | present_to_past | something today with a surprising origin | puzzling present → back in time → circumstances, planted detail → turn → present re-seen |
  | mystery | why or how with a non-obvious answer | odd fact → rule out the obvious → narrowing clues → explanation → what it connects to |
  | problem_resolution | habits, products, how-tos | concrete problem moment → cost → why the usual fix fails → what works → the opening moment resolved |
  | documentary | places, phenomena, issues | cold open → context → causal developments → complication → where things stand |
  | investigative | claims, myths, legends | the claim → evidence for → evidence against → what the record supports → why the myth survives |
  | countdown | lists | teaser of the best item → item + sticky detail → escalation with links → top item pays off the teaser |

  | Format | Allowed structures, in preference order |
  |---|---|
  | calm_narrative | present_to_past, chronological, mystery |
  | documentary | documentary, investigative, present_to_past, chronological |
  | explainer_1min / explainer_5min | mystery-led mixes |
  | shortform_tiktok | mystery, problem_resolution, present_to_past, investigative |
  | listicle / listicle_top5 | countdown |
  | howto_steps / ad_commercial | problem_resolution |

* **Craft rules** that override conflicting prompt instructions:
  * start inside the subject;
  * banned signposting and AI clichés;
  * transitions by cause and contrast;
  * a new fact in every beat;
  * varied sentence rhythm;
  * at most one rhetorical question;
  * plant a detail early and pay it off at the turn;
  * an ending that adds meaning;
  * "you" only where natural;
  * at most one emphasis word per beat.
* **Facts.** With source notes, specifics must come from the notes or the
  topic. Without them, the model is told not to invent precise names, dates,
  numbers or quotes, and to tell legends as stories. Accuracy comes before
  drama.
* **Visual direction**, added to every beat:
  * `shot`: wide, detail, people, archival, evidence, contrast, then_now,
    data, presenter or text — the visual *purpose* of the beat;
  * `era`: past, present or timeless;
  * `visual_query_b`, only for contrast and then_now beats.

  The query must show what the sentence means, carry a period cue for past
  beats, and progress through varied shot sizes.

### Factual grounding (`research.py`)

* Uses the Wikipedia public API (no key; three requests at most). It finds
  the top pages and keeps the paragraphs that mention the topic most, up to
  2,200 characters.
* **Relevance-gated:** the lead page's title must share a topic word, and any
  year in the topic must appear in the page. An invented premise therefore
  gets *no* notes, rather than an unrelated real lighthouse. Pages about a
  creative work (a song, album, film, novel…) are skipped unless the topic
  is about one: "Why the ocean is salty" otherwise matched the song "Ocean
  Breathes Salty".
* Never raises. One retry on HTTP 429.
* A long topic (an ingested source brief) is treated as its own source.
* Configure with `config.yaml` `research: {enabled, max_chars, timeout_s}`.
  An absent block means enabled.

### Narration lint (`storycraft.lint_narration`)

* Deterministic checks:
  * banned phrases;
  * rhetorical-question count;
  * repeated sentence openings;
  * "you" density;
  * more than one emphasis word per beat;
  * the ending echoing the opening (content-word overlap);
  * duplicate sentences;
  * no short sentences.
* Severe results (banned phrases, more than two questions, a heavy echo, or
  duplicates) trigger **one** regeneration inside the existing retry loop.
* The result is stored as `script.narrative_lint` (and in `script.json`) for
  inspection.

### Visual direction → composition (`llm.direct_visuals`)

Runs before the budget-based diversifier, and only on beats still on the
default composition.

| shot | result |
|---|---|
| contrast + `visual_query_b` | `comparison` with two different queries |
| then_now + `visual_query_b` | `split_screen` (past / present) |
| data with a figure | `stat_callout` |
| evidence with a quote | `quote_card` |
| archival / evidence | `lower_third` (caption on the image) |
| text | `kinetic_type`, at most once |
| wide / detail / people, non-content beat | `bare_visual` (the image breathes) |
| detail / wide with a static camera | camera `push_in` / `pull_out` |

Also:
* Past-era queries (and the second subject of a past contrast) get a
  "vintage" prefix when they have no period cue and are 4 words or fewer.
* Never the same directed composition twice in a row.
* The first beat's composition is left to the format (its camera is still
  directed).

**Directed-beat gates** (`_content_gate`, only when a beat has a `shot`), so
the type-affinity budget in `assign_composition` cannot undo the direction:
* image-purpose beats never become an imageless card (definition, list,
  quote, stat, kinetic type…): those synthesizers have no image layer and
  rendered as small text on black. Only `text`/`data` shots (and `evidence`
  for a quote card) may use them;
* a `presenter` beat keeps a composition the presenter can be staged into;
* past-era beats never get stock *video*: there is no period footage, and a
  "vintage rivets" clip search returned raw bacon.

**Stock fallback** (`media_resolve.resolve_visual`): when a query finds
nothing, it retries with modifier words dropped, then with the first 3 and
2 core words, instead of leaving the beat empty.

**Two-panel gate:** in directed scripts, split, comparison and
picture-in-picture layouts are only assigned when the beat names a second
subject, and `scene_export` uses `visual_query_b` for the second panel.
Undirected scripts (older runs, re-plans) behave exactly as before.

### Presenter

* Beats the script directs as `presenter` are honoured, never making three in
  a row.
* Beats whose image *is* the point (archival, evidence, contrast, then_now,
  data, detail) are never restaged or covered by an inset.
* If the script asks for a presenter but every beat is image-first, the
  last presenter-capable beat still gets one, so the host never vanishes.

### Fixes found during evaluation

* **Duplicate headline** (pre-existing, editor): a `text_over_dimmed` beat
  whose text intent picks a representation that typesets the keyword itself
  (`title` → hero title) drew the keyword twice. `scene-import.ts` now emits
  the chrome headline only when the representation does not draw the
  keyword (`scene-import-keyword.test.ts`).
* **Silent stock misses** (environmental): Pexels now answers 403 to
  urllib's default `Python-urllib` User-Agent, so every Pexels search failed
  quietly and beats fell back to the other providers or to nothing.
  `_get_json` now sends a User-Agent.

## 3. Evaluation method

1. Generate the same seven topics with the old and new pipelines, using real
   Gemini output (`script_bench`).
2. Read every script against the narration questions:
   * Is the opening interesting?
   * Is the direction clear?
   * Does it create curiosity?
   * Is the information in a good order?
   * Is it natural when spoken?
   * Is there repetition?
   * Is the ending earned?
3. Count the lint findings for both sets.
4. Take the strongest examples through the full pipeline: TTS, visuals,
   presenter, editor compile, and MP4 export at 720×1280 or 1280×720.
5. Judge the exported frames against the video questions:
   * Does the opening grab attention?
   * Is there variety, and is it predictable?
   * Are the visuals relevant?
   * Are there dead stretches?
   * Does the presenter add anything?
   * Is the pace right, and are transitions natural?

Results are in §4.

## 4. Results

### Scripts (narration)

Same seven topics, before and after, on the same model (Gemini Flash-Lite;
the Flash daily quota was used up by the baseline). Lint findings fell from
6 to 1–2 per set; every "after" script declares and follows a structure;
rhetorical questions went from one per short-form to none (the listicle's
format-mandated closing question remains).

**Molasses Flood (explainer, present_to_past, grounded).** Before (Flash), a
solid but linear account opening with the summary: "In January 1919, a
two-million-gallon steel tank collapsed in Boston, releasing a deadly wave
of industrial molasses." After:

> On hot summer days in Boston, older residents swore they could still smell
> molasses rising from the pavement. / It sounds like folklore, but it traces
> back to January 15, 1919, in the city's North End. / … / Then the rivets
> failed. … / A two-week cleanup used salt water to wash the sticky residue
> from every road and sidewalk. / Which explains why the unusual scent
> lingered over Boston long after the streets were cleared.

The opening is a puzzle, the turn is a short sentence ("Then the rivets
failed."), the ending closes the circle, and every figure (2.3 M gallons,
15-foot wave, 35 mph, 21 dead, 150 injured, two-week cleanup) comes from the
source notes.

**Lighthouse story (calm narrative, present_to_past, no source).** Before:
five beats of mood, ending on a moral ("I often think about how much quiet
faithfulness holds the world together"), with invented specifics stated as
record ("cleared the outer reef by less than a hundred yards"). After: it
opens on today's headland ("Few visitors pausing by the fence realize what
happened here during the fierce December storm of 1911"), turns on "Then
came the sound of iron scraping against the outer reef", and returns to the
present. The research gate correctly found no source, so it stays a story
without exact figures.

**Why the ocean is salty (short-form, mystery).** It opens on the paradox
(70% of the planet covered in water that burns the throat), rules out the
sky ("Rainwater … seems pure"), then gives the mechanism (acidic rain →
rivers → evaporation leaves salt). There are no "Did you know" or "Let's
dive in" openers and no closing question.

### Videos

All exported through the real pipeline (TTS → visuals → presenter → editor
compile → MP4), portrait 720×1280 or landscape 1280×720, and checked frame by
frame at each beat's midpoint.

| Video | Before | After |
|---|---|---|
| Lighthouse story (portrait) | the same `text_over_dimmed` look on 5/5 beats | wide tower → storm (lower third) → lantern detail → ship at sea → presenter → tower at the end: a visual arc that follows the story |
| Molasses (landscape) | first after-pass: drum kit for "factory drums", a definition and a list card as small text on black, the directed presenter beat turned into a list card | street + presenter → black-and-white harbour "JANUARY 1919" → riveted tank → presenter at the rupture → surge → rescue workers + presenter → fire hose cleanup. No text-on-black beats |
| Ocean salty (portrait, no presenter) | kinetic type and a one-item list card on black for the last two beats | sea → mountain stream → rain → river delta → sunset sea: an image on every beat, following the explanation |
| Brain listicle (host) | a definition card on black for #5 | scalpel (#5) → stat callout (the one directed data beat) → brain scans → micrograph → presenter (#1); text-only only where intended |
| Habits short-form (presenter) | ended on a one-item list card on black | rain/presenter → empty couch → weights → desk + presenter |

### Remaining issues

* **Stock literalness.** Search is keyword-based, so some frames are
  related but wrong: a lampshade for "oil lamp", a dandelion for
  "neocortex layers", a modern city for "1919 ruined city block" (a year in
  a query does not constrain stock). This is the largest remaining visual
  weakness; fixing it needs image–text scoring, not more prompt rules.
* **Flash-Lite quality.** On the cheaper model the listicle still makes
  incoherent or wrong lines ("Impulses cross the synapse instantly", "Physical
  size determines asymmetry") despite source notes, and documentary scripts
  sometimes fail JSON or beat-count validation in both versions. Flash
  (the configured default) did not show these.
* **"You" in short-form and listicle scripts** is still flagged (5/5 beats in
  habits): the format prompts ask for direct address, and the lint reports
  it without forcing a retry.
* **Lint is advisory except for severe findings.** "Flat rhythm" and
  "second person" only show up in `narrative_lint`.
* **Research is Wikipedia only**, the first two search hits, about 2,200
  characters. Niche topics get nothing and fall back to "do not invent
  precise specifics".
* **Free-tier quotas** (Gemini 20 requests per day, Unsplash 50 per hour)
  limited how many regenerations could be compared.
