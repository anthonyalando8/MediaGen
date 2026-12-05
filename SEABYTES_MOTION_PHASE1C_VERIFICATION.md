# SeaBytes Motion Phase 1C Verification

## Verdict

Phase 1C is complete and Phase 1 is ready for a separately authorized Phase 2. Both deterministic fixtures were loaded through the production scene compiler in a real Chrome/WebGL context, captured as browser pixels, exported through `exportToMp4`, decoded with FFmpeg, and compared. Two pixel-visible Phase 1 defects were found and fixed: a fixture intent mismatch that suppressed title-card headlines, and transition wrapper groups that the WebGL adapter discarded, producing empty transition frames.

No Visual Plan IR, semantic sub-beats, choreography graph, diagram generation, subject detection, new explainer primitives, SFX planning, or raw LLM keyframes were introduced.

## 1. Environment and dependency setup

- Repository: `feature/captions` at baseline commit `536611224de08721586c342385ac6c9ca5c38801`; the pre-existing dirty worktree was preserved. No reset, revert, commit, cache prune, or dependency refresh was performed.
- Python dependency mechanism: `apps/python/requirements.txt` and the Python 3.11 Docker service. `pytest>=8.0,<9.0` is now declared there.
- Python runtime used: Python 3.11.16 in existing `seabytes-python` image `012f4d653785`.
- Browser: installed Google Chrome 151.0.7922.175, `--headless=new`, real WebGL/Pixi rendering, 540x960 preview canvas.
- MP4 inspection: FFmpeg/FFprobe 8.0.1.
- Node/pnpm: Node 20.20.0, pnpm 9.15.9.
- Docker: 29.1.3; Compose 2.40.3.
- Cache policy: no `--no-cache`, `--force`, cache prune, or reinstall. A normal Python image build was attempted but stopped before layer execution when Docker Hub's Dockerfile-frontend metadata request timed out. Only pytest and its small support packages were then installed into the existing running container; application/model dependencies were not redownloaded. The final Turbo build used normal caches (16/18 tasks cached).
- The running editor container could not transform TypeScript because its development bind mounts omit root `tsconfig.base.json`. Verification used a host Vite process on port 5174 with the already-installed workspace dependencies; the application code paths were unchanged.

## 2. Python test results

- Collection: 98 tests collected successfully in 19.34 seconds.
- Execution: 98 passed in 21.80 seconds.
- Warnings: two FastAPI deprecation warnings for `@app.on_event("startup")`; no skips or collection errors.
- The restored runner exposed two stale composer assertions that expected the superseded 2/3/8 diversification budget. They were aligned with `llm.py`'s documented active roughly-half policy (3/5/12, with 14 of 26 beats retaining the default look). Production composition policy was not changed.

## 3. Browser configuration and harness

`apps/editor/phase1c.html` and `apps/editor/src/phase1c.ts` form a verification-only Vite entry. They call the production:

- `compileSceneToProject`
- `evaluateComposition`
- `createWebGLRenderer`
- renderer media service and texture preparation
- `defaultExportDeps` and `exportToMp4`

`apps/editor/scripts/phase1c-browser.ps1` drives Chrome through the DevTools Protocol, injects saved fixture JSON, captures the seven required points, captures one settled frame per beat, records evaluated nodes/console output, and triggers the same MP4 download path used by the editor exporter.

A local 2-second H.264 test clip was injected into the short fixture's existing `full_bleed_video` beat, and a local loopable WAV tone was injected as BGM for both fixtures. Both were generated with installed FFmpeg; no network media was fetched.

## 4. Fixtures tested

| Fixture | Beats | Expected duration | Expected frames | Browser beat captures | Coverage |
| --- | ---: | ---: | ---: | ---: | --- |
| Short | 6 | 29.8 s | 894 | 6 | title card, comparison, text-over-dimmed, list card, full-bleed video, lower third, image/video, slam pattern, cross-dissolve |
| Long | 16 | 129.1 s | 3,873 | 16 | title, text-over-dimmed, comparison, definition, split screen, lower third, image motion, flash, cuts/fades/blur wipes |

The original RenderTree samples remain in `artifacts/motion-phase1/*/render-tree-contact-sheet.json`. Browser-pixel evidence is separately named under `artifacts/motion-phase1c`.

## 5. Preview verification

Chrome loaded both fixtures and rendered all required points: before entry, during entry, settled, mid-beat, internal event, exit, and transition overlap. It also rendered one representative frame from every beat.

Observed from pixels and recorded RenderTrees:

- Title and body text are visible, correctly stacked, and remain inside the safe frame.
- Image media renders. The short video texture renders and advances.
- Non-static media matrices change independently while settled text matrices remain stable. The initial slam pattern intentionally transforms the whole beat briefly; later camera motion is media-only.
- Scrims retain full-frame alignment while media transforms.
- Entry motion is visible and settles. Calm mid-beat periods remain calm rather than being artificially animated.
- Word emphasis changes opacity/color without moving the caption layout.
- Theme grade effect groups and the slam/flash pattern paths are present and visible in actual output.
- Cross-dissolve overlap now contains both valid rendered content and changing opacity instead of an empty frame.
- No layout jumps, disappearing titles, stale project pixels, or final-frame loss were observed in sampled pixels.

Console evidence is retained honestly:

- Short export: one transient empty-TO-texture warning at the first frame of a later shader transition, followed by a WebCodecs end-of-stream flush stall for the deliberately short 2-second source. The decoder's documented recovery held its last decoded source frame for the tail. The export completed, and decoded samples prove advancement before the source tail.
- Long export: four transient empty-TO-texture warnings on first transition frames. No export failure followed, no black interval was detected, and equivalent decoded transition samples contain content.
- These warnings remain useful hardening signals, but they did not create a verified pixel failure in the final files.

## 6. MP4 export verification

Both exports used `exportToMp4`, Chrome WebCodecs/Mediabunny, 270x480 verification output, 750 kbps requested video bitrate, and the composition's 30 fps. The reduced resolution changes raster detail only; duration, timestamps, frame count, animation, transition, audio, and media preparation use the user export path.

| Measurement | Short form | Long form |
| --- | ---: | ---: |
| Export result | Success | Success |
| Export time | 19.79 s | 45.69 s |
| Resolution | 270x480 (9:16) | 270x480 (9:16) |
| Video codec | H.264 High, `avc1`, yuv420p, BT.709 | H.264 High, `avc1`, yuv420p, BT.709 |
| Audio codec | AAC-LC, 44.1 kHz stereo | AAC-LC, 44.1 kHz stereo |
| FPS | 30/1 | 30/1 |
| Expected / encoded frames | 894 / 894 | 3,873 / 3,873 |
| Expected / decoded video duration | 29.800 / 29.800 s | 129.100 / 129.100 s |
| Decoded audio duration | 29.814422 s | 129.102948 s |
| Final A/V drift | 14.422 ms | 2.948 ms |
| One-frame budget | 33.333 ms | 33.333 ms |
| File size | 1,425,188 bytes | 3,923,490 bytes |

FFprobe counted every video frame. Both streams begin at 0. No first/final-frame loss was found. FFmpeg `blackdetect=d=0.1:pix_th=0.02` reported no black interval in either final MP4. The fixtures intentionally use very dark blue artwork, so black detection was supplemented by direct inspection of the browser/decoded contact sheets and transition samples.

Video advancement is quantitative in `short/frame-metrics.json`: decoded samples at 20.5, 21.0, and 21.5 seconds changed 100% and 40.6% of pixels respectively (MAE 28.81 and 3.59 on 0-255). The later source-tail sample still changes 42.3% because the independent handheld media transform continues; it is not a repeated full output frame.

## 7. Preview/export comparisons

`apps/python/src/phase1c_frame_metrics.py` downsizes the 540x960 browser capture to the 270x480 export size, compares RGB pixels, and writes MAE, RMSE, PSNR, changed-pixel fraction, and visual difference PNGs.

Across the seven required points:

| Metric | Short form | Long form |
| --- | ---: | ---: |
| Worst MAE (0-255) | 2.5634 | 3.0915 |
| Worst PSNR | 31.9188 dB | 31.6285 dB |
| Best PSNR | 62.4444 dB | 44.5583 dB |

The differences are consistent with H.264 chroma subsampling, BT.709 conversion, compression, and Lanczos preview scaling. No structural displacement, missing text, missing effect, or preview-only/export-only transition was found. Per-point diff images are stored as `diff-<point>.png` beside each fixture.

## 8. A/V synchronization

Drift was measured as decoded AAC duration minus decoded H.264 duration, not inferred from unit tests:

- Short: +14.422 ms (0.433 frame).
- Long: +2.948 ms (0.088 frame).

Both are below the 33.333 ms one-frame limit. Both streams start at timestamp zero.

## 9. Visible-motion verification

- Entry: browser and decoded frame differences are plainly visible in both fixtures; short preview MAE is 2.51 from before-entry to during-entry and 3.83 during-entry to settled.
- Settle: after the entry/pattern motion, headline/body matrices return to stable values.
- Continuous image motion: representative beat inspections show changing image scale/translation for push-in, pull-out, tilt, and handheld intents while text matrices stay fixed.
- Text emphasis: word opacity/fill advances without media transform being applied to caption nodes.
- Exit/handoff: final short transition samples now retain the title/body/brand while fading; long boundary samples show the incoming beat.
- Video: decoded pixel differences prove source advancement; handheld movement remains visible after the short source reaches its tail.
- Calm sections: zero preview delta between selected settled/mid points is intentional where the fixture's first beat has settled text over a nearly uniform image. Non-static intent is verified from media matrices and other representative beats rather than misclassifying every calm interval as failure.
- No motion diagnostic needed weakening or threshold inflation.

## 10. Bugs discovered

1. Deterministic fixture `title_card` beats were explicitly stamped `text_intent: "caption"`. Explicit intent correctly outranked title-card fallback, suppressing the headline for the whole beat.
2. `applyTransitions` wraps a multi-node beat in contract `RenderNode { t: "group", children }`, but `SceneGraphAdapter.reconcileChildren` discarded all `group` nodes. Both sides of a real transition therefore became empty, producing near-black browser and MP4 overlap frames.
3. Pytest was absent from the declared/running Python environment.
4. Two composer tests still asserted an older diversification formula even though the implementation and comments documented the active policy.

## 11. Fixes made

- Aligned deterministic fixture intents with archetypes (`title`, `comparison`, `definition`, `list`, `lower_third`, or `caption`) and regenerated fixtures.
- Made renderer contract groups recursive passthrough containers.
- Rendered cross-dissolve directly as two alpha-weighted populated subtrees, avoiding unnecessary offscreen/filter risk for this simple blend.
- Declared pytest in `apps/python/requirements.txt` and restored execution in the Python 3.11 service environment.
- Updated only the two stale composer expectations to the already-documented active policy.

## 12. Tests added or updated

- Renderer regression: contract groups recursively render all children.
- Renderer regression: cross-dissolve draws two subtrees at `fromOpacity*(1-p)` and `toOpacity*p` without an offscreen render.
- Existing Phase 1 deterministic fixture and motion suites cover manifest generation, contract compilation, non-static intent, supported presets, traceability, asset diagnostics, and unreachable-motion guards.
- Composer budget expectations now match the active source policy.

## 13. Complete build/test results

- Python: 98/98 passed; 2 deprecation warnings; 0 skipped; 0 collection errors.
- Renderer WebGL: 88/88 passed.
- Editor: 304/304 passed.
- Export: 35/35 passed.
- Workspace Turbo tests: 29/29 tasks successful; 23 cached; 0 failed.
- Workspace Turbo build: 18/18 tasks successful; 16 cached; 0 failed; normal cached command, no `--force` or `--no-cache`.

## 14. Evidence paths

Short form:

- MP4: `artifacts/motion-phase1c/short/phase1c-short.mp4`
- Preview contact sheet: `artifacts/motion-phase1c/short/preview-contact-sheet.png`
- Decoded contact sheet: `artifacts/motion-phase1c/short/decoded-contact-sheet.png`
- Seven preview/decoded frames and diffs: `artifacts/motion-phase1c/short/{preview,decoded,diff}-*.png`
- Per-beat pixels: `artifacts/motion-phase1c/short/beat-*.png`
- Browser state/console: `browser-load.json`, `browser-inspection.json`, `browser-beat-inspection.json`, `browser-console.json`, `browser-export.json`
- Media measurements: `ffprobe.json`, `blackdetect.log`, `frame-metrics.json`

Long form uses the same filenames under `artifacts/motion-phase1c/long`.

Shared synthetic inputs are under `artifacts/motion-phase1c/assets`.

## 15. Remaining limitations

- Verification exports are 270x480 to make full 894/3,873-frame browser exports deterministic and practical. Source-size 1080x1920 scaling was validated by the same renderer contracts/builds, but a full-resolution encode was not timed in this phase.
- The source video is deliberately only two seconds; the decoder reports an end-of-stream flush stall and uses its tested last-frame recovery for the remaining source tail. Advancement before the tail and independent camera motion are both proven. A longer real production video should still be included in broader media soak testing.
- First-use shader transitions can log an empty-TO-texture warning before the asset upload settles. No final black interval or sampled corruption remained, but prewarming transition assets earlier would make the console quieter and increase safety on slower GPUs.
- The Docker editor development override still omits the root `tsconfig.base.json` bind mount. The already-running service remains healthy for its existing page, but new TS transformation in that container requires the mount to be corrected or the image recreated. This did not block host-Vite real-browser verification.
- FastAPI's startup hook has two deprecation warnings unrelated to motion.

## 16. Verification matrix

| Verification | Short form | Long form | Evidence | Status |
| --- | --- | --- | --- | --- |
| Browser preview loads | 894-frame comp loaded | 3,873-frame comp loaded | `browser-load.json` | Pass |
| Text visible | Title/body/brand visible | All representative beats visible | contact sheets, `beat-*.png` | Pass |
| Image motion visible | Changing media matrices/pixels | Push/pull/tilt/handheld samples | `browser-beat-inspection.json`, metrics | Pass |
| Video advances | Quantitatively advances | No video asset in fixture | `video-*.png`, `frame-metrics.json` | Pass / N/A |
| Captions remain independent | Stable after global slam settles | Stable against media transforms | browser inspections | Pass |
| Entry/settle/continuous/exit visible | Verified | Verified | seven-point contact sheets | Pass |
| Transitions visible | Cross-dissolve retains/blends content | Cuts/fades/wipes sampled across beats/export | preview/decoded pixels | Pass |
| Effects visible | Day-for-night + slam | Day-for-night + flash | beat pixels and effect nodes | Pass |
| MP4 export succeeds | 19.79 s | 45.69 s | MP4, `browser-export.json` | Pass |
| Frame count correct | 894/894 | 3,873/3,873 | `ffprobe.json` | Pass |
| Video duration correct | 29.800/29.800 s | 129.100/129.100 s | `ffprobe.json` | Pass |
| Audio duration correct | 29.814422 s | 129.102948 s | `ffprobe.json` | Pass |
| A/V drift under one frame | 14.422 ms | 2.948 ms | calculated from decoded streams | Pass |
| Preview/export parity acceptable | worst MAE 2.5634 | worst MAE 3.0915 | metrics + diff PNGs | Pass |
| No stale or black frames | no black interval; video advances | no black interval | `blackdetect.log`, motion metrics | Pass |
| Python tests pass | 98/98 shared suite | 98/98 shared suite | pytest output | Pass |

## 17. Final Phase 2 readiness decision

Ready, with no automatic Phase 2 start. Phase 1 motion is now demonstrated at compiler, RenderTree, real WebGL pixel, real MP4, decoded-frame, audio-sync, and full-test levels. The remaining items are operational hardening rather than blockers for separately planning Phase 2.
