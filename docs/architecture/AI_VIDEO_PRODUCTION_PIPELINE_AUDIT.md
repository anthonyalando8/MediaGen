# AI Video Production Pipeline — Technical Audit

**Date:** 2026-10-30
**Branch / tree:** `feature/captions`, uncommitted working tree evaluated as found
**Scope:** investigation and documentation only. No application code, configuration, schema, dependency or environment was changed. No paid or production API calls were made.
**Goal of this audit:** establish exactly how SeaBytes produces video today, as the baseline for upgrading to AI-generated 2D animated storytelling (consistent characters, dialogue, expressions, motion, lip-sync, environments, synchronized audio).

> **Evidence key**
> - **Verified**: read in source, and where possible confirmed by artifacts (`apps/python/workspace/runs/*`) or tests.
> - **Inferred**: strongly implied by code but not exercised end to end in this audit.
> - **Open question**: could not be settled from the repository alone.

---

## 1. Executive Summary

SeaBytes is two systems joined by a JSON document:

1. **A Python generation service** (`apps/python`, FastAPI) that turns a topic or source text into a narrated `scene.json`. It uses an LLM for the script, Kokoro (local) or ElevenLabs (cloud) for narration, Whisper for word timing, and **stock photo/video search** (Pexels, Unsplash, Pixabay) for visuals.
2. **A browser-based motion-graphics editor** (`apps/editor` plus `packages/*`, React + Pixi.js v8 WebGL) that compiles `scene.json` into an editable project, previews it, and **exports MP4 entirely in the browser** (WebCodecs via Mediabunny).

**What the platform produces today:** narrated "faceless" explainer, listicle and short-form videos. Each one is a sequence of beats; a beat is one narrated sentence or two over a stock photo or clip, with templated text layouts, word-synced captions, procedural camera moves, transitions, colour grades and optional background music with ducking.

**What it does not do (verified absent):** any generative image, illustration, video, animation, character, lip-sync or sound-effect generation. There are no character definitions, no reference images, no per-character voices, and no dialogue model. `packages/characters` and `packages/renderer-three` are empty stubs, and a former Python `character` module survives only as an orphaned `.pyc` in `__pycache__`.

**Technical maturity:**
- *Editor/renderer core:* mature and well tested (29/29 turbo test tasks green), with a clean layered architecture, a rich effects library, keyframe channels, masks, precomps, transitions and a working client-side export.
- *Generation service:* a capable single-user prototype with good prompt and format engineering, but no persistence, auth, durable queue or cost tracking.
- *Infrastructure:* local or dev only. There is no database (in-memory maps), no object storage beyond a local disk CAS, no server-side render (`apps/renderworker` is a stub), and CORS is `*`.

**Bottom line for the animated storytelling goal:** the *orchestration skeleton* (job API, progress reporting, format recipes, LLM provider abstraction, TTS, word timing, caption and audio compositing, the editor as an assembly and finishing stage) is reusable. The *visual generation half* of the target, meaning characters, consistent keyframes, image-to-video, lip-sync and multi-speaker dialogue, does not exist yet. It needs new integrations, a new story/shot data model above today's beat model, and real asset storage instead of base64-embedded media.

---

## 2. Existing Architecture

### 2.1 Runtime components

| Component | Tech | Port | Role | Source |
|---|---|---|---|---|
| **editor** | React 18, Zustand, Vite, Pixi.js v8 | 5173 | UI, scene compile, live preview, client-side MP4 export, project persistence | `apps/editor` |
| **python** (scene API) | FastAPI, uvicorn, ThreadPoolExecutor(1) | 8000 | AI generation pipeline (script → voice → transcript → timeline → scene.json) | `apps/python/src/server.py` |
| **api** | Fastify 4 | 3001 | Project CRUD and asset upload/transcode (in-memory stores, disk CAS, ffmpeg) | `apps/api/src` |
| renderworker | — | — | **Stub.** Intended headless GPU export farm (`export {}`) | `apps/renderworker/src/index.ts` |
| Ollama | external CLI/daemon on host | 11434 | Local or cloud-proxied LLM, called via `subprocess` | `providers/ollama.py` |

Orchestration is `docker-compose.yml` (prod targets) plus `docker-compose.override.yml` (dev: hot reload, bind mounts), started by `start.sh` / `start.ps1`. `infra/docker-compose.yml` (Postgres/MinIO) is described in comments as "for a later phase" and is not used.

### 2.2 Monorepo packages (pnpm + Turborepo)

| Package | Status | Purpose |
|---|---|---|
| `contract` | Implemented | Shared render types (`RenderNode`, `GlyphRun`, `ShapeGeom`, OKLCH colour) |
| `core` | Implemented | Domain types (`Project`, `Composition`, `Node`, `AssetRef`, `AudioTrack`), evaluator, op-log/undo |
| `schema` | Implemented | Zod `ProjectSchema`, migrations |
| `nodekinds` | Implemented | Node kinds: `group`, `image`, `video`, `text`, `shape`, `null`, `comp` |
| `renderer-webgl` | Implemented | Pixi v8 renderer, passes (matte, transitions) |
| `effects` | Implemented | About 40 shader effects (grade, film grain, bloom, halation, letterbox, light leaks, camera shake, glitch…) |
| `motion` | Implemented | Presets (Ken Burns, parallax, pop, slam-punch), spring/noise generators |
| `media` | Implemented | MP4 demux, WebCodecs decode, textures |
| `export` | Implemented | Virtual clock → frame pump → WebGL → Mediabunny MP4; OfflineAudioContext audio mix |
| `ui` | Implemented | Canvas host |
| `characters` | **Stub** | "Rive/Spine/puppet + Mixamo NodeKinds; rig param channels" (Phase 4) |
| `renderer-three` | **Stub** | "3D sublayer → texture node for char3d" (Phase 4) |
| `sources`, `collab`, `plugin-sdk` | **Stub** | Future phases |

`AssetRef.kind` already reserves `"lottie" | "rig" | "glb" | "svg"` (`packages/core/src/types/project.ts:11`), but **no node kind renders them**.

### 2.3 Communication patterns

- **Editor → Python:** REST over HTTP with a **submit, then poll** job pattern (`POST /api/scene/generate` → poll `GET /api/scene/status/{id}` every 1.2 s → `GET /api/scene/result/{id}`). There are no websockets, SSE or webhooks.
- **Python → external providers:** synchronous `urllib` HTTP calls (no SDKs), plus `subprocess` for the Ollama CLI.
- **Editor → API:** only for manual asset upload (`apps/editor/src/persistence/asset-upload.ts` → `POST /assets/upload`). **AI-generated scenes never touch apps/api.**
- **Data hand-off:** a single self-contained `scene.json` with all media embedded as base64 `data:` URLs.

---

## 3. Complete Production Pipeline (as executed)

Entry point: **File ▸ Generate AI Scene…** (`apps/editor/src/components/Menubar.tsx:223`) opens `AISceneModal.tsx`.

### Stage 0 — User request (editor)
| | |
|---|---|
| Module | `AISceneModal.tsx` (phase `input`) → `generateScene()` in `apps/editor/src/persistence/scene-generate.ts` |
| Input | Topic **or** pasted text (`plain_text`/`markdown`/`script`) **or** PDF (base64); format id; media mode (auto/image/video/hybrid); orientation; voice id; optional product photo (data URL) |
| Output | `POST /api/scene/generate` → `{job_id}` |
| Sync/async | Async (submit then poll) |
| Errors | `SceneGenerateError` from HTTP detail; validation 400s are surfaced in the modal |

### Stage 1 — Request validation and source ingest (Python, synchronous in the request)
| | |
|---|---|
| Module | `server.py:generate()` and `_ingest_source()`; `ingest.py:normalize_source()`, `extract_pdf_text()` (pypdf) |
| Logic | Source (if any) becomes a rule-based **brief** (title, key points, quotes, stats — no LLM) that replaces the topic. Format is validated by loading it. Voice id is checked against `ENGLISH_VOICES`. |
| Output | Job record in in-memory `_JOBS`; `_run_pipeline` submitted to a `ThreadPoolExecutor(max_workers=1)` |
| Errors | HTTP 400 for bad source/format/voice; 500 if pypdf is missing |

### Stage 2 — Script generation (LLM)
| | |
|---|---|
| Module | `llm.py:generate_script()` → `generation.py:generate()` → `providers/*` |
| Input | `fmt.prompt.format(topic=…)` from `prompts/formats/<id>/prompt.txt` |
| Provider order (current `config.yaml`) | **Gemini `gemini-flash-latest` (priority 100) → Ollama `gemma4:31b-cloud` (80) → OpenRouter `openai/gpt-oss-20b:free` (70)**. Groq is disabled. |
| Output | Script JSON: `title`, `style`, `global{theme, music_mood, voice_style, camera_style, subject}`, `beats[]{id, type, keyword, text, energy, emotion, pace, visual_intent, camera, transition, background, layout, visual_query, intensity, pattern_interrupt, composition}` |
| Post-processing (deterministic) | `_parse_json` (strip ANSI/fences, sanitise) → `enforce_type_variety` → `assign_composition` (archetype "cut-list" from an affinity table; no extra LLM call) → `assign_text_intent` → `_validate` (beat count, words/beat, total words, cinematic variety gates from `format.yaml`) |
| Sync/async | Blocking inside the worker thread |
| Retries | **3 attempts** (`_SCRIPT_GEN_MAX_ATTEMPTS`). Each attempt walks the **whole provider fallback chain**. Failure raises `RuntimeError`, and the job moves to `error`. |
| Timeouts | Per-provider `timeout_s` (default 180 s) |
| Artifact | `workspace/runs/<NNN>_<hash>/script.json` |

**How scene count and duration are decided:** the LLM picks the beat count within the format's `beats: {min,max}` and word budgets. The validator rejects scripts outside those limits, which triggers a retry. **Beat duration is not planned.** It is whatever the TTS audio for that beat's sentence measures (Stage 3). One beat equals one narrated sentence equals one visual "scene".

### Stage 3 — Voice synthesis
| | |
|---|---|
| Module | `tts.py:synthesize()`; `providers/elevenlabs_tts.py` |
| Provider | `config.yaml tts.provider`: **Kokoro-ONNX local (default, `kokoro-v1.0.onnx` + `voices-v1.0.bin`)** or **ElevenLabs** (`eleven_multilingual_v2`, one fixed `voice_id`) |
| Voice choice | Editor pick → `tts.voice` override → format `voice.style` → LLM `global.voice_style` → default `af_heart`. Per-beat speed = base × pace multiplier. **One narrator for the whole video.** |
| Output | `beat_<i>.wav` per beat plus `voice.wav` (beats joined with a 0.40 s silence gap); `beat_durations()` returns seconds per beat |
| Retries | None. ElevenLabs uses a 60 s timeout and raises on HTTP error, failing the job. |
| Progress | `voice i/n` sub-progress |

### Stage 4 — Transcription (word timing)
| | |
|---|---|
| Module | `captions/captions.py:generate_captions()` |
| Provider | **whisper-timestamped (local, CPU, model `base`)**, warmed at server startup |
| Output | `transcript.json` (segments with word timestamps) |
| Note | Re-transcribes TTS audio whose text is already known (forced alignment would be cheaper and exact) |

### Stage 5 — Timeline
| | |
|---|---|
| Module | `captions/timeline.py:build_timeline()`, `captions/caption_director.py:direct_transcript()` |
| Output | `timeline.json`: per-beat **beat-relative** `word_times`, emphasis, caption units (chunking, hero words, modes) |
| Clock | Beat starts are cumulative durations plus `gap_s` (0.40) |

### Stage 6 — Scene assembly and visual resolution
| | |
|---|---|
| Module | `scene_export.py:build_scene()`; `visuals.py:_build_beat_contracts()`; `media_resolve.py:resolve_visual()` |
| Steps | (a) Build per-beat cinematic contracts (camera, layout, HUD, interrupts, peak budget). (b) Attach word times. (c) Synthesise `layers[]` per archetype (20 synthesisers: `text_over_dimmed`, `split_screen`, `pip`, `quote_card`, `stat_band`, `dialogue_card`…). (d) Embed each `beat_i.wav` as a data URL. (e) **For every background/foreground layer, run a stock search.** (f) Select BGM from `assets/bgm/` by mood filename. (g) Compute the music-ducking envelope. (h) Write `scene.json` (schema `scene/2.0` with 3.0 additions) and `generation_manifest.json`. |
| Visual providers | **Pexels (images + videos), Unsplash (images), Pixabay (images + videos)**. Up to 8 candidates per provider are scored by token overlap with `visual_query` and mood, aspect match, video duration fit, illustration exclusion and near-duplicate penalty. No generation. |
| Download | `download_as_data_url` / `download_video_as_data_url`. **Video capped at 6 MB per clip**; oversized clips fall back to images. |
| Product photo | If supplied, used for `poster_card` backgrounds only |
| Errors | `_get_json` swallows all exceptions and returns `None`, with a 6 s timeout. A failed beat simply has **no visual** (silent degradation). |
| Progress | `visuals i/n` |

### Stage 7 — QC (observability only)
`server.py:_run_qc()` → `verify_watchability.run_checks()` (HUD, pattern-interrupt budget, peak stacking, duration variance, caption alignment, ducking clock). It never blocks or fails a job. The result is attached as `qc` on the job status.

### Stage 8 — Result delivery and storyboard review (editor)
| | |
|---|---|
| Module | `AISceneModal.tsx` (phase `preview`) |
| Function | Storyboard grid: per-beat thumbnail, relevance, keyword, duration, sequential VO playback. **↺ Reroll / → Video / → Image** per beat via `POST /api/scene/reroll` (re-runs a stock search excluding already-seen URLs; mutates the in-memory job's scene). ✕ Reject. |
| Commit | **Import** → `compileGeneratedSceneWithManifest()` → `compileSceneToProject()` → `loadProjectDocument` |

### Stage 9 — Compilation to an editable project
| | |
|---|---|
| Module | `apps/editor/src/persistence/scene-import.ts:compileSceneToProject()` (about 1,700 lines) |
| Logic | Beats are laid end to end by `duration_ms` (frames). Each beat becomes a group node with media nodes (image/video, Ken Burns or camera channels), scrims, text nodes (per-word fill channels for karaoke highlight, or representation-library layouts under `persistence/text/representations`), theme grade node, pattern-interrupt curves, transitions (`mapTransition`). Per-beat VO goes on an `AudioTrack` at the beat start. BGM goes on a looped track with `gainAutomation` from `music_automation`. |
| Output | A normal `Project` (comps, nodes, assets, audioTracks) that is fully editable |

### Stage 10 — Preview and editing
Live WebGL preview (`renderer-webgl`) and Web Audio playback (`apps/editor/src/audio/audio-engine.ts`, `hooks/useAudioSync.ts`). Full manual editing: layers, keyframes, effects, transitions, masks, text, audio tracks.

### Stage 11 — Final render
| | |
|---|---|
| Module | `ExportWindow.tsx` → `packages/export/src/index.ts:exportToMp4()` |
| Process | **In the user's browser, on the main thread.** Virtual clock → `evaluateComposition` → WebGL render → Mediabunny `CanvasSource` (H.264) + `AudioBufferSource` (OfflineAudioContext mix) → MP4 `Blob` → download |
| Options | Source/1080p/720p/480p, MP4 only (WebM/GIF "Soon"), cancel via AbortSignal |
| Server render | **None** (`renderworker` is a stub) |

### Stage 12 — Storage
- Python run artifacts: `apps/python/workspace/runs/<run>/` (script, wavs, transcript, timeline, scene, manifest). Never cleaned up automatically.
- Job results: in-memory only, capped at 40 jobs, and **lost on restart**.
- Project: browser `localStorage` (auto-save; **quota failures are swallowed**, and AI projects with embedded media usually exceed about 5 MB) or a manual `.seabytes` file download.
- Final MP4: browser download only.

---

## 4. Pipeline Architecture Diagram

```mermaid
flowchart TD
    U[User · AISceneModal<br/>topic / text / PDF · format · voice · media mode · orientation] -->|POST /api/scene/generate| S[server.py generate<br/>ingest.normalize_source · validate format/voice]
    S -->|ThreadPoolExecutor max_workers=1| J[(_JOBS in-memory<br/>state/step/pct/detail)]
    U -.->|poll GET /status every 1.2s| J

    S --> L[1 · llm.generate_script<br/>prompts/formats/&lt;id&gt;/prompt.txt]
    L --> G{generation.generate<br/>priority fallback}
    G -->|100| GEM[Gemini gemini-flash-latest]
    G -->|80| OLL[Ollama CLI gemma4:31b-cloud]
    G -->|70| OR[OpenRouter gpt-oss-20b:free]
    L --> P[parse JSON → type variety → assign_composition<br/>→ text_intent → validate profile · 3 attempts]
    P --> SC[(script.json)]

    SC --> T[2 · tts.synthesize<br/>one narrator · per-beat pace]
    T -->|default| K[Kokoro-ONNX local]
    T -->|opt-in| EL[ElevenLabs TTS API]
    T --> W[(beat_i.wav · voice.wav<br/>beat durations = scene durations)]

    W --> WH[3 · whisper-timestamped base, CPU] --> TR[(transcript.json)]
    TR --> TL[4 · timeline.build_timeline<br/>caption_director] --> TLJ[(timeline.json)]

    TLJ --> BS[5 · scene_export.build_scene<br/>contracts → layers per archetype]
    BS --> MR[media_resolve.resolve_visual<br/>score candidates]
    MR --> PX[Pexels img+video]
    MR --> UN[Unsplash img]
    MR --> PB[Pixabay img+video]
    BS --> BGM[assets/bgm by mood filename<br/>+ ducking envelope]
    BS --> SJ[(scene.json · all media base64 data: URLs<br/>+ generation_manifest.json)]
    SJ --> QC[verify_watchability QC · non-blocking]
    QC --> J

    J -->|GET /result| PV[Storyboard preview<br/>reroll / → video / → image / reject]
    PV -->|POST /api/scene/reroll| MR
    PV -->|Import| CMP[scene-import.compileSceneToProject<br/>nodes · channels · transitions · audio tracks]
    CMP --> ED[Editor · WebGL preview · manual editing]
    ED --> LS[(localStorage / .seabytes file)]
    ED --> EX[ExportWindow → exportToMp4<br/>browser WebGL + WebCodecs/Mediabunny]
    EX --> MP4[(MP4 download)]
```

---

## 5. AI Provider and API Inventory

| # | Provider | Capability | Endpoint / SDK | Model(s) | Config & keys | Abstraction | Async/polling | Usage/cost tracking | Status |
|---|---|---|---|---|---|---|---|---|---|
| 1 | **Google Gemini** | Script text | `POST generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key=…` (urllib) | `gemini-flash-latest` | `config.yaml llm.providers.gemini`, `GEMINI_API_KEY` | `providers.base.Provider` | Sync | **None** (usage metadata ignored) | Enabled, priority 100 |
| 2 | **Ollama** | Script text | `subprocess: ollama run <model> <prompt>` | `gemma4:31b-cloud` (cloud-proxied via Ollama) | `llm.model`, `OLLAMA_HOST` | `Provider` | Sync, 180 s | None | Enabled, priority 80 |
| 3 | **OpenRouter** | Script text | `POST openrouter.ai/api/v1/chat/completions` | `openai/gpt-oss-20b:free` | `OPENROUTER_API_KEY` | `OpenAICompatibleProvider` | Sync | None | Enabled, priority 70 |
| 4 | Groq | Script text | `api.groq.com/openai/v1/chat/completions` | `llama-3.1-8b-instant` | `GROQ_API_KEY` | `OpenAICompatibleProvider` | Sync | None | Disabled |
| 5 | **Kokoro-ONNX** | Narration TTS | local `kokoro_onnx.Kokoro.create()` | v1.0, 28 English voices exposed | model files in `apps/python/` | Hard-wired in `tts.py` | Sync, in-process | n/a (free) | **Default** |
| 6 | **ElevenLabs** | Narration TTS | `POST api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=pcm_…` | `eleven_multilingual_v2` | `tts.elevenlabs`, `ELEVENLABS_API_KEY`, fixed `voice_id` | Ad-hoc class with `if/else` in `tts.py` | Sync, 60 s | None | Opt-in |
| 7 | **whisper-timestamped** | Word timestamps | local library | `base` | `subs.whisper_model` | Hard-wired | Sync | n/a | Always on |
| 8 | **Pexels** | Stock images + videos | `api.pexels.com/v1/search`, `/videos/search` | — | `PEXELS_API_KEY` | Functions in `media_resolve.py` | Sync, 6 s | None | Active if key present |
| 9 | **Unsplash** | Stock images | `api.unsplash.com/search/photos` | — | `UNSPLASH_API_KEY` | same | Sync | None | Active if key present |
| 10 | **Pixabay** | Stock images + videos | `pixabay.com/api/`, `/api/videos/` | — | `PIXABAY_API_KEY` | same | Sync | None | Active if key present |

Keys are loaded by `media_resolve._load_env()` (shell env first, then `apps/python/.env`). `config.yaml` uses `${VAR}` indirection. The `.env` defines `UNSPLASH_API_KEY`, `UNSPLASH_SCREET_KEY` (sic, unused), `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `ELEVENLABS_API_KEY`. Values were **not** read or exposed.

**Verified absent:** any text-to-image, image editing, reference-conditioned image, text-to-video, image-to-video, lip-sync / talking-head, music generation, SFX generation, or multimodal (vision) call. `openai` is in `requirements.txt` but never imported in `src/`.

### 5.1 Coupling assessment
- **LLM: properly abstracted.** `Provider.generate(prompt) -> str`, a registry and priority fallback. Adding an OpenAI-compatible backend takes a few lines. Limits: text-in/text-out only (no system prompt, no JSON mode / structured output, no images, no streaming, no token usage returned), and every caller shares one global fallback chain (no per-task model routing).
- **TTS: partially abstracted.** A provider switch exists, but there is no common interface. `ENGLISH_VOICES`, preview and model warm-up are Kokoro-specific, and ElevenLabs has a single fixed voice.
- **Visuals: tightly coupled to stock search.** `resolve_visual()` is query-to-URL, with scoring logic interleaved per provider. There is no "visual provider" interface. The output contract (`asset_id` + data URL on a layer) is generic, though, so a generator could feed the same slot.
- **Implication:** the `providers/` pattern is the right template to extend into `ImageProvider`, `VideoProvider`, `LipSyncProvider` and `TTSProvider`. But video and lip-sync APIs are **long-running async jobs** (submit, poll or webhook, then download), and the current `Provider` contract is synchronous.

### 5.2 Configuration observations
- `docs/architecture/llm-provider-fallback.md` and the code comments describe Ollama as the baseline with the highest priority. The current `config.yaml` actually puts **Gemini first** (100 > 80). The behaviour is config-driven and correct, but the docs are stale.
- The Gemini key is sent as a URL query parameter (`?key=`), so it can appear in proxy or exception logs. A header (`x-goog-api-key`) would avoid that.

---

## 6. Database and Asset Lifecycle

### 6.1 Persistence (verified)
| Store | Implementation | Durability |
|---|---|---|
| Python jobs | `server.py _JOBS: dict` + lock; max 40, evicts oldest finished | **Lost on restart** |
| Python run artifacts | Files under `apps/python/workspace/runs/<NNN_hash>/` | Durable on disk, no index, no cleanup |
| API projects/assets | `createInMemoryProjectStore` / `createInMemoryAssetStore` (`apps/api/src/db/schema.ts`) | **Lost on restart** |
| API object bytes | Disk content-addressed store, SHA-256, sharded (`apps/api/src/storage/object-store.ts`) → `apps/api/data/objects` | Durable on disk |
| Editor project | `localStorage["seabytes:project"]` (quota errors swallowed) or `.seabytes` download | Browser-local |

There is **no database**, no migrations (other than the editor `ProjectSchema` semver migrator) and no relational model.

### 6.2 Entities (logical)
```
Project ─┬─ comps{ id → Composition ─ root: Node[] (group/image/video/text/shape/null/comp) }
         ├─ assets: AssetRef[] { id, hash, kind, master, proxy?, poster?, waveform?, provenance?: upload|stock|generated, meta }
         ├─ audioTracks (per Composition): AudioTrack { assetId, startFrame, volume, fades, gainAutomation? }
         └─ opLog: Op[]
scene.json ─ assets[] {id, kind, url(data:)} · beats[] {…contract, layers[], audio, visual, word_times} · bgm · music_automation
```
`AssetRef.provenance: "generated"` already exists as a value but is never set by the pipeline.

### 6.3 Generated-asset lifecycle
1. Stock URL → downloaded in Python → base64 → embedded in `scene.json` (also written to disk in the run folder).
2. `scene.json` (often several to tens of MB) is held in Python memory and served whole to the browser.
3. Compiled into the `Project` with the data URLs inline as `AssetRef.master`.
4. Saved to `localStorage` (usually fails on quota, silently) or a `.seabytes` file.
5. There is no deduplication across videos, no reuse library, no CDN and no signed URLs.

This embed-everything design was chosen deliberately to avoid CORS/WebGL tainting. It **does not scale** to AI-generated video, where one 5 s 720p clip can be 3–10 MB and an animated story might need 40–60 of them.

---

## 7. Character and Scene Management

| Capability | Status | Evidence |
|---|---|---|
| Reusable character definitions | **Not implemented** | No schema, no model, no prompt fields. `packages/characters` is a stub. `config.yaml character.enabled: false` has no reader in `src/`. |
| Consistent appearance across scenes | **Not implemented** | Visuals are independent stock searches per layer |
| Stored character reference images | **Not implemented** | — |
| Persistent personalities / voices | **Not implemented** | One narrator voice per video; no speaker attribution |
| Dialogue / multiple speakers | **Not implemented** (text-only placeholder) | `dialogue_card` archetype renders chat-bubble *text* from `_derive_dialogue(body)`; it is not spoken by distinct voices |
| Shared context across scenes | **Partial** | `global.subject` anchors every `visual_query`; `used_visuals`/`used_tokens` prevent repeats. This is anti-repetition, not continuity. |
| Image references passed to later requests | **Not implemented** | No image-conditioned calls exist |
| Camera angle control | **Partial** (procedural only) | `camera` enum (`push_in`, `snap_zoom`, `tilt_up`…) compiled to transform channels; `_framing_hint` biases queries to "close-up"/"wide" |
| Character position / blocking | **Not implemented** | Layouts position *text*, not subjects |
| Environment / location continuity | **Not implemented** | — |
| Visual style control | **Partial** | Themes, palettes, grades, effects (film grain, halation, etc.); `allow_illustration` filter. The style of source imagery cannot be controlled. |
| Asset reuse across scenes/videos | **Partial** | Product photo reused across `poster_card` beats; manual upload library via apps/api; no generated-asset library |
| Rigs / Lottie / 3D characters | **Reserved, not implemented** | `AssetRef.kind` includes `lottie`, `rig`, `glb`; no node kind or renderer |

A legacy Python `character` and `assemble` stage once existed (`apps/python/src/__pycache__/character.cpython-313.pyc`, `assemble.cpython-313.pyc`). `main.py`'s docstring says that render tail ("Playwright slides → character → FFmpeg assembly") was removed. Its source is not in the tree. **Open question:** whether git history holds anything worth recovering (`git log --all -- '*character*'`).

---

## 8. Frontend Production Workflow

| Area | What exists | User control |
|---|---|---|
| Project creation | File ▸ New / Open / Save (`.seabytes`), auto-save to localStorage | Full |
| Prompt submission | `AISceneModal` input phase: topic, content paste or PDF, format chip (from `/api/scene/formats` with profile summary), media mode, orientation, voice picker with preview, product photo | Format, voice, media mode, orientation, source |
| Production configuration | Format recipes on the server (`prompts/formats/*`); `config.yaml` (providers, TTS, captions, video size) | Recipes and config need file edits; not exposed in the UI |
| Generation progress | Polled step label, sub-detail ("voice 3/6", "trying gemini"), percentage bar, Cancel (client abort only; **the server job keeps running**) | Cancel |
| Scene previews | Storyboard grid with thumbnails, relevance score, keyword, duration, sequential VO playback | View |
| Asset previews / regeneration | Per-beat reroll, convert to video/image, reject | **Visuals only.** No script edit, no per-beat voice regeneration, no regenerate-with-new-prompt |
| Editing | Full editor after import: timeline, layers, keyframes, curve editor, effects, transitions, masks, rich text, audio tracks | Full manual |
| Final preview & download | ExportWindow: resolution, live render canvas, progress, playable result, download | Resolution, cancel |
| Error feedback | Modal shows job `error` string (`ExceptionType: message`); export window has an error state with Retry | Retry manually |

**Automated with no user control:** script writing, beat segmentation, beat durations, archetype/layout choice, camera and transition choice, caption choreography, BGM choice, ducking.

**Missing from the UX:** an editable script or storyboard *before* voice and visuals (the pipeline is one-shot), a character/style setup step, and saved generation history (jobs are in memory only).

---

## 9. Error Handling and Reliability

| Area | Behaviour | Risk |
|---|---|---|
| LLM | 3 attempts × full provider fallback chain; JSON cleanup; schema gates trigger retries | Good. Prompt-only JSON (no structured-output mode) means some wasted attempts. |
| TTS | No retry; ElevenLabs HTTP errors fail the whole job | One transient 5xx kills a run |
| Whisper | No retry; local | CPU-bound; slow on long videos |
| Stock search | All exceptions swallowed → `None`; 6 s timeout; missing visual is silently skipped | Silent quality degradation |
| Job execution | Single worker thread; FIFO; in-memory state | No concurrency, no persistence, no resume. A restart loses all jobs. |
| Cancel | Client-side abort only | Server keeps spending (LLM or TTS credits) on cancelled jobs |
| Partial reuse | CLI supports `--rebuild NNN --from tts|captions|scene`; **the server API does not** | A failed late stage restarts from the script |
| QC | Non-blocking, logged and attached | Good observability |
| Export | Main-thread browser render; stall/timeout detection; retry button | Tab busy; long videos are memory-heavy; no server fallback |
| Persistence | localStorage quota failures are silent | Users can lose AI projects on reload without warning |

**Likely defect, high confidence (verify before relying on it):** the music-ducking envelope is computed on the `voice.wav` clock, which inserts **0.40 s gaps between beats** (`audio_mix.compute_ducking_envelope` defaults `gap_ms=400` and `scene_export.py` passes no override). But `compileSceneToProject` places each beat's VO track **end to end with no gap** (`cursor += durFrames`, `scene-import.ts` around line 1556). In the editor and in exports, ducking should therefore drift late by about 0.4 s × beat index, roughly 8 s by beat 20. Fix it by passing `gap_ms=0`, or by building the envelope from the editor's actual beat starts. This was not changed here.

---

## 10. Cost and Performance Considerations

**Current cost profile:** close to zero by design. The LLMs are free tiers, Kokoro and Whisper are local, the stock APIs are free, and ElevenLabs is opt-in on a free tier. **No usage, token, credit or cost tracking exists anywhere**: providers return only text or audio, and response metadata is discarded.

**Expensive or slow operations today:**
- Whisper on CPU (re-transcribing audio whose text is already known).
- Downloading and base64-encoding all media into one JSON (memory and transfer cost grow linearly with video length).
- Browser-side export on the main thread.

**What changes with animated generation (estimates for planning, not measured):** image-to-video and lip-sync calls are typically billed per second of output and take tens of seconds to minutes each. A 150 s video at about 3 s per shot needs about 50 clips. Cost and latency then become the dominant concern, so the system will need:
- a cost ledger per job, shot and provider, plus budget caps;
- caching and idempotency keys (never regenerate an approved shot);
- approval gates *before* expensive stages (script → storyboard keyframes → animate);
- per-shot regeneration instead of whole-video reruns;
- parallel, rate-limited provider calls (the current single worker thread would serialise 50 multi-minute jobs).

---

## 11. Technical Gaps

### Already implemented
- Topic, article and PDF ingest → LLM script with format recipes and validation gates
- Multi-provider LLM fallback with config-driven priorities
- Narration TTS (Kokoro local, ElevenLabs cloud) with per-beat pacing and a voice picker with preview
- Word-level timing (Whisper) → karaoke captions and caption choreography
- Stock image and video sourcing with relevance scoring, de-duplication and reroll
- 20 layer-synthesised layout archetypes and a text representation library
- Procedural camera moves, transitions, pattern interrupts, theme grades, about 40 shader effects
- BGM selection and ducking automation (data plus playback in preview and export)
- Full non-linear motion-graphics editor with undo/redo
- Client-side MP4 export with audio mix
- Async job API with granular progress
- Asset upload with ffmpeg transcode (proxy, poster, waveform) into a disk CAS

### Partially implemented
- **Provider abstraction:** LLM yes; TTS ad hoc; visuals no
- **Visual continuity:** anti-repetition only (`subject` anchor, de-dup), not identity continuity
- **Camera/framing:** procedural transforms over a flat image; no generated camera angles
- **Dialogue:** text-card representation only; no multi-voice audio
- **Regeneration:** per-beat visuals only; no script, voice or shot regeneration through the API
- **Asset storage:** disk CAS exists in apps/api, but the AI pipeline bypasses it
- **Reserved asset kinds** (`lottie`, `rig`, `glb`) with no renderer

### Not implemented
- Character definitions, reference sheets, persistent identities
- Text-to-image / reference-conditioned image generation (keyframes, backgrounds, props)
- Image-to-video / text-to-video generation
- Facial animation, expressions, body motion, lip-sync
- Multiple speakers, per-character voices, dialogue timing
- Shot-level planning (shot list, framing, blocking, continuity) separate from narration beats
- SFX and music generation
- Database, auth, users, project ownership, multi-tenancy
- Durable job queue, retries per stage, resumable jobs, webhooks
- Usage and cost tracking
- Server-side rendering (`renderworker` stub)
- Vision-model QC of generated frames

### Implemented but potentially inadequate
- **Base64 data-URL media in `scene.json`:** unworkable for dozens of generated clips (6 MB/clip cap, multi-MB JSON in memory, localStorage overflow)
- **Single-thread in-memory job executor:** cannot parallelise long provider jobs; restart loses work
- **Beat = narration sentence = one visual:** about 7–8 s average beats (per the prior motion audit) against about 2.9 s shots in the reference sample
- **Synchronous `Provider.generate()` contract:** no fit for submit-and-poll video APIs
- **Prompt-only JSON** without structured output; no system-prompt or image inputs
- **Browser main-thread export:** fine for short videos, fragile for 2–3 minute 1080p with many video layers
- **Whisper re-transcription of known text** instead of forced alignment
- **CORS `*`, no auth**: acceptable locally, not deployable

---

## 12. Recommended Upgrade Opportunities

These are directions to evaluate, not committed designs. They are ordered roughly by dependency.

1. **Introduce a story/shot layer above beats.** Add a new intermediate representation produced by the LLM: `characters[]` (id, visual description, wardrobe, voice, personality), `locations[]`, `style_bible` (art style, palette, era, line quality), and `shots[]` (speaker, line, characters present, location, framing such as CU/MS/WS, action, expression, duration target of about 2–4 s). Narration and dialogue lines map to shots many-to-one. The existing beat/scene compiler can stay as the finishing layer.
2. **Character and style bible stage.** Generate a reference sheet per character and location once, using a reference-conditioned image model. Store it as reusable assets, let the user approve it, and pass the references into every keyframe request. This is the main lever for consistency.
3. **Shot keyframe generation.** Generate one still per shot, conditioned on character, location and style references. Show them in the existing storyboard UI (`AISceneModal` preview already supports per-item reroll) before any expensive animation.
4. **Image-to-video per shot.** Animate approved keyframes into 3–6 s clips (expressions, gestures, subtle camera). Provider jobs are asynchronous, so add an async provider contract (`submit → poll/webhook → fetch`) alongside the current sync one.
5. **Dialogue audio and lip-sync.** Give each character a voice (ElevenLabs voice ids, or Kokoro voices as the free path). Synthesise per line with speaker attribution, then lip-sync dialogue close-ups with a dedicated lip-sync or talking-head provider. Narrator-only VO shots (most of the reference sample) can skip lip-sync.
6. **Generalise the provider pattern.** Extend `apps/python/src/providers/` into capability interfaces (`LLM`, `TTS`, `Image`, `Video`, `LipSync`, later `Music`/`SFX`), each with a registry, priority/fallback, timeouts, retries and a cost hook. Keep vendor specifics behind adapters so models stay interchangeable.
7. **Real asset storage.** Store generated media in an object store, using the existing `apps/api` CAS and `AssetRef` model as the seed and S3/MinIO later. Reference assets by URL with proper CORS instead of data URLs. Set `provenance: "generated"` and keep generation metadata (prompt, seed, model, refs, cost) in `AssetRef.meta`.
8. **Durable orchestration.** Replace `_JOBS` and the single thread with a persistent job/shot state machine (Postgres plus a queue). Support per-shot retries and idempotency, resume after failure, and server-side cancel. Run provider calls in parallel under rate limits.
9. **Cost ledger and approval gates.** Record usage per call. Show estimated cost before the animate stage. Never regenerate approved shots.
10. **Server-side render.** Implement `renderworker` (headless browser running the same `export` package, or ffmpeg concat for clip-dominant videos) so long animated videos don't depend on the user's tab.
11. **Smaller wins:** forced alignment instead of Whisper (text is known); structured-output / JSON mode in LLM providers; per-task model routing; fix the ducking gap; send the Gemini key in a header; refresh the stale provider-priority docs.

---

## 13. Source Code Reference Index

### Python generation service (`apps/python`)
| File | Key symbols |
|---|---|
| `src/server.py` | `generate`, `_run_pipeline`, `status`, `result`, `reroll`, `voice_list`, `voice_preview`, `_JOBS`, `_EXECUTOR`, `_STEPS`, `_run_qc`, `_warm_models` |
| `src/main.py` | CLI pipeline, `--batch`, `--ingest`, `--rebuild … --from` |
| `src/llm.py` | `generate_script`, `_parse_json`, `_validate`, `assign_composition`, `enforce_type_variety`, `_ALLOWED`, `_ALLOWED_ARCHETYPES`, `_ARCHETYPE_TYPE_AFFINITY` |
| `src/generation.py` | `generate`, `_generate_with_fallback`, `_ranked_providers`, `_expand_secret` |
| `src/providers/` | `base.Provider`, `ollama`, `gemini`, `openrouter`, `groq`, `openai_compatible`, `elevenlabs_tts.ElevenLabsProvider`, `REGISTRY` |
| `src/formats.py` | `Format`, `ValidationProfile`, `VoiceProfile`, `VisualProfile`, `MediaPlan`, `load_format`, `list_formats` |
| `prompts/formats/*/` | 9 recipes: `shortform_tiktok`, `explainer_1min`, `explainer_5min`, `documentary`, `calm_narrative`, `listicle`, `listicle_top5`, `howto_steps`, `ad_commercial` (+ prompt.txt each) |
| `src/ingest.py` | `normalize_source`, `extract_pdf_text`, `SourceBrief` |
| `src/tts.py` | `synthesize`, `_resolve_voice`, `ENGLISH_VOICES`, `get_kokoro`, `synthesize_preview` |
| `src/captions/` | `captions.generate_captions`, `load_whisper`; `timeline.build_timeline`; `caption_director.direct_transcript` |
| `src/scene_export.py` | `build_scene`, `_ARCHETYPE_SYNTHESIZERS`, `_select_bgm`, generation manifest |
| `src/visuals.py` | `_build_beat_contracts`, `_THEME_PALETTES`, `_style_to_theme` |
| `src/media_resolve.py` | `resolve_visual`, `_score_candidate`, Pexels/Unsplash/Pixabay candidate functions, `download_*_as_data_url`, `_load_env`, `MAX_VIDEO_BYTES` |
| `src/audio_mix.py` | `compute_ducking_envelope`, `DEFAULT_GAP_MS` |
| `src/verify_watchability.py` | `run_checks` |
| `config.yaml` | `llm`, `tts`, `subs`, `video`, `paths`, `character` (unused) |

### HTTP API surface
| Service | Route |
|---|---|
| python :8000 | `GET /api/health`, `GET /api/scene/formats`, `POST /api/scene/generate`, `GET /api/scene/status/{id}`, `GET /api/scene/result/{id}`, `POST /api/scene/reroll`, `GET /api/voice/list`, `POST /api/voice/preview` |
| api :3001 | `GET/PUT/DELETE /projects[/:id]`, `GET/POST /assets[/:id]`, `POST /assets/upload`, `GET /assets/:id/object/:variant` |

### Editor (`apps/editor/src`)
| File | Role |
|---|---|
| `components/Menubar.tsx` | Entry points (Generate AI Scene, Import Scene, Export Video) |
| `components/AISceneModal.tsx` | Input → running → storyboard preview / reroll / import |
| `persistence/scene-generate.ts` | Python API client (`generateScene`, `rerollVisual`, `listFormats`, `listVoices`) |
| `persistence/scene-import.ts` | `compileSceneToProject`, `buildBeatGroup`, `buildBeatGroupFromLayers`, `cameraChannels`, `mapTransition`, `resolvePatternInterrupt` |
| `persistence/text/` | Text representations, layout/measure/type-scale services |
| `persistence/local-storage.ts`, `project-file.ts` | Persistence |
| `persistence/asset-upload.ts` | Upload to apps/api |
| `components/ExportWindow.tsx` | Export UI |
| `audio/audio-engine.ts`, `hooks/useAudioSync.ts` | Live audio playback with gain automation |

### Packages
`packages/export/src/index.ts` (`exportToMp4`, `defaultExportDeps`), `audio-render.ts`; `packages/core/src/types/project.ts` (`AssetRef`, `Project`), `audio-track.ts`; `packages/nodekinds/src/register-builtins.ts`; `packages/motion/src/presets/*`; `packages/effects/src/effects/*`; stubs: `packages/characters`, `packages/renderer-three`, `apps/renderworker`.

### Infra
`docker-compose.yml`, `docker-compose.override.yml`, `docker/{api,editor,python}.Dockerfile`, `start.sh`, `start.ps1`, `infra/docker-compose.yml` (unused).

---

## 14. Overall Assessment

**Fit for the animated storytelling target: moderate. The skeleton is reusable, but the visual core must be built.**

**Reusable as is or with light extension:**
- Job API with progress polling and the storyboard review/reroll UX pattern
- Format recipes plus the LLM provider abstraction with fallback (extend with structured output)
- TTS stack (Kokoro free path, ElevenLabs quality path) and word timing → captions. The reference sample's single-word captions are close to what the caption director already produces.
- Editor as the **assembly and finishing stage**: it already composes video clips, captions, grades (sepia/vintage looks via `color-grade`, `film-grain`, `halation`, `letterbox`), transitions and multi-track audio with ducking, then exports MP4
- `AssetRef` model (with `provenance: "generated"`) and the apps/api CAS + transcode worker as the seed of real asset storage

**Must be added:**
- Story/shot IR with characters, locations, style bible, speakers and shot framing
- Reference-conditioned image generation and image-to-video generation (async)
- Per-character voices and lip-sync for dialogue shots
- Durable orchestration, real object storage, cost ledger, approval gates
- Server-side rendering for long videos

**Fundamental constraints, not just missing integrations:**
1. *Beat = sentence = one visual* is baked into TTS segmentation, scene durations, the compiler and QC. Shot-level pacing needs a new layer, though it can sit above the existing compiler rather than replace it.
2. *Media embedded in JSON* runs through generation, preview, import and persistence. Moving to referenced assets touches every stage.
3. *Single in-memory worker* reflects the earlier "local models aren't concurrency-safe" assumption. Cloud generation providers remove that constraint, but the executor design still enforces it.

None of these require discarding the editor or renderer. The recommended shape is a new generation front half (story → characters → keyframes → clips → dialogue audio) that emits richer assets into a modestly extended `scene.json` or a successor, which the existing compiler, editor and exporter finish.

---

## Appendix A — Preliminary observations of the reference sample

*First-pass technical read only, ahead of the dedicated comparison phase. File: user-provided MP4 in Downloads.*

| Property | Observed (verified via ffprobe/ffmpeg) |
|---|---|
| Container / codecs | MP4, H.264 + AAC stereo 44.1 kHz |
| Resolution / fps | **720×1280 portrait**, 30 fps |
| Duration / bitrate | 147.1 s, about 746 kb/s |
| Cut rate | **about 51 shot changes** (scene-change threshold 0.25) → **about 2.9 s average shot** |

Visual characteristics (from contact sheets; interpretive):
- **Consistent recurring character:** an anthropomorphic wolf presenter (dark three-piece suit, red tie, white gloves) appears across many shots with a stable identity and wardrobe, alongside secondary characters (a cat in a cream suit, sheep and rabbit audience members, period background characters).
- **Unified art style:** 2D cel-shaded cartoon with clean linework and a 1930s vintage, sepia/desaturated grade. Inserts are rendered as black-and-white "projected film" frames.
- **Recurring set:** a lecture hall/stage with a podium, projection screen and audience. Cutaways (store interiors, shopping carts, product pyramids) appear on the screen or full-frame.
- **Shot grammar:** wide establishing shots, medium two-shots, close-ups and extreme close-ups with distinct expressions (smirk, raised brow, hand-to-chin), plus hand gestures and props.
- **Motion:** a close-up burst shows subtle frame-to-frame eye, brow and mouth changes, consistent with **image-to-video animation of stills** rather than full hand animation. Whether mouths are **lip-synced** to speech or the audio is narrator VO with ambient facial motion is an **open question** for the comparison phase (needs aligned audio/viseme analysis).
- **Captions:** single bold uppercase word at a time, lower-centre. This is functionally close to the existing word-synced caption system.

**Gap against today's platform, summarised:** shots are about 2.5× shorter than current beats; every frame is a generated illustration of named characters in a consistent style, where today's are stock photos; there is a continuous set and character continuity, where today has none; and the animation is per shot, where today has procedural pans and zooms on stills. The caption style, vertical format, grade and audio compositing are already within reach of the existing editor.

## Appendix B — Verification log
- JS test suites: `npx turbo run test` → **29/29 tasks successful** (turbo cache hit, meaning inputs are unchanged since the last green run).
- Python test suite: **not run.** `pytest` is not installed in the repo `venv`, and installing it would alter the environment.
- No external API was called. No file other than this report was created in the repository.
- The `.env` was inspected for **key names only**.
