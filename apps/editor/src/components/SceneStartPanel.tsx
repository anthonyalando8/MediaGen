// apps/editor/src/components/SceneStartPanel.tsx
//
// Project-start launcher, shown over the viewport ONLY while the active
// composition has no user layers (a fresh/blank project). Three ways in:
// Generate with AI (openAIScene), Import a scene (scene.json / .seabytes),
// or a blank canvas (dismiss). The same actions live permanently under File.
//
// Two presentations:
//   • welcome  — first visit on this browser: a centred card with three
//                illustrated options. Choosing any of them (or closing it)
//                records that the welcome was seen.
//   • launcher — every later empty project: a compact bar at the bottom of
//                the canvas that doesn't cover the workspace, with a link
//                back to the full welcome.
//
// The panel returns null the moment the project has any user-authored node,
// or after "blank canvas" (session dismiss; New Project resets the flag).
// Pointer-through except on the card/bar, so it never blocks canvas tools.

import { useCallback, useEffect, useState } from "react";
import { FilePlus2, FileJson, HelpCircle, Sparkles, Upload, X } from "lucide-react";
import { useEditorStore, useEditorStoreApi } from "../store/context";
import { activeComp } from "../store/selectors";
import { openAIScene } from "../store/ai-scene-handle";
import { pickSceneFile, readSceneFile, SceneFileError } from "../persistence/scene-import";

const SEEN_KEY = "seabytes:start-welcome-seen";

function welcomeSeen(): boolean {
  try { return localStorage.getItem(SEEN_KEY) === "1"; } catch { return false; }
}
function markWelcomeSeen(): void {
  try { localStorage.setItem(SEEN_KEY, "1"); } catch { /* private mode: show the welcome again next time */ }
}

export function SceneStartPanel() {
  const store = useEditorStoreApi();
  // Re-renders when the root layer count crosses 0↔1 — cheap and exact.
  const isEmpty = useEditorStore((s) => activeComp(s).root.length === 0);
  const dismissed = useEditorStore((s) => s.startPanelDismissed ?? false);
  if (!isEmpty || dismissed) return null;

  return <SceneStartPanelInner store={store} />;
}

function SceneStartPanelInner({ store }: { store: ReturnType<typeof useEditorStoreApi> }) {
  const [mode, setMode] = useState<"welcome" | "launcher">(() => (welcomeSeen() ? "launcher" : "welcome"));

  const dismiss = useCallback(() => {
    // Soft-dismiss for this session (start blank); reappears on New Project,
    // which resets the flag. Guarded so it's a no-op if the store predates it.
    markWelcomeSeen();
    store.getState().setStartPanelDismissed?.(true);
  }, [store]);

  const generate = useCallback(() => { markWelcomeSeen(); openAIScene(); }, []);

  const importScene = useCallback(async () => {
    markWelcomeSeen();
    const file = await pickSceneFile();
    if (!file) return;
    try {
      const project = await readSceneFile(file);
      store.getState().loadProjectDocument(project);
    } catch (e) {
      window.alert(e instanceof SceneFileError ? e.message : `Could not import scene: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [store]);

  // Esc on the full welcome = "not now": collapse to the launcher.
  useEffect(() => {
    if (mode !== "welcome") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { markWelcomeSeen(); setMode("launcher"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode]);

  if (mode === "launcher") {
    return (
      <div className="scene-launcher" role="toolbar" aria-label="Start a project">
        <span className="scene-launcher__label">Empty project</span>
        <button type="button" className="scene-launcher__btn scene-launcher__btn--primary" onClick={generate}>
          <Sparkles size={14} /> Generate with AI
        </button>
        <button type="button" className="scene-launcher__btn" onClick={() => void importScene()}>
          <Upload size={14} /> Import scene
        </button>
        <button type="button" className="scene-launcher__btn" onClick={dismiss}>
          <FilePlus2 size={14} /> Blank canvas
        </button>
        <span className="scene-launcher__sep" />
        <button type="button" className="scene-launcher__icon" onClick={() => setMode("welcome")}
          title="Show the welcome guide" aria-label="Show the welcome guide">
          <HelpCircle size={15} />
        </button>
        <button type="button" className="scene-launcher__icon" onClick={dismiss}
          title="Hide (start blank)" aria-label="Hide and start blank">
          <X size={15} />
        </button>
      </div>
    );
  }

  return (
    <div className="scene-start-overlay">
      <div className="scene-start-card" role="dialog" aria-labelledby="scene-start-title">
        <button type="button" onClick={() => { markWelcomeSeen(); setMode("launcher"); }}
          aria-label="Close welcome" title="Close (Esc)" className="scene-start-card__close">
          <X size={15} />
        </button>

        <div className="scene-start-card__eyebrow"><span className="scene-start-card__dot" /> SeaBytes Studio</div>
        <h2 className="scene-start-card__heading" id="scene-start-title">How do you want to start?</h2>
        <p className="scene-start-card__sub">Every option gives you a fully editable timeline. You can switch approach any time from the File menu.</p>

        <div className="scene-start-card__options">
          <button type="button" onClick={generate} className="scene-start-option scene-start-option--primary">
            <span className="scene-start-art scene-start-art--ai" aria-hidden>
              <span className="ssa-prompt"><Sparkles size={11} /> <i /></span>
              <span className="ssa-frames"><i /><i /><i /><i /></span>
              <span className="ssa-wave">{Array.from({ length: 18 }, (_, k) => <i key={k} style={{ height: `${30 + ((k * 37) % 60)}%` }} />)}</span>
            </span>
            <span className="scene-start-option__label"><Sparkles size={15} /> Generate with AI</span>
            <span className="scene-start-option__desc">Describe a topic or paste your content. Get a complete scene with script, voiceover and visuals, ready to edit.</span>
            <span className="scene-start-option__cta">Recommended</span>
          </button>

          <button type="button" onClick={() => void importScene()} className="scene-start-option">
            <span className="scene-start-art scene-start-art--import" aria-hidden>
              <span className="ssa-file"><FileJson size={22} /><i /><i /><i /></span>
              <span className="ssa-arrow" />
              <span className="ssa-tracks"><i /><i /><i /></span>
            </span>
            <span className="scene-start-option__label"><Upload size={15} /> Import a scene</span>
            <span className="scene-start-option__desc">Open an existing scene.json or .seabytes file and continue where it left off.</span>
          </button>

          <button type="button" onClick={dismiss} className="scene-start-option">
            <span className="scene-start-art scene-start-art--blank" aria-hidden>
              <span className="ssa-canvas"><i /></span>
            </span>
            <span className="scene-start-option__label"><FilePlus2 size={15} /> Blank canvas</span>
            <span className="scene-start-option__desc">Start from an empty composition and build it yourself: layers, media, text and audio.</span>
          </button>
        </div>
      </div>
    </div>
  );
}
