"""
presenter.py — plans the character presenter's part in a generated video.

Deterministic (no extra LLM calls): everything comes from metadata the
script already carries — each beat's `scene` type (hook/insight/tension/...),
`emotion`, `energy`/`pace`, archetype, body text and Whisper word timings.

Per beat it decides:
  shot        "presenter" — character-led shot: footage panel + presenter
              "corner"    — presenter inset over text-free footage
              "off"       — footage/text only (the existing look)
  expression  one of the character engine's expressions
  actions     gestures timed to emphasised / key words, de-duplicated
  lipsync     viseme cues from the real VO (lipsync.py)

Writes `scene["cast"]` and `beat["presenter"]`; the editor's scene compiler
(apps/editor/src/persistence/presenter.ts) turns them into character nodes.
With no presenter requested nothing is written and the scene is unchanged.
"""
from __future__ import annotations

import pathlib
import re

from lipsync import beat_lipsync

VARIANTS = ("presenter", "presenter_maya", "presenter_sam", "presenter_jo")
MODES = ("auto", "host", "minimal")

# Archetypes whose content is a headline/body the presenter can SAY instead
# (safe to restage as a presenter shot). Content-bearing layouts (lists,
# comparisons, stats, split screens, product posters) are never replaced.
PRESENTER_OK = {"title_card", "text_over_dimmed", "lower_third", "kinetic_type", "case_study",
                "anaphora_stack", "definition_card", "quote_card", "meta_facts"}
# Text-free footage beats where a small inset presenter covers nothing important.
CORNER_OK = {"broll_montage", "full_bleed_video"}
# Script visual direction (storycraft.py `shot`): beats where the IMAGE is the
# point are never restaged or covered; beats marked "presenter" are preferred.
IMAGE_SHOTS = {"archival", "evidence", "contrast", "then_now", "data", "detail"}

EMOTION_TO_EXPRESSION = {
    "urgent": "focused", "tense": "worried", "hopeful": "happy", "melancholic": "sad",
    "angry": "angry", "cold": "skeptical", "confident": "proud", "anxious": "worried",
    "serious": "focused", "playful": "smug", "amused": "happy", "surprised": "surprised",
}
# Beat type nudges the expression where it carries more meaning than emotion
# — only when the emotion is upbeat/unspecified (a *serious* documentary hook
# must not get an "excited" face).
TYPE_EXPRESSION = {"hook": "excited", "flip": "surprised", "tension": "thinking", "payoff": "happy", "cta": "happy"}
TYPE_OK_EMOTIONS = {"", "urgent", "hopeful", "confident", "playful", "amused", "surprised"}
# Sombre / low-energy beats get small, calm gestures (no waving, no big arms).
SOMBRE_EXPRESSIONS = {"sad", "worried", "hurt"}
CALM_POOL = ["nod", "explain", "present"]
CALM_OK = {"nod", "explain", "present", "think", "count", "shake_head"}

# Gesture pools per beat type, in preference order (rotated to avoid repeats).
TYPE_GESTURES = {
    "hook":    ["open_arms", "wave", "emphasize"],
    "insight": ["explain", "present", "emphasize"],
    "tension": ["think", "shrug", "explain"],
    "truth":   ["emphasize", "explain", "nod"],
    "flip":    ["react", "shrug", "emphasize"],
    "climax":  ["emphasize", "open_arms", "point_forward"],
    "payoff":  ["present", "open_arms", "nod"],
    "cta":     ["point_forward", "open_arms", "wave"],
}
# Lexical cues -> a gesture that literally matches the words.
LEXICAL = [
    (re.compile(r"^(first|second|third|one|two|three|number|step)\b", re.I), "count"),
    (re.compile(r"^(look|here|this|these|see|watch|imagine)\b", re.I), "present"),
    (re.compile(r"^(you|your|you're)\b", re.I), "point_forward"),
    (re.compile(r"^(why|how|what|maybe|perhaps|wonder)\b", re.I), "think"),
    (re.compile(r"^(but|however|yet|actually)\b", re.I), "shrug"),
    (re.compile(r"^(yes|right|exactly|true)\b", re.I), "nod"),
    (re.compile(r"^(no|never|not|wrong)\b", re.I), "shake_head"),
]
GESTURE_LEN = {"wave": 1.8, "think": 2.2, "present": 2.0, "open_arms": 1.7, "explain": 1.7, "emphasize": 1.55,
               "count": 1.3, "point_forward": 1.2, "shrug": 1.05, "nod": 0.85, "shake_head": 0.75, "react": 1.0}


def _energy(beat: dict) -> float:
    e = (beat.get("energy") or "").lower()
    if e in ("high", "mid", "low"):
        return {"high": 1.2, "mid": 1.0, "low": 0.75}[e]
    pace = (beat.get("pace") or "").lower()
    return {"explosive": 1.25, "fast": 1.12, "mid": 1.0, "slow": 0.8}.get(pace, 1.0)


def _expression(beat: dict) -> str:
    t = (beat.get("scene") or beat.get("type") or "").lower()
    emo = (beat.get("emotion") or "").lower()
    if t in TYPE_EXPRESSION and emo in TYPE_OK_EMOTIONS:
        return TYPE_EXPRESSION[t]
    return EMOTION_TO_EXPRESSION.get(emo, "neutral")


def _words(beat: dict) -> list[dict]:
    return [w for w in (beat.get("word_times") or []) if isinstance(w.get("start_s"), (int, float))]


def _plan_gestures(beat: dict, beat_idx: int, last_used: list[str], shot: str, expression: str = "neutral") -> list[dict]:
    """~1 gesture per 2.8 s on key words; never the same gesture twice in a
    beat or back to back across beats, never overlapping, never in the last
    0.2 s. Sombre/low-energy beats use a calm pool and fewer gestures."""
    words = _words(beat)
    dur = (beat.get("duration_ms") or 4000) / 1000.0
    if not words or dur < 1.6:
        return []
    t = (beat.get("scene") or beat.get("type") or "insight").lower()
    calm = expression in SOMBRE_EXPRESSIONS or _energy(beat) < 0.85
    pool = list(CALM_POOL if calm else TYPE_GESTURES.get(t, TYPE_GESTURES["insight"]))
    if beat_idx == 0 and "wave" in pool:
        pool.remove("wave")
        pool.insert(0, "wave")            # the presenter says hello on the very first beat
    emph = {round(w["start_s"], 2) for w in (beat.get("emphasis_times") or []) if isinstance(w.get("start_s"), (int, float))}

    # Candidate moments: emphasised words first, then lexical cues, then the first content word.
    moments: list[tuple[float, str | None]] = []
    for w in words:
        txt = str(w.get("text", "")).strip("*.,!?;:\"'")
        lex = next((g for rx, g in LEXICAL if rx.match(txt)), None)
        if round(w["start_s"], 2) in emph:
            moments.append((w["start_s"], lex))
        elif lex:
            moments.append((w["start_s"], lex))
    # Phrase starts (first word after a pause, plus the opening word) are
    # natural gesture onsets when emphasis/lexical cues are sparse.
    for j, w in enumerate(words):
        if j == 0 or w["start_s"] - words[j - 1]["end_s"] > 0.22:
            moments.append((w["start_s"] + (0.15 if j == 0 else 0.0), None))

    # Fill long stretches with no candidate (continuous speech, no
    # emphasis): add the word start nearest each ~2.8 s slot.
    starts = [w["start_s"] for w in words]
    for slot in [x * 2.8 + 1.2 for x in range(int(dur // 2.8) + 1)]:
        if slot < dur - 1.2 and not any(abs(m[0] - slot) < 1.4 for m in moments):
            moments.append((min(starts, key=lambda st: abs(st - slot)), None))

    # Roughly one gesture per ~2.8 s of speech keeps the presenter alive
    # without flailing; corner insets stay calmer.
    max_g = max(1, min(4, round(dur / 2.8))) if shot != "corner" else (1 if dur < 5 else 2)
    if calm:
        max_g = max(1, max_g - 1)
    out: list[dict] = []
    used: set[str] = set()
    busy_until = -1.0
    # Prefer meaningful moments (emphasis/lexical) over plain phrase starts
    # when both compete for the same window.
    moments.sort(key=lambda m: (m[0], m[1] is None))
    for at, lex in moments:
        if len(out) >= max_g:
            break
        start = max(0.05, at - 0.25)       # gesture peaks land on the word
        if start < busy_until + 0.3:
            continue
        if calm and lex not in CALM_OK:
            lex = None
        if lex and lex not in last_used[-1:] and lex not in used:
            name = lex
        else:
            name = next((g for g in pool if g not in last_used[-2:] and g not in used),
                        next((g for g in pool if g not in used), None))
        if name is None:
            break
        length = GESTURE_LEN.get(name, 1.5)
        if start + length > dur - 0.2:
            start = max(0.05, dur - 0.2 - length)
            if start < busy_until + 0.3:
                continue
        out.append({"name": name, "at": round(start, 2)})
        used.add(name)
        last_used.append(name)
        busy_until = start + length
        if name in pool:
            pool.remove(name)
            pool.append(name)
    return out


# ── Lecture hall (expose.py) ────────────────────────────────────────────────
# On a lecture-hall beat the presenter is part of the set for the whole
# section (shot "stage"); the stage plan's camera framings decide when they
# fill the frame. Gestures follow the plan: a "present" toward the screen
# when a new slide lands while the presenter is in frame, a line-driven
# gesture on presenter close-ups. Expressions change per line.
STAGE_CLOSEUP_POOL = ["emphasize", "lean_in", "shrug", "explain", "point_forward", "nod", "open_arms"]
_ROLE_EXPRESSION = {"cold_open": "smug", "claim": "determined", "evidence": "focused", "escalation": "determined",
                    "return": "smug", "payoff": "smug"}
_NEGATION_RE = re.compile(r"\b(no|not|never|nobody|nothing|didn't|wasn't|isn't|don't|won't)\b", re.I)


def _line_expression(ln: dict, role: str, base: str) -> str:
    say = str(ln.get("say") or "")
    if say.rstrip().endswith("?"):
        return "curious" if ln.get("show") == "presenter" else "skeptical"
    if ln.get("pause") == "beat":
        return "smug"
    if _NEGATION_RE.search(say):
        return "skeptical"
    if ln.get("show") == "presenter":
        return _ROLE_EXPRESSION.get(role, base)
    return base if base not in ("excited", "happy") else _ROLE_EXPRESSION.get(role, "focused")


def plan_stage_performance(beat: dict, last_used: list[str], base_expr: str = "focused") -> tuple[list[dict], list[dict]]:
    """(actions, segments) for a lecture-hall beat, from its stage plan and
    line timings. Never two gestures within 2.2 s, never the same gesture
    twice running; segments carry one expression per line (merged runs)."""
    stage = beat.get("stage") or {}
    lines = beat.get("lines") or []
    times = beat.get("line_times") or []
    dur = (beat.get("duration_ms") or 4000) / 1000.0
    role = str(beat.get("role") or "")
    shots = stage.get("shots") or []

    def framing_at(t_ms: float) -> str:
        return next((s["framing"] for s in shots if s["in"] <= t_ms < s["out"]), "wide")

    moments: list[tuple[float, str]] = []
    for sl in stage.get("slides") or []:
        if sl["in"] > 0 and framing_at(sl["in"] + 1) in ("wide", "medium"):
            moments.append((sl["in"] / 1000.0, "present"))
    for i, ln in enumerate(lines):
        if ln.get("show") != "presenter" or i >= len(times):
            continue
        txt = str(ln.get("say") or "").strip()
        first = re.sub(r"[^A-Za-z']", "", txt.split()[0]) if txt else ""
        lex = next((g for rx, g in LEXICAL if rx.match(first)), None)
        if txt.endswith("?"):
            lex = "shrug"
        moments.append((float(times[i][0]), lex or ""))
    moments.sort()

    actions: list[dict] = []
    busy = -9.0
    pool = list(STAGE_CLOSEUP_POOL)
    for at, name in moments:
        start = max(0.05, at - 0.2)
        if start < busy + 2.2 or start > dur - 0.6:
            continue
        if not name or (actions and actions[-1]["name"] == name) or name in last_used[-1:]:
            name = next((g for g in pool if g not in last_used[-2:] and (not actions or g != actions[-1]["name"])), "nod")
        if name in pool:
            pool.remove(name)
            pool.append(name)
        actions.append({"name": name, "at": round(start, 2)})
        last_used.append(name)
        busy = start + GESTURE_LEN.get(name, 1.5)

    segments: list[dict] = []
    for i, ln in enumerate(lines):
        if i >= len(times):
            break
        a = float(times[i][0]) if i else 0.0
        b = float(times[i + 1][0]) if i + 1 < len(times) else dur
        ex = _line_expression(ln, role, base_expr)
        if segments and segments[-1]["expression"] == ex:
            segments[-1]["end"] = round(b, 3)
        else:
            segments.append({"start": round(a, 3), "end": round(b, 3), "expression": ex})
    return actions, segments


def choose_shots(beats: list[dict], mode: str = "auto") -> list[str]:
    n = len(beats)
    arch = [(b.get("archetype") or "text_over_dimmed") for b in beats]
    shot_dir = [str(b.get("shot") or "") for b in beats]
    ok = [a in PRESENTER_OK and shot_dir[i] not in IMAGE_SHOTS for i, a in enumerate(arch)]
    corner_ok = [a in CORNER_OK and shot_dir[i] not in IMAGE_SHOTS for i, a in enumerate(arch)]
    shots = ["off"] * n
    if n == 0:
        return shots
    if mode == "host":
        for i in range(n):
            shots[i] = "presenter" if ok[i] else ("corner" if corner_ok[i] else "off")
        return _ensure_presenter(shots, arch)
    # Hook: introduce the presenter immediately (or as soon as a beat allows).
    first = next((i for i in range(min(2, n)) if ok[i]), None)
    if first is not None:
        shots[first] = "presenter"
    # Outro: the presenter closes the video.
    last = next((i for i in range(n - 1, max(-1, n - 3), -1) if ok[i]), None)
    if last is not None and last != first:
        shots[last] = "presenter"
    if mode == "minimal":
        return _ensure_presenter(shots, arch)
    target = max(1, round(n * 0.4))
    # Beats the script itself directed as "presenter" are honoured (the
    # prompt caps them at 1-3), never making three presenter beats in a row.
    for i in range(n):
        if shot_dir[i] == "presenter" and ok[i] and shots[i] == "off"                 and not (i >= 2 and shots[i - 1] == shots[i - 2] == "presenter")                 and not (0 < i < n - 1 and shots[i - 1] == shots[i + 1] == "presenter"):
            shots[i] = "presenter"
    # Fill to ~40% presenter shots, spread out (never 3 in a row), and drop
    # corner insets on text-free footage beats between presenter shots.
    while sum(s == "presenter" for s in shots) < target:
        best, best_gap = None, -1
        for i in range(n):
            if shots[i] != "off" or not ok[i]:
                continue
            gap = min((abs(i - j) for j in range(n) if shots[j] == "presenter"), default=n)
            if gap > best_gap:
                best, best_gap = i, gap
        if best is None or best_gap < 2:
            break
        shots[best] = "presenter"
    for i in range(n):
        if shots[i] == "off" and corner_ok[i]:
            prev_p = i > 0 and shots[i - 1] == "presenter"
            shots[i] = "corner" if not prev_p else "off"
    return _ensure_presenter(shots, arch)


def _ensure_presenter(shots: list[str], arch: list[str]) -> list[str]:
    """A requested presenter must appear at least once. If visual direction
    excluded every beat, fall back to the last (else first) beat whose
    composition can host a presenter shot, ignoring the image-first rule."""
    if "presenter" in shots or not shots:
        return shots
    for i in list(range(len(shots) - 1, -1, -1)):
        if arch[i] in PRESENTER_OK:
            shots[i] = "presenter"
            break
    return shots


def apply_presenter(scene: dict, beat_wavs: list[pathlib.Path], variant: str | None, mode: str = "auto") -> dict:
    """Annotate scene (in place) with the presenter plan. variant None/'none' = no-op."""
    if not variant or variant == "none":
        return scene
    if variant not in VARIANTS:
        variant = VARIANTS[0]
    mode = mode if mode in MODES else "auto"
    beats = scene.get("beats") or []
    shots = choose_shots(beats, mode)
    last_used: list[str] = []
    for i, b in enumerate(beats):
        if b.get("archetype") == "lecture_hall":
            wav = beat_wavs[i] if i < len(beat_wavs) else None
            expr = _expression(b)
            actions, segments = plan_stage_performance(b, last_used, expr)
            b["presenter"] = {
                "shot": "stage",
                "expression": segments[0]["expression"] if segments else expr,
                "energy": round(_energy(b), 2),
                "intensity": 1.0,
                "actions": actions,
                "segments": segments,
                "lipsync": beat_lipsync(_words(b), wav),
            }
            continue
        shot = shots[i]
        if shot == "off":
            b["presenter"] = {"shot": "off"}
            continue
        wav = beat_wavs[i] if i < len(beat_wavs) else None
        expr = _expression(b)
        b["presenter"] = {
            "shot": shot,
            "expression": expr,
            "energy": round(_energy(b), 2),
            "intensity": 0.75 if shot == "corner" else 1.0,
            "actions": _plan_gestures(b, i, last_used, shot, expr),
            "lipsync": beat_lipsync(_words(b), wav),
        }
    scene["cast"] = {"presenter": {"variant": variant, "mode": mode}}
    return scene
