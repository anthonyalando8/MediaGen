// apps/editor/src/persistence/text/scene-types.ts
//
// The scene.json shapes the text pipeline reads. These are LIFTED from
// scene-import.ts so the text/ modules and the compiler share one definition
// instead of duplicating it. During integration, delete the duplicated
// interfaces from scene-import.ts and import them from here.
//
// `items` / `attribution` / `term` on SceneLayer are ADDITIVE (P3) — they are
// only read by the new representations (numbered-list, chat-bubbles,
// definition-card, comparison-labels). Every existing scene omits them and is
// unaffected.

export interface SceneWordTime {
  text: string;
  start_s: number;
  end_s: number;
  tier?: number;
}

export interface SceneLayerSource {
  query?: string;
  kind?: "image" | "video";
}

/** A structured item for list/dialogue/comparison representations (P3). */
export interface SceneTextItem {
  text: string;
  label?: string;    // numbered-list marker override, stat label, etc.
  speaker?: string;  // chat-bubbles / dialogue
  side?: "a" | "b";  // comparison / before-after / pros-cons
}

export interface SceneLayer {
  role: "background" | "foreground" | "scrim" | "text" | "shape" | "icon" | "overlay" | "lower_third";
  source?: SceneLayerSource;
  fit?: "cover" | "contain" | "fill";
  slot?: "left" | "right" | "top" | "bottom" | "pip";
  shape?: string;
  opacity?: number;
  text?: string;
  reveal?: string;
  size?: "hero" | "normal";
  anchor_y?: number;
  asset_id?: string;
  kind?: "image" | "video";
  in: number;
  out: number | null;
  /** Existing scene/3.0 motion hint emitted by scene_export. It remains a
   * deliberately small contract: the compiler owns exact keyframes. */
  animation?: { camera?: string; motion?: string; intentional_hold?: boolean };

  // ── P3 additive: structured text ─────────────────────────────────────
  items?: SceneTextItem[];   // numbered-list, chat-bubbles, comparison
  attribution?: string;      // pull-quote / testimonial / tweet
  term?: string;             // definition-card headword (falls back to keyword)
}

export interface SceneVisual {
  asset_id?: string;
  kind?: "image" | "video";
  role?: string;
  fit?: "cover" | "contain" | "fill";
  opacity?: number;
  relevance?: number;
  query?: string;
  alternatives?: string[];
}

export interface SceneBeat {
  id?: string;
  hud_tag?: string;
  keyword?: string;
  body?: string;
  duration_ms?: number;
  accent_override?: string | null;
  layout?: string;
  word_times?: SceneWordTime[];
  emphasis_times?: SceneWordTime[];
  visual?: SceneVisual;
  audio?: { asset_id?: string };
  transition?: string;
  entry_vector?: { x: number; y: number; scale: number };
  camera?: string;
  background?: string;
  pattern_interrupt?: string | null;
  /** Off-grid layout override: "" | crop-low | tilt | corner | sparse — see
   * prompts/formats/*\/prompt.txt's COMPOSITION section. At most one
   * non-empty value per script by prompt convention. Consumed in
   * scene-import.ts's buildBeatGroup (the default text_over_dimmed
   * archetype); not yet read by the scene/3.0 layer compiler. */
  composition?: string | null;
  intensity?: number;
  archetype?: string;
  layers?: SceneLayer[];

  // ── P2 additive: the text-representation selection axis ───────────────
  // Independent of `archetype` (composition). Absent → the selector falls
  // back to the exact legacy archetype/reveal mapping (parity).
  text_intent?: string;

  // ── P4 additive: read off a real reference (accent-headline / editorial-lede) ──
  // Both optional; only read by those two representations. Every existing
  // beat omits them and is unaffected.
  accent_span?: string;   // substring of `keyword` to tint with palette.accent
  kicker?: string;        // small tracked eyebrow above the headline
  /** Explicit exception for a deliberately motionless rhetorical pause. */
  intentional_hold?: boolean;
  /** Character presenter staging for this beat (only read when the scene has
   * a `cast`) — see ../presenter.ts and apps/python/src/presenter.py. */
  presenter?: import("../presenter").ScenePresenter;
  /** Exposé sections (archetype "lecture_hall", apps/python/src/expose.py):
   * the stage plan — camera framings, screen slides, one-word captions, all
   * in beat-relative ms — drawn by ../lecture-hall.ts. */
  stage?: import("../lecture-hall").StagePlan;
  /** The section's spoken lines and their [start_s, end_s] in the beat VO. */
  lines?: { say: string; show?: string; [k: string]: unknown }[];
  line_times?: [number, number][];
  role?: string;
}
