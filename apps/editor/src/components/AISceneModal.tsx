// apps/editor/src/components/AISceneModal.tsx
//
// "Generate AI Scene" modal — three phases:
//   input    → format picker (+ per-format voice/motion/media summary) +
//              media-mode override + topic entry
//   running  → real per-step progress (label + detail + bar) with Cancel
//   preview  → STORYBOARD + asset review: per-beat thumb (image or video),
//              relevance score, keyword + duration, sequential voiceover
//              playback, and per-beat ↺ Reroll / → Video·Image / ✕ Reject
//              (POST /api/scene/reroll — server excludes whatever was
//              already shown so it never repeats) — then Import / Discard.
//              Nothing touches the editor until Import.
//
// The scene comes back RAW from scene-generate.ts; we compile + load it only
// on Import (compileGeneratedScene → loadProjectDocument), the same path as
// manual Import Scene… / Open….
//
// The format picker is populated from GET /api/scene/formats so it reflects
// whatever recipes exist under prompts/formats/ — no hardcoded list. If the
// server is unreachable, it falls back to a single default so the user can
// still generate.
//
// Styled inline with the SeaBytes theme CSS variables (theme.css).

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  BookOpen, Check, Clapperboard, CornerDownLeft, Download, Feather, FileText, Film, ImageIcon,
  Layers, Lightbulb, ListChecks, ListOrdered, Loader2, Megaphone, Play, Presentation, RefreshCw,
  RotateCcw, Smartphone, Sparkles, Square, Trash2, TriangleAlert, Trophy, UploadCloud,
  UserRound, Wand2, X, XCircle,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import "../styles/ai-studio.css";
import { useEditorStoreApi } from "../store/context";
import {
  generateScene,
  compileGeneratedSceneWithManifest,
  listFormats,
  listVoices,
  previewVoice,
  rerollVisual,
  SceneGenerateError,
  DEFAULT_FORMAT,
} from "../persistence/scene-generate";
import type { GenerateProgress, MediaMode, Orientation, SceneAsset, SceneFormat, SceneVisual, SourceKind, VoiceOption } from "../persistence/scene-generate";
import { closeAIScene, getAISceneState, subscribeAIScene } from "../store/ai-scene-handle";

// Full-viewport, fixed-inset-0 flex-column — the same pattern
// ExportWindow.tsx uses for its "render page" (header bar pinned top, a
// scrollable body filling the rest, footer pinned bottom). Was previously a
// small centered modal; with long scripts (20+ beats) that cramped preview
// strip was the whole reason the dialog felt sluggish/hard to scroll —
// fullscreen gives the beat grid room to breathe instead of fighting a
// fixed card size.
const overlay: React.CSSProperties = {
  position: "fixed", inset: 0, zIndex: 210,
  display: "flex", flexDirection: "column",
  background: "var(--surface-1)",
};

const FALLBACK_FORMATS: SceneFormat[] = [
  { id: DEFAULT_FORMAT, label: "Short-form (TikTok / Reels)", description: "High-retention creator opinion." },
];

const MEDIA_MODES: { id: MediaMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "image", label: "Image" },
  { id: "video", label: "Video" },
  { id: "hybrid", label: "Hybrid" },
];

const PRESENTERS: { id: string; label: string }[] = [
  { id: "", label: "None" },
  { id: "presenter", label: "Alex" },
  { id: "presenter_maya", label: "Maya" },
  { id: "presenter_sam", label: "Sam" },
  { id: "presenter_jo", label: "Jo" },
];

const ORIENTATIONS: { id: Orientation; label: string }[] = [
  { id: "portrait", label: "Portrait" },
  { id: "landscape", label: "Landscape" },
  { id: "square", label: "Square" },
];

// Visual identity per format id (prompts/formats/<id>/). Labels and
// descriptions come from the server; an unknown future format falls back to
// DEFAULT_LOOK, so nothing here has to list every format.
const DEFAULT_LOOK: { icon: LucideIcon; hue: string } = { icon: Clapperboard, hue: "var(--accent)" };
const FORMAT_LOOK: Record<string, { icon: LucideIcon; hue: string }> = {
  shortform_tiktok: { icon: Smartphone, hue: "#f472b6" },
  ad_commercial: { icon: Megaphone, hue: "#fb923c" },
  calm_narrative: { icon: Feather, hue: "#5eead4" },
  documentary: { icon: Clapperboard, hue: "#fbbf24" },
  explainer_1min: { icon: Lightbulb, hue: "#60a5fa" },
  explainer_5min: { icon: BookOpen, hue: "#818cf8" },
  expose: { icon: Presentation, hue: "#f87171" },
  howto_steps: { icon: ListChecks, hue: "#4ade80" },
  listicle_top5: { icon: Trophy, hue: "#facc15" },
  listicle: { icon: ListOrdered, hue: "#c084fc" },
};

const MEDIA_ICONS: Record<MediaMode, LucideIcon> = { auto: Wand2, image: ImageIcon, video: Film, hybrid: Layers };

const PRESENTER_MODES: { id: "auto" | "host" | "minimal"; label: string }[] = [
  { id: "auto", label: "Balanced" },
  { id: "host", label: "Character-led" },
  { id: "minimal", label: "Intro & outro" },
];

const SOURCE_KINDS: { id: SourceKind; label: string; title: string }[] = [
  { id: "plain_text", label: "Article / blog", title: "Prose: the AI restructures it into beats" },
  { id: "markdown", label: "Markdown", title: "Headings and lists are read as structure" },
  { id: "script", label: "My own script", title: "One line per beat, kept close to your wording" },
];

const EXAMPLE_TOPICS = [
  "Why the QWERTY keyboard won",
  "How a single typo cost NASA a rocket",
  "5 habits that quietly ruin your sleep",
];

/** A failed generation's message (often a multi-line server traceback) →
 * a short title and summary for the alert, with the full text kept for the
 * "Show full error" disclosure. Nothing is hidden: details is the raw text. */
function describeError(msg: string, phase: Phase): { title: string; summary: string; details: string } {
  const lines = msg.split("\n").map((l) => l.trim()).filter(Boolean);
  const first = (lines[0] ?? msg).replace(/^(RuntimeError|ValueError|KeyError|Exception):\s*/, "").replace(/^\[\w+\]\s*/, "");
  // "No usable script after 3 attempts:" says nothing alone; add the next line.
  const lead = first.endsWith(":") && lines[1] ? `${first} ${lines[1]}` : first;
  let title = phase === "input" ? "Generation failed" : "Something went wrong";
  if (/Could not reach the scene server/i.test(msg)) title = "Can't reach the scene server";
  else if (/provider\(s\) failed|Too Many Requests|\b429\b|\b503\b|Payment Required|overloaded/i.test(msg))
    title = "The AI providers are busy or unavailable. Wait a minute, then retry.";
  else if (/No usable script|valid JSON/i.test(msg)) title = "The AI couldn't write a usable script";
  const summary = lead.length > 240 ? `${lead.slice(0, 240)}…` : lead;
  return { title, summary, details: lines.length > 1 || lead.length > 240 ? msg : "" };
}

/** ArrayBuffer -> base64, chunked so a multi-MB PDF doesn't blow the call
 * stack on `String.fromCharCode(...bytes)` (spreading a huge typed array as
 * call args is the actual failure mode this avoids). */
function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/** Patches one beat's visual + its asset into a raw scene object (reroll response) — returns a new scene, never mutates the input. */
function patchSceneVisual(scene: any, beatIndex: number, visual: SceneVisual, asset: SceneAsset): any {
  const oldAssetId = scene.beats[beatIndex]?.visual?.asset_id;
  const assets = (scene.assets ?? []).filter((a: SceneAsset) => a.id !== oldAssetId && a.id !== asset.id);
  assets.push(asset);
  const beats = scene.beats.map((b: any, i: number) => (i === beatIndex ? { ...b, visual } : b));
  return { ...scene, assets, beats };
}

export function AISceneModal() {
  const { open } = useSyncExternalStore(subscribeAIScene, getAISceneState, getAISceneState);
  if (!open) return null;
  return <AISceneModalInner />;
}

type Phase = "input" | "running" | "preview";

interface StoryBeat {
  keyword: string;
  seconds: number;
  mediaUrl?: string;
  kind?: "image" | "video";
  relevance?: number;
}

function AISceneModalInner() {
  const store = useEditorStoreApi();
  const [phase, setPhase] = useState<Phase>("input");
  const [topic, setTopic] = useState("");
  const [progress, setProgress] = useState<GenerateProgress | null>(null);
  const [error, setError] = useState("");
  const [scene, setScene] = useState<any>(null);
  const [title, setTitle] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Source mode: a short topic phrase (default, unchanged) vs. existing
  // content (article/blog/markdown/own script, or an uploaded file) that
  // generation should be based on instead — see ingest.py server-side.
  const [inputMode, setInputMode] = useState<"topic" | "content">("topic");
  const [sourceText, setSourceText] = useState("");
  const [sourceKind, setSourceKind] = useState<SourceKind>("plain_text");
  const [sourcePdfBase64, setSourcePdfBase64] = useState<string | null>(null);
  const [sourceFileName, setSourceFileName] = useState<string | null>(null);
  const [sourceFileError, setSourceFileError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Format picker state. `autoFormat` (content mode only) means "let the
  // server pick from the content's length" (ingest._suggest_format) instead
  // of forcing whatever chip happens to be selected.
  const [formats, setFormats] = useState<SceneFormat[]>(FALLBACK_FORMATS);
  const [format, setFormat] = useState<string>(DEFAULT_FORMAT);
  const [autoFormat, setAutoFormat] = useState(true);
  const [mediaMode, setMediaMode] = useState<MediaMode>("auto");
  const [orientation, setOrientation] = useState<Orientation | "">("");

  // Voice picker state. voiceId === "" means "Automatic" (today's genre/LLM-driven choice).
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [voiceId, setVoiceId] = useState<string>("");
  // Character presenter: "" = none (today's behaviour).
  const [presenter, setPresenter] = useState<string>("");
  const [presenterMode, setPresenterMode] = useState<"auto" | "host" | "minimal">("auto");
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Optional real product photo — used for the reveal/CTA poster beats
  // instead of a stock search (see server.py's product_image_data_url).
  const [productImageDataUrl, setProductImageDataUrl] = useState<string | null>(null);
  const [productImageName, setProductImageName] = useState<string | null>(null);
  const [productImageError, setProductImageError] = useState("");
  const productImageInputRef = useRef<HTMLInputElement>(null);

  // Asset review — which job this scene came from (for reroll), and which
  // beat (if any) currently has a reroll in flight.
  const [jobId, setJobId] = useState<string | null>(null);
  const [rerollingBeat, setRerollingBeat] = useState<number | null>(null);
  const rerollAbortRef = useRef<AbortController | null>(null);

  // Sequential voiceover playback for the preview.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => { if (phase === "input" && inputMode === "topic") inputRef.current?.focus(); }, [phase, inputMode]);
  useEffect(() => () => { abortRef.current?.abort(); audioRef.current?.pause(); previewAudioRef.current?.pause(); }, []);

  // Load the available formats once when the modal mounts.
  useEffect(() => {
    const ac = new AbortController();
    listFormats(ac.signal).then((fs) => {
      if (fs.length === 0) return; // keep fallback
      setFormats(fs);
      setFormat((cur) => (fs.some((f) => f.id === cur) ? cur : fs[0].id));
    });
    return () => ac.abort();
  }, []);

  // Load the English voice catalog once when the modal mounts. Empty list on
  // failure just means the picker shows only "Automatic" — generation still works.
  useEffect(() => {
    const ac = new AbortController();
    listVoices(ac.signal).then(setVoices);
    return () => ac.abort();
  }, []);

  const activeFormat = useMemo(
    () => formats.find((f) => f.id === format) ?? formats[0],
    [formats, format]
  );

  const voiceGroups = useMemo(() => {
    const groups: { label: string; voices: VoiceOption[] }[] = [
      { label: "American — female", voices: [] },
      { label: "American — male", voices: [] },
      { label: "British — female", voices: [] },
      { label: "British — male", voices: [] },
    ];
    for (const v of voices) {
      const idx = (v.accent === "American" ? 0 : 2) + (v.gender === "male" ? 1 : 0);
      groups[idx].voices.push(v);
    }
    return groups.filter((g) => g.voices.length > 0);
  }, [voices]);

  const previewSelectedVoice = useCallback(async () => {
    if (!voiceId || previewingVoice) return;
    setPreviewingVoice(true);
    try {
      const { url } = await previewVoice(voiceId);
      previewAudioRef.current?.pause();
      const el = new Audio(url);
      previewAudioRef.current = el;
      void el.play();
      el.onended = () => setPreviewingVoice(false);
      el.onerror = () => setPreviewingVoice(false);
    } catch {
      setPreviewingVoice(false);
    }
  }, [voiceId, previewingVoice]);

  // ── Derived storyboard from the raw scene ────────────────────────────────
  const { beats, totalSec, voUrls } = useMemo(() => {
    const assets: any[] = scene?.assets ?? [];
    const byId = new Map<string, any>(assets.map((a) => [a.id, a]));
    const bs: StoryBeat[] = (scene?.beats ?? []).map((b: any) => ({
      keyword: b.keyword || b.hud_tag || "—",
      seconds: (b.duration_ms ?? 4000) / 1000,
      mediaUrl: b.visual?.asset_id ? byId.get(b.visual.asset_id)?.url : undefined,
      kind: b.visual?.kind,
      relevance: typeof b.visual?.relevance === "number" ? b.visual.relevance : undefined,
    }));
    const vo: string[] = (scene?.beats ?? [])
      .map((b: any) => (b.audio?.asset_id ? byId.get(b.audio.asset_id)?.url : undefined))
      .filter(Boolean) as string[];
    return { beats: bs, totalSec: bs.reduce((s, b) => s + b.seconds, 0), voUrls: vo };
  }, [scene]);

  const busy = phase === "running";

  const reset = useCallback(() => {
    audioRef.current?.pause();
    audioRef.current = null;
    previewAudioRef.current?.pause();
    setPreviewingVoice(false);
    rerollAbortRef.current?.abort();
    setPlaying(false);
    setScene(null);
    setProgress(null);
    setError("");
    setJobId(null);
    setRerollingBeat(null);
    setPhase("input");
  }, []);

  const close = useCallback(() => {
    if (busy) return; // cancel first
    audioRef.current?.pause();
    previewAudioRef.current?.pause();
    setPreviewingVoice(false);
    rerollAbortRef.current?.abort();
    closeAIScene();
    setPhase("input");
    setScene(null);
    setProgress(null);
    setJobId(null);
    setRerollingBeat(null);
  }, [busy]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    setPhase("input");
    setProgress(null);
  }, []);

  // Reads a dropped/picked file client-side: .pdf -> base64 (server extracts
  // text via pypdf), anything else -> read as text with the kind guessed
  // from extension (.md/.markdown -> markdown, else -> plain_text; the user
  // can still override the kind dropdown after).
  const handleFileChosen = useCallback(async (file: File) => {
    setSourceFileError("");
    setSourceFileName(file.name);
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith(".pdf")) {
        const buf = await file.arrayBuffer();
        setSourcePdfBase64(arrayBufferToBase64(buf));
        setSourceText("");
      } else {
        const text = await file.text();
        setSourceText(text);
        setSourcePdfBase64(null);
        setSourceKind(lower.endsWith(".md") || lower.endsWith(".markdown") ? "markdown" : "plain_text");
      }
    } catch (e) {
      setSourceFileError(`Could not read "${file.name}": ${e instanceof Error ? e.message : String(e)}`);
      setSourceFileName(null);
      setSourcePdfBase64(null);
    }
  }, []);

  const clearSourceFile = useCallback(() => {
    setSourceFileName(null);
    setSourcePdfBase64(null);
    setSourceText("");
    setSourceFileError("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, []);

  const hasContent = inputMode === "content" && !!(sourcePdfBase64 || sourceText.trim());
  const canGenerate = inputMode === "topic" ? !!topic.trim() : hasContent;
  const sourceWords = useMemo(() => (sourceText.trim() ? sourceText.trim().split(/\s+/).length : 0), [sourceText]);
  const errorInfo = useMemo(() => describeError(error, phase), [error, phase]);
  const [sourceDrag, setSourceDrag] = useState(false);
  const [photoDrag, setPhotoDrag] = useState(false);

  // Reads an image file client-side via readAsDataURL — already a full
  // `data:image/...;base64,...` string, so no separate mime field or
  // manual base64 assembly needed (unlike the PDF path above, which needs
  // raw bytes for server-side text extraction).
  const handleProductImageChosen = useCallback((file: File) => {
    setProductImageError("");
    if (!file.type.startsWith("image/")) {
      setProductImageError(`"${file.name}" isn't an image file.`);
      return;
    }
    setProductImageName(file.name);
    const reader = new FileReader();
    reader.onload = () => setProductImageDataUrl(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => {
      setProductImageError(`Could not read "${file.name}".`);
      setProductImageName(null);
    };
    reader.readAsDataURL(file);
  }, []);

  const clearProductImage = useCallback(() => {
    setProductImageDataUrl(null);
    setProductImageName(null);
    setProductImageError("");
    if (productImageInputRef.current) productImageInputRef.current.value = "";
  }, []);

  const run = useCallback(async () => {
    const t = topic.trim();
    if (busy) return;
    if (inputMode === "topic" ? !t : !hasContent) return;
    setError("");
    setProgress({ state: "queued", step: 0, total_steps: 5, label: "Queued", pct: 0 });
    setPhase("running");
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const { scene: raw, title: tt, jobId: id } = await generateScene({
        topic: inputMode === "topic" ? t : undefined,
        ...(inputMode === "content" && sourcePdfBase64 ? { sourcePdfBase64 } : {}),
        ...(inputMode === "content" && !sourcePdfBase64 && sourceText.trim()
          ? { sourceText, sourceKind } : {}),
        format: inputMode === "content" && autoFormat ? undefined : format,
        mediaMode,
        voiceId: voiceId || undefined,
        orientation: orientation || undefined,
        presenter: presenter || undefined,
        presenterMode,
        productImageDataUrl: productImageDataUrl || undefined,
        signal: controller.signal,
        onProgress: setProgress,
      });
      setScene(raw);
      setJobId(id);
      setTitle(tt || (raw?.video_id ?? "Generated scene"));
      setPhase("preview");
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(
        e instanceof SceneGenerateError
          ? e.message
          : `Could not reach the scene server. Is it running on the configured port? (${e instanceof Error ? e.message : String(e)})`
      );
      setPhase("input");
      setProgress(null);
    } finally {
      abortRef.current = null;
    }
  }, [topic, busy, format, mediaMode, voiceId, orientation, presenter, presenterMode, productImageDataUrl, inputMode, hasContent, sourceText, sourceKind, sourcePdfBase64, autoFormat]);

  // ── Asset review: reroll / convert / reject ──────────────────────────────
  const handleReroll = useCallback(async (beatIndex: number, mode?: "image" | "video") => {
    if (!jobId || rerollingBeat !== null) return;
    setRerollingBeat(beatIndex);
    setError("");
    const controller = new AbortController();
    rerollAbortRef.current = controller;
    try {
      const res = await rerollVisual(jobId, beatIndex, mode, controller.signal);
      setScene((prev: any) => patchSceneVisual(prev, res.beat_index, res.visual, res.asset));
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(
        e instanceof SceneGenerateError ? e.message : `Could not reroll this beat: ${e instanceof Error ? e.message : String(e)}`
      );
    } finally {
      rerollAbortRef.current = null;
      setRerollingBeat(null);
    }
  }, [jobId, rerollingBeat]);

  const handleReject = useCallback((beatIndex: number) => {
    setScene((prev: any) => ({
      ...prev,
      beats: prev.beats.map((b: any, i: number) => (i === beatIndex ? { ...b, visual: undefined } : b)),
    }));
  }, []);

  const doImport = useCallback(() => {
    if (!scene) return;
    audioRef.current?.pause();
    try {
      const { project, manifest } = compileGeneratedSceneWithManifest(scene);
      // Persist the exact manifest alongside the generated-project load so it
      // remains inspectable/exportable after the modal closes. Failure (for
      // example private-mode quota) must not block project import.
      try { localStorage.setItem("seabytes:last-motion-manifest", JSON.stringify(manifest, null, 2)); } catch { /* diagnostics are best-effort */ }
      console.info("[SeaBytes motion manifest]", manifest);
      store.getState().loadProjectDocument(project);
      closeAIScene();
      reset();
    } catch (e) {
      setError(`Could not import scene: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [scene, store, reset]);

  // Play the beat voiceovers back-to-back so the user can hear the narration.
  const togglePlay = useCallback(() => {
    if (playing) {
      audioRef.current?.pause();
      setPlaying(false);
      return;
    }
    if (voUrls.length === 0) return;
    let i = 0;
    const el = new Audio(voUrls[0]);
    audioRef.current = el;
    el.onended = () => {
      i += 1;
      if (i < voUrls.length) { el.src = voUrls[i]; void el.play(); }
      else setPlaying(false);
    };
    void el.play();
    setPlaying(true);
  }, [playing, voUrls]);

  const pct = progress?.pct ?? 0;
  // Each phase sizes itself: the studio and running views cap their own
  // width (ai-studio.css); the preview grid uses the full viewport.


  const card: React.CSSProperties = {
    width: "100%", height: "100%",
    display: "flex", flexDirection: "column",
    background: "var(--surface-1)", color: "var(--text-0)",
    fontFamily: "var(--font-ui)", overflow: "hidden",
  };

  return (
    <div style={overlay} role="dialog" aria-modal="true" aria-label="Generate AI scene">
      <div style={card}>
        {/* Header — pinned; body scrolls independently below */}
        <div style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 10, padding: "16px 24px", borderBottom: "1px solid var(--border)" }}>
          <span style={{ color: "var(--accent)", display: "flex" }}><Sparkles size={18} /></span>
          <span style={{ fontWeight: 700, fontSize: 15 }}>{phase === "preview" ? "Preview scene" : "Generate AI Scene"}</span>
          <span style={{ flex: 1 }} />
          <button type="button" onClick={close} disabled={busy} aria-label="Close"
            style={{ display: "flex", width: 30, height: 30, alignItems: "center", justifyContent: "center",
              borderRadius: 7, border: "1px solid var(--border)", background: "transparent",
              color: "var(--text-1)", cursor: busy ? "default" : "pointer", opacity: busy ? 0.4 : 1 }}>
            <X size={15} />
          </button>
        </div>

        {/* Body — the scrollable region. flex:1 + minHeight:0 is load-bearing:
            without minHeight:0 a flex child never shrinks below its content
            size, so overflowY:auto would never actually kick in. */}
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 24 }}>
        <div>
          {error && (
            <div className="ais-error" role="alert"
              style={{ maxWidth: phase === "preview" ? undefined : 1180, margin: "0 auto 20px" }}>
              <TriangleAlert size={18} className="ais-error__icon" />
              <div className="ais-error__body">
                <div className="ais-error__title">{errorInfo.title}</div>
                <div className="ais-error__msg">{errorInfo.summary}</div>
                {errorInfo.details && (
                  <details>
                    <summary>Show full error</summary>
                    <pre>{errorInfo.details}</pre>
                  </details>
                )}
              </div>
              <div className="ais-error__actions">
                {phase === "input" && canGenerate && (
                  <button type="button" className="btn btn-outline" style={{ gap: 6 }} onClick={() => void run()}>
                    <RefreshCw size={13} /> Retry
                  </button>
                )}
                <button type="button" className="ais-icon-btn" onClick={() => setError("")} title="Dismiss" aria-label="Dismiss error">
                  <X size={14} />
                </button>
              </div>
            </div>
          )}

          {phase === "input" && (
            <div className="ais-studio">
              <div className="ais-main">
                {/* Hero + mode switch */}
                <div className="ais-hero">
                  <div>
                    <h2>
                      {inputMode === "topic"
                        ? <>Turn an idea into a <span>video</span></>
                        : <>Bring your content. <span>Make it a video.</span></>}
                    </h2>
                    <p>
                      {inputMode === "topic"
                        ? "Describe it. The AI writes the script, voices it and finds the visuals."
                        : "Paste or upload what you've written. The AI restructures it into a paced video script."}
                    </p>
                  </div>
                  <div className="ais-modes" role="tablist" aria-label="Source" data-mode={inputMode}>
                    <span className="ais-modes__pill" aria-hidden />
                    {([
                      { id: "topic" as const, label: "Topic", icon: Wand2 },
                      { id: "content" as const, label: "Your own content", icon: FileText },
                    ]).map(({ id, label, icon: Icon }) => (
                      <button key={id} type="button" role="tab" aria-selected={inputMode === id}
                        onClick={() => setInputMode(id)}>
                        <Icon size={14} /> {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Composer */}
                {inputMode === "topic" ? (
                  <div key="topic" className="ais-composer ais-composer--topic ais-fade">
                    <div className="ais-composer__inner">
                      <label className="ais-composer__head" htmlFor="ais-topic">
                        <Sparkles size={13} /> Your idea
                      </label>
                      <textarea
                        id="ais-topic"
                        ref={inputRef}
                        value={topic}
                        onChange={(e) => setTopic(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void run(); } }}
                        placeholder="Describe the video you want: a question, a story, a product, an argument… e.g. why the QWERTY keyboard was designed to slow typists down"
                        rows={4}
                      />
                      <div className="ais-composer__foot">
                        {!topic.trim() ? (
                          <div className="ais-examples">
                            <span className="ais-examples__label">Try:</span>
                            {EXAMPLE_TOPICS.map((ex) => (
                              <button key={ex} type="button" className="ais-chip" onClick={() => { setTopic(ex); inputRef.current?.focus(); }}>
                                {ex}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <span className="ais-hint"><CornerDownLeft size={11} style={{ verticalAlign: -1 }} /> Enter to generate · Shift+Enter for a new line</span>
                        )}
                        <span className="ais-composer__meta">{topic.length} chars</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div key="content" className="ais-fade" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div
                      className="ais-composer ais-composer--content"
                      data-drag={sourceDrag}
                      onDragOver={(e) => { e.preventDefault(); setSourceDrag(true); }}
                      onDragLeave={() => setSourceDrag(false)}
                      onDrop={(e) => {
                        e.preventDefault(); setSourceDrag(false);
                        const f = e.dataTransfer.files?.[0]; if (f) void handleFileChosen(f);
                      }}
                    >
                      <div className="ais-composer__inner">
                        <div className="ais-composer__head">
                          <FileText size={13} /> Source content
                        </div>
                        {sourcePdfBase64 ? (
                          <div className="ais-file">
                            <div className="ais-file__icon"><FileText size={18} /></div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div className="ais-file__name">{sourceFileName}</div>
                              <div className="ais-file__sub">PDF · text is extracted on the server when you generate</div>
                            </div>
                            <button type="button" className="ais-icon-btn" onClick={clearSourceFile} title="Remove file" aria-label="Remove file">
                              <X size={15} />
                            </button>
                          </div>
                        ) : (
                          <textarea
                            value={sourceText}
                            onChange={(e) => { setSourceText(e.target.value); setSourceFileName(null); }}
                            placeholder="Paste an article, blog post, notes or your own script. Or drop a .txt, .md or .pdf file here. The AI restructures it into beats; it doesn't read it out verbatim."
                            rows={10}
                            aria-label="Source content"
                          />
                        )}
                        <div className="ais-composer__foot">
                          <div className="ais-examples" role="group" aria-label="How to read the text">
                            {SOURCE_KINDS.map((k) => (
                              <button key={k.id} type="button" className="ais-chip" aria-pressed={sourceKind === k.id}
                                disabled={!!sourcePdfBase64} title={k.title} onClick={() => setSourceKind(k.id)}>
                                {k.label}
                              </button>
                            ))}
                          </div>
                          <span className="ais-composer__meta">
                            {sourcePdfBase64 ? "PDF attached" : `${sourceWords} words${sourceFileName ? ` · ${sourceFileName}` : ""}`}
                          </span>
                        </div>
                      </div>
                    </div>
                    <button type="button" className="ais-drop" onClick={() => fileInputRef.current?.click()}>
                      <span className="ais-drop__icon"><UploadCloud size={18} /></span>
                      <span>
                        <span className="ais-drop__title" style={{ display: "block" }}>
                          {sourcePdfBase64 || sourceFileName ? "Replace file" : "Upload a file instead"}
                        </span>
                        <span className="ais-drop__sub" style={{ display: "block" }}>.txt · .md · .pdf, or drag it onto the box above</span>
                      </span>
                    </button>
                    <input ref={fileInputRef} type="file" accept=".txt,.md,.markdown,.pdf" style={{ display: "none" }}
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleFileChosen(f); }} />
                    {sourceFileError && <p className="ais-field-error">{sourceFileError}</p>}
                  </div>
                )}

                {/* Format gallery */}
                <section aria-labelledby="ais-format-title">
                  <h3 className="ais-section-title" id="ais-format-title">
                    Video format <small>{formats.length} styles</small>
                  </h3>
                  <div className="ais-formats">
                    {inputMode === "content" && (
                      <button type="button" className="ais-format" aria-pressed={autoFormat}
                        onClick={() => setAutoFormat(true)}
                        title="Let the server pick a format from how long your content is">
                        {autoFormat && <span className="ais-format__check"><Check size={11} strokeWidth={3} /></span>}
                        <span className="ais-format__icon"><Wand2 size={16} /></span>
                        <span className="ais-format__label">Auto</span>
                        <span className="ais-format__desc">Picked when generation starts, based on how long your content is.</span>
                      </button>
                    )}
                    {formats.map((f) => {
                      const selected = f.id === format && !(inputMode === "content" && autoFormat);
                      const look = FORMAT_LOOK[f.id] ?? DEFAULT_LOOK;
                      const Icon = look.icon;
                      return (
                        <button key={f.id} type="button" className="ais-format" aria-pressed={selected}
                          style={{ "--hue": look.hue } as React.CSSProperties}
                          onClick={() => { setFormat(f.id); setAutoFormat(false); }}
                          title={f.description}>
                          {selected && <span className="ais-format__check"><Check size={11} strokeWidth={3} /></span>}
                          <span className="ais-format__icon"><Icon size={16} /></span>
                          <span className="ais-format__label">{f.label}</span>
                          <span className="ais-format__desc">{f.description}</span>
                        </button>
                      );
                    })}
                  </div>
                  {!(inputMode === "content" && autoFormat) && activeFormat?.profile_summary && (
                    <p className="ais-format-profile">
                      voice: {activeFormat.profile_summary.voice} · motion: {activeFormat.profile_summary.motion} · media: {activeFormat.profile_summary.media}
                    </p>
                  )}
                </section>
              </div>

              {/* Direction rail */}
              <aside className="ais-rail" aria-label="Direction">
                <h3 className="ais-rail__title">Direction</h3>

                <div>
                  <div className="ais-field__label">Media</div>
                  <div className="ais-tiles ais-tiles--4" role="group" aria-label="Media">
                    {MEDIA_MODES.map((m) => {
                      const Icon = MEDIA_ICONS[m.id];
                      return (
                        <button key={m.id} type="button" className="ais-tile" aria-pressed={mediaMode === m.id}
                          onClick={() => setMediaMode(m.id)}>
                          <Icon size={16} /> {m.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="ais-field__label">Orientation</div>
                  <div className="ais-tiles ais-tiles--4" role="group" aria-label="Orientation">
                    {([{ id: "" as const, label: "Default" }, ...ORIENTATIONS]).map((o) => (
                      <button key={o.id || "default"} type="button" className="ais-tile" aria-pressed={orientation === o.id}
                        title={o.id ? undefined : "Use the format's own orientation"}
                        onClick={() => setOrientation(o.id)}>
                        <span className={`ais-aspect ais-aspect--${o.id || "default"}`} /> {o.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="ais-field__label" htmlFor="ais-voice">Voice <small>{voices.length ? `${voices.length} voices` : ""}</small></label>
                  <div className="ais-select-row">
                    <select id="ais-voice" className="ais-select" value={voiceId} onChange={(e) => setVoiceId(e.target.value)}>
                      <option value="">Automatic (genre decides)</option>
                      {voiceGroups.map((g) => (
                        <optgroup key={g.label} label={g.label}>
                          {g.voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                        </optgroup>
                      ))}
                    </select>
                    <button type="button" className="ais-play" title={voiceId ? "Preview voice" : "Pick a voice to preview it"}
                      aria-label="Preview voice" onClick={() => void previewSelectedVoice()} disabled={!voiceId || previewingVoice}>
                      {previewingVoice ? <Loader2 size={15} className="spin" /> : <Play size={15} />}
                    </button>
                  </div>
                </div>

                <div>
                  <div className="ais-field__label">Presenter <small>optional</small></div>
                  <div className="ais-presenters" role="group" aria-label="Presenter">
                    {PRESENTERS.map((p) => (
                      <button key={p.id || "none"} type="button" className="ais-avatar" aria-pressed={presenter === p.id}
                        onClick={() => setPresenter(p.id)}>
                        <span className="ais-avatar__face">{p.id ? p.label[0] : <UserRound size={16} style={{ opacity: 0.5 }} />}</span>
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <div className="ais-segment" role="group" aria-label="How much the presenter appears"
                    title={presenter ? "How much the presenter appears" : "Pick a presenter first"}>
                    {PRESENTER_MODES.map((m) => (
                      <button key={m.id} type="button" aria-pressed={presenterMode === m.id} disabled={!presenter}
                        onClick={() => setPresenterMode(m.id)}>
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="ais-field__label">Product photo <small>optional</small></div>
                  {productImageDataUrl ? (
                    <div className="ais-photo">
                      <img src={productImageDataUrl} alt="" />
                      <span>{productImageName}</span>
                      <button type="button" className="ais-icon-btn" onClick={clearProductImage} title="Remove photo" aria-label="Remove photo">
                        <X size={14} />
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="ais-drop" data-drag={photoDrag}
                      onClick={() => productImageInputRef.current?.click()}
                      onDragOver={(e) => { e.preventDefault(); setPhotoDrag(true); }}
                      onDragLeave={() => setPhotoDrag(false)}
                      onDrop={(e) => {
                        e.preventDefault(); setPhotoDrag(false);
                        const f = e.dataTransfer.files?.[0]; if (f) handleProductImageChosen(f);
                      }}>
                      <span className="ais-drop__icon"><ImageIcon size={17} /></span>
                      <span>
                        <span className="ais-drop__title" style={{ display: "block" }}>Upload or drop an image</span>
                        <span className="ais-drop__sub" style={{ display: "block" }}>Used for the reveal/CTA beats instead of stock photos</span>
                      </span>
                    </button>
                  )}
                  <input ref={productImageInputRef} type="file" accept="image/*" style={{ display: "none" }}
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) handleProductImageChosen(f); }} />
                  {productImageError && <p className="ais-field-error">{productImageError}</p>}
                </div>
              </aside>
            </div>
          )}

          {phase === "running" && progress && (
            <div className="ais-running" role="status" aria-live="polite">
              <div className="ais-orb" aria-hidden />
              <div className="ais-running__label">{progress.label}</div>
              <div className="ais-running__detail">{progress.detail || " "}</div>
              <div className="ais-running__topic">
                {inputMode === "topic" ? `“${topic.trim()}”` : sourceFileName || `${sourceWords} words of your content`}
              </div>
              <div className="ais-progress" aria-hidden><div style={{ width: `${pct}%` }} /></div>
              <div className="ais-steps">
                <span>step {progress.step}/{progress.total_steps}</span>
                <span>{pct}%</span>
              </div>
            </div>
          )}

          {phase === "preview" && scene && (
            <div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: 12 }}>
                <span style={{ fontSize: 16, fontWeight: 700 }}>{title}</span>
                <span style={{ fontSize: 12, color: "var(--text-2)", fontFamily: "var(--font-mono)" }}>
                  {beats.length} beats · {totalSec.toFixed(0)}s
                </span>
                {voUrls.length > 0 && (
                  <button type="button" onClick={togglePlay} className="btn btn-outline" style={{ marginLeft: "auto", gap: 6 }}>
                    {playing ? <Square size={13} /> : <Play size={13} />}
                    {playing ? "Stop" : "Play voiceover"}
                  </button>
                )}
              </div>
              <div style={{ display: "flex", gap: 10, overflowX: "auto", paddingBottom: 6 }}>
                {beats.map((b, i) => {
                  const rerolling = rerollingBeat === i;
                  const anyRerolling = rerollingBeat !== null;
                  const iconBtn: React.CSSProperties = {
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 24, height: 24, borderRadius: 6, border: "1px solid var(--border)",
                    background: "var(--surface-0)", color: "var(--text-1)",
                    cursor: anyRerolling ? "default" : "pointer", opacity: anyRerolling ? 0.4 : 1,
                  };
                  return (
                    <div key={i} style={{ flex: "0 0 168px", width: 168 }}>
                      <div style={{ position: "relative", width: 168, height: 94, borderRadius: 7, overflow: "hidden",
                        border: "1px solid var(--border)", background: "var(--surface-2)",
                        display: "flex", alignItems: "center", justifyContent: "center" }}>
                        {rerolling && (
                          <div style={{ position: "absolute", inset: 0, zIndex: 1, display: "flex",
                            alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.45)" }}>
                            <Loader2 size={18} className="spin" style={{ color: "#fff" }} />
                          </div>
                        )}
                        {b.mediaUrl && b.kind === "video" ? (
                          // Paused by default (shows the first frame as a static
                          // thumbnail via preload="metadata") — with 20+ beats,
                          // autoplaying every card's video at once was the actual
                          // cause of the dialog going sluggish (concurrent decode/
                          // compositor load), not React re-renders. Play only the
                          // card actually being looked at.
                          <video
                            src={b.mediaUrl} muted loop playsInline preload="metadata"
                            onMouseEnter={(e) => { void e.currentTarget.play(); }}
                            onMouseLeave={(e) => { e.currentTarget.pause(); e.currentTarget.currentTime = 0; }}
                            style={{ width: "100%", height: "100%", objectFit: "cover" }}
                          />
                        ) : b.mediaUrl ? (
                          <img src={b.mediaUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                        ) : (
                          <span style={{ fontSize: 10, color: "var(--text-2)" }}>no visual</span>
                        )}
                        <span style={{ position: "absolute", left: 5, top: 5, fontSize: 9, fontFamily: "var(--font-mono)",
                          color: "#fff", background: "rgba(0,0,0,0.55)", padding: "1px 5px", borderRadius: 4 }}>{i + 1}</span>
                        {b.kind && (
                          <span style={{ position: "absolute", left: 5, bottom: 5, fontSize: 8.5, fontFamily: "var(--font-mono)",
                            fontWeight: 700, letterSpacing: 0.3, textTransform: "uppercase",
                            color: "#fff", background: "rgba(0,0,0,0.55)", padding: "1px 5px", borderRadius: 4 }}>{b.kind}</span>
                        )}
                        <span style={{ position: "absolute", right: 5, bottom: 5, fontSize: 9, fontFamily: "var(--font-mono)",
                          color: "#fff", background: "rgba(0,0,0,0.55)", padding: "1px 5px", borderRadius: 4 }}>{b.seconds.toFixed(1)}s</span>
                      </div>

                      {typeof b.relevance === "number" && (
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 5 }}>
                          <div style={{ flex: 1, height: 4, borderRadius: 2, background: "var(--surface-0)", overflow: "hidden" }}>
                            <div style={{ height: "100%", width: `${Math.round(Math.min(1, b.relevance) * 100)}%`, borderRadius: 2,
                              background: b.relevance < 0.4 ? "var(--danger, #f0654a)" : "var(--accent)" }} />
                          </div>
                          <span style={{ fontSize: 9, fontFamily: "var(--font-mono)", color: "var(--text-2)" }}>
                            {b.relevance.toFixed(2)}
                          </span>
                        </div>
                      )}

                      <div style={{ fontSize: 11.5, fontWeight: 600, marginTop: 5, lineHeight: 1.25,
                        overflow: "hidden", textOverflow: "ellipsis", display: "-webkit-box",
                        WebkitLineClamp: 2, WebkitBoxOrient: "vertical" as any }}>{b.keyword}</div>

                      <div style={{ display: "flex", gap: 5, marginTop: 6 }}>
                        <button type="button" title="Reroll" disabled={anyRerolling} style={iconBtn}
                          onClick={() => void handleReroll(i)}>
                          <RotateCcw size={12} />
                        </button>
                        {b.kind && (
                          <button
                            type="button"
                            title={b.kind === "video" ? "Convert to image" : "Convert to video"}
                            disabled={anyRerolling}
                            style={iconBtn}
                            onClick={() => void handleReroll(i, b.kind === "video" ? "image" : "video")}
                          >
                            {b.kind === "video" ? <ImageIcon size={12} /> : <Film size={12} />}
                          </button>
                        )}
                        {b.mediaUrl && (
                          <button type="button" title="Reject" disabled={anyRerolling} style={iconBtn}
                            onClick={() => handleReject(i)}>
                            <XCircle size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

        </div>
        </div>

        {/* Footer — pinned, same as the header */}
        <div style={{ flexShrink: 0, display: "flex", gap: 9, justifyContent: "flex-end", padding: "14px 24px", borderTop: "1px solid var(--border)" }}>
          {phase === "running" ? (
            <button type="button" onClick={cancel} className="btn btn-outline">Cancel</button>
          ) : phase === "preview" ? (
            <>
              <button type="button" onClick={reset} className="btn btn-outline" style={{ gap: 6 }}>
                <Trash2 size={14} /> Discard
              </button>
              <button type="button" onClick={doImport} disabled={rerollingBeat !== null} className="btn btn-primary" style={{ gap: 6 }}>
                <Download size={14} /> Import to editor
              </button>
            </>
          ) : (
            <div className="ais-actionbar">
              <div className="ais-summary" aria-label="Current settings">
                <span><Clapperboard size={12} /> {inputMode === "content" && autoFormat ? "Auto format" : activeFormat?.label}</span>
                <span>{MEDIA_MODES.find((m) => m.id === mediaMode)?.label} media</span>
                <span>{orientation ? ORIENTATIONS.find((o) => o.id === orientation)?.label : "Format orientation"}</span>
                {presenter && <span><UserRound size={12} /> {PRESENTERS.find((p) => p.id === presenter)?.label}</span>}
              </div>
              {!canGenerate && (
                <span className="ais-hint">{inputMode === "topic" ? "Describe your idea to start" : "Add some content to start"}</span>
              )}
              <button type="button" onClick={close} className="btn btn-outline">Close</button>
              <button type="button" className="ais-generate" onClick={() => void run()} disabled={!canGenerate}>
                <Sparkles size={15} /> Generate video
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
