"""
expose.py — the Exposé format: short spoken lines staged in a lecture hall.

A format opts in with two flags in its format.yaml (see formats.py):

  narration: lines           — each beat is a SECTION of short `lines[]`
  presentation: lecture_hall — every section is staged in one persistent
                               hall: presenter at a podium, evidence on a
                               projection screen, one-word captions

Everything format-specific lives here, called from the existing pipeline:

  llm.generate_script   prompt_block()      structure menu + facts (one LLM call)
  llm._parse_json       lines_to_text()     lines → beat `text` (any format)
  llm.generate_script   prepare()           archetype, shot clean-up
                        validate_lines()    per-line gates (raises → retry)
                        lint_expose()       format-aware narration lint
  tts.synthesize        (per-line synthesis → beat["line_times"])
  scene_export          stage_layers()      timed screen slides + stage plan
  presenter             (stage gestures from the stage plan)

The stage plan is data on the beat (`stage`): camera framings, screen
slides and captions, all in beat-relative ms. The editor
(apps/editor/src/persistence/lecture-hall.ts) only draws it.

Single voice by design: a cold open's "interruption" is carried by the
script (a quoted claim on the screen, a pause, a hard cut to the presenter),
not by a second TTS voice.
"""
from __future__ import annotations

import re

from storycraft import (BANNED_PHRASES, GENERIC_ENDINGS, STRUCTURES, _content_words, facts_block,
                        rank_structures)

SHOW_KINDS = ("image", "compare", "date", "figure", "quote", "text", "presenter", "hold")
SLIDE_KINDS = ("image", "compare", "date", "figure", "quote", "text")
ROLES = ("cold_open", "claim", "evidence", "escalation", "return", "payoff")
FRAMINGS = ("wide", "medium", "screen", "presenter")

# Narration timing (tts.py uses these for per-line synthesis).
LINE_GAP_S = 0.16          # breath between lines
REVEAL_GAP_S = 0.55        # "pause": "beat" — a held moment after a reveal

FILLER = ("basically", "actually", "literally", "interestingly", "in fact", "it turns out", "you see,",
          "believe it or not", "let me explain", "as you can see", "needless to say")
EXPOSE_BANNED = tuple(BANNED_PHRASES) + ("what happened next", "will shock you", "you won't believe",
                                         "let us examine", "let us look", "let us take a look")

_YEAR_RE = re.compile(r"\b(1[0-9]{3}|20[0-9]{2})s?\b")
_NUM_RE = re.compile(r"\d[\d,.]*\s*%?")


# ─────────────────────────────────────────────────────────────────────────────
# Prompt
# ─────────────────────────────────────────────────────────────────────────────
def prompt_block(topic: str, format_id: str, research_notes: str = "") -> str:
    """Appended to the format's prompt.txt (after str.format): the structure
    menu ranked for this topic, and the factual-grounding rule. The writing
    and SHOW rules live in the format's own prompt."""
    ranked = rank_structures(topic, format_id)
    menu = []
    for n, sid in enumerate(ranked, 1):
        s = STRUCTURES[sid]
        tag = "  ← suggested for this topic" if n == 1 and len(ranked) > 1 else ""
        menu.append(f"  {sid} — {s['label']}: for {s['use']}.{tag}")
        menu += [f"      · {m}" for m in s["movements"]]
    menu_text = "\n".join(menu)
    return f"""

══════════════════════════════════════════════════════════════════════
STRUCTURE — pick ONE that fits the subject and the facts, set it as
narrative.structure, and follow its movements across the sections:
{menu_text}

FACTS
{facts_block(research_notes)}
- Accuracy beats drama. Every date, number and name you put on a slide
  must come from the notes or the topic.
"""


# ─────────────────────────────────────────────────────────────────────────────
# Normalisation (format-agnostic: any beat that carries lines[])
# ─────────────────────────────────────────────────────────────────────────────
def _clean(s) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip()


def lines_to_text(data: dict) -> dict:
    """For every beat with `lines[]`: normalise each line (aliases, show kind,
    era, pause) and derive the beat's spoken `text` from them, so every
    downstream consumer that reads `text` (TTS, gates, lint, captions) keeps
    working. Beats without lines are untouched."""
    for beat in data.get("beats", []) or []:
        raw = beat.get("lines")
        if not isinstance(raw, list):
            continue
        lines = []
        for ln in raw:
            if isinstance(ln, str):
                ln = {"say": ln}
            if not isinstance(ln, dict):
                continue
            say = _clean(ln.get("say") or ln.get("text"))
            if not say:
                continue
            show = _clean(ln.get("show")).lower()
            query = _clean(ln.get("query") or ln.get("visual_query"))
            if show not in SHOW_KINDS:
                show = "image" if query else "hold"
            out = {
                "say": say,
                "show": show,
                "query": query,
                "query_b": _clean(ln.get("query_b")),
                "slide": _clean(ln.get("slide")),
                "label": _clean(ln.get("label")),
                "era": _clean(ln.get("era")).lower() if _clean(ln.get("era")).lower() in ("past", "present") else "",
                "key": _clean(ln.get("key")).strip("*.,!?;:\"'"),
                "pause": "beat" if _clean(ln.get("pause")).lower() in ("beat", "long", "reveal") else "",
            }
            lines.append(out)
        beat["lines"] = lines
        beat["text"] = " ".join(l["say"] for l in lines)
    return data


def _first_number(say: str) -> str:
    m = _YEAR_RE.search(say) or _NUM_RE.search(say)
    return m.group(0).strip() if m else ""


def prepare(data: dict) -> dict:
    """Make a lines-script stageable: every section becomes a `lecture_hall`
    beat (one environment; sections cut, they don't transition), and each
    line's visual instruction is repaired so the stage plan never gets an
    instruction it can't render."""
    beats = data.get("beats", []) or []
    run_presenter = run_hold = 0
    seen_queries: set[str] = set()
    for si, beat in enumerate(beats):
        beat["archetype"] = "lecture_hall"
        beat["transition"] = "cut"
        beat["camera"] = "static"
        beat["pattern_interrupt"] = ""
        role = _clean(beat.get("role")).lower()
        if role not in ROLES:
            role = "cold_open" if si == 0 else ("payoff" if si == len(beats) - 1 else "evidence")
        beat["role"] = role
        kw = _clean(beat.get("keyword")).replace("*", "")
        beat["keyword"] = (kw or role.replace("_", " ")).upper()[:32]
        for li, ln in enumerate(beat.get("lines", [])):
            show = ln["show"]
            q = ln["query"].lower()
            if show in ("image", "compare") and (not q or q in seen_queries):
                # A repeated or missing query would put the same photo up twice
                # (or nothing): keep the current shot instead.
                show = "hold"
            if show == "compare" and not ln["query_b"]:
                show = "image"
            if show in ("date", "figure") and not ln["slide"]:
                ln["slide"] = _first_number(ln["say"])
                if not ln["slide"]:
                    show = "hold"
            if show in ("quote", "text") and not ln["slide"]:
                ln["slide"] = ln["say"].rstrip(".")
            if show == "hold" and li == 0:
                # Each section is its own beat group: a "hold" can't reach back
                # into the previous section's slide, so open on the presenter.
                show = "presenter"
            if show == "presenter" and run_presenter >= 2:
                show = "hold" if li > 0 else "image" if q and q not in seen_queries else "presenter"
            if show == "hold" and run_hold >= 2:
                show = "presenter" if run_presenter < 2 else "hold"
            ln["show"] = show
            if show in ("image", "compare"):
                seen_queries.add(q)
                if ln["query_b"]:
                    seen_queries.add(ln["query_b"].lower())
            run_presenter = run_presenter + 1 if show == "presenter" else 0
            run_hold = run_hold + 1 if show == "hold" else 0
            if ln["key"] and ln["key"].lower() not in ln["say"].lower():
                ln["key"] = ""
    return data


def validate_lines(data: dict, line_words: dict | None = None) -> None:
    """Per-line gates for a lines-format script. Raises ValueError → retry."""
    line_words = line_words or {}
    lo, hi = int(line_words.get("min", 1)), int(line_words.get("max", 12))
    total = 0
    for si, beat in enumerate(data.get("beats", []) or []):
        lines = beat.get("lines")
        if not isinstance(lines, list) or not lines:
            raise ValueError(f"Section {si} has no lines")
        for ln in lines:
            n = len(ln["say"].split())
            if n > hi + 4:
                raise ValueError(f"Section {si} line is {n} words — lines must be {lo}-{hi} words: {ln['say'][:60]!r}")
        total += len(lines)
    if total < 30:
        raise ValueError(f"Only {total} lines — the format needs 60-90 short lines")


# ─────────────────────────────────────────────────────────────────────────────
# Format-aware narration lint
# ─────────────────────────────────────────────────────────────────────────────
_ENDS_SENTENCE = re.compile(r"[.!?…\"”')]$")


def _norm_line(s: str) -> str:
    return re.sub(r"[^a-z0-9 ]", "", s.lower()).strip()


# Example lines from prompt.txt that must not appear in a real script.
PROMPT_ECHOES = frozenset(_norm_line(s) for s in (
    "Lovely.", "May I?", "The store of tomorrow.", "Built around you.", "Your keyboard.",
    "Designed for speed.", "Nobody asked the typists.", "The keyboard got slower on purpose.",
))


def _all_lines(beats: list[dict]) -> list[tuple[int, dict]]:
    return [(si, ln) for si, b in enumerate(beats) for ln in (b.get("lines") or [])]


def lint_expose(beats: list[dict], research_notes: str = "", topic: str = "") -> dict:
    """Narration checks for the Exposé style. Short lines, "you", direct
    questions and recap anaphora are FEATURES here; what is checked instead:
    banned signposting and filler, broken sentences, purposeless repetition,
    over-long lines, too many questions, figures missing from the sources,
    confusing chronology, and an ending that never returns to the opening.
    Same return shape as storycraft.lint_narration."""
    issues: list[str] = []
    lines = _all_lines(beats)
    says = [ln["say"] for _, ln in lines]
    joined = " ".join(says).lower()
    n = len(says)
    if n == 0:
        return {"issues": [], "severe": False, "stats": {"lines": 0}}

    banned = sorted({p for p in EXPOSE_BANNED if p in joined})
    if banned:
        issues.append("banned phrases: " + ", ".join(banned))
    filler = sorted({p for p in FILLER if re.search(r"\b" + re.escape(p.rstrip(",")) + r"\b", joined)})
    if filler:
        issues.append("filler: " + ", ".join(filler))

    # A sentence split across lines: a line with no closing punctuation
    # followed by one that starts in lower case.
    broken = [says[i] for i in range(n - 1)
              if not _ENDS_SENTENCE.search(says[i].rstrip()) and says[i + 1][:1].islower()]
    if broken:
        issues.append(f"{len(broken)} sentence(s) split across lines (e.g. {broken[0]!r})")

    long_lines = [s for s in says if len(s.split()) > 12]
    if long_lines:
        issues.append(f"{len(long_lines)} line(s) longer than 12 words")
    words = [len(s.split()) for s in says]
    avg = sum(words) / n
    if avg > 7.5:
        issues.append(f"lines average {avg:.1f} words — the format wants 2-6")

    questions = sum(s.count("?") for s in says)
    if questions > 3:
        issues.append(f"{questions} questions (max 3)")

    # Repetition: the same line twice is only allowed as a callback in the
    # last two sections (return / payoff).
    last_sections = {len(beats) - 1, len(beats) - 2}
    seen: dict[str, int] = {}
    dupes = []
    for si, ln in lines:
        key = re.sub(r"[^a-z0-9 ]", "", ln["say"].lower()).strip()
        if len(key.split()) < 3:
            continue
        if key in seen and si not in last_sections:
            dupes.append(ln["say"])
        seen.setdefault(key, si)
    if dupes:
        issues.append(f"repeated line(s) outside the payoff: {dupes[0]!r}")

    # Figures on screen or in the narration that the sources don't contain.
    unsupported: list[str] = []
    if research_notes.strip():
        src = (research_notes + " " + topic).lower().replace(",", "")
        for s in says:
            for m in _YEAR_RE.finditer(s):
                if m.group(1) not in src:
                    unsupported.append(m.group(0))
            for m in re.finditer(r"\b\d[\d,.]*\s*(%|percent)", s):
                num = m.group(0).split()[0].rstrip("%").replace(",", "")
                if num not in src:
                    unsupported.append(m.group(0))
        if unsupported:
            issues.append("figures not in the source notes: " + ", ".join(sorted(set(unsupported))[:6]))

    # Chronology: years in the evidence sections should not jump backwards
    # more than once (a single flashback is a device; zig-zagging confuses).
    years = []
    for si, ln in lines:
        if 0 < si < len(beats) - 2:
            years += [int(m.group(1)) for m in _YEAR_RE.finditer(ln["say"] + " " + ln.get("slide", ""))]
    backwards = sum(1 for a, b in zip(years, years[1:]) if b < a)
    if backwards > 1:
        issues.append(f"chronology jumps backwards {backwards} times")

    # Payoff: the last two sections should return to the opening's words.
    opening = _content_words(" ".join(ln["say"] for si, ln in lines if si == 0))
    ending = _content_words(" ".join(ln["say"] for si, ln in lines if si >= len(beats) - 2))
    returns = bool(opening & ending)
    if len(beats) >= 3 and not returns:
        issues.append("the ending never returns to the opening")
    last = says[-1].lower()
    generic = [p for p in GENERIC_ENDINGS if p in last]
    if generic:
        issues.append("stock closing line: " + ", ".join(generic))

    # Lines lifted from the prompt's own examples (small models copy them).
    echoes = sorted({s for s in says if _norm_line(s) in PROMPT_ECHOES})
    if echoes:
        issues.append("lines copied from the prompt: " + ", ".join(repr(e) for e in echoes[:3]))

    shows = [ln.get("show") for _, ln in lines]
    presenter_share = shows.count("presenter") / n
    slides = sum(1 for s in shows if s in SLIDE_KINDS)

    severe = bool(banned or len(broken) > 2 or questions > 5 or len(dupes) > 1 or generic
                  or len(set(unsupported)) >= 3 or (len(beats) >= 3 and not returns))
    return {
        "issues": issues,
        "severe": severe,
        "stats": {
            "lines": n, "avg_words": round(avg, 1), "questions": questions, "broken": len(broken),
            "slides": slides, "presenter_share": round(presenter_share, 2), "returns_to_opening": returns,
            "unsupported": sorted(set(unsupported)), "banned": banned,
        },
    }


# ─────────────────────────────────────────────────────────────────────────────
# Stage plan (scene_export): timed screen slides, camera framings, captions
# ─────────────────────────────────────────────────────────────────────────────
MIN_SHOT_MS = 900          # shorter visual changes merge into the previous shot
LONG_SHOT_MS = 4600        # a longer shot is split into framings of at most this length


def _line_windows(contract: dict) -> list[tuple[int, int]]:
    """Each line's [start, end) in beat-relative ms: from TTS line_times when
    present, else proportional to word count across the beat."""
    lines = contract.get("lines") or []
    dur = int(contract.get("duration_ms") or 4000)
    lt = contract.get("line_times") or []
    if len(lt) == len(lines) and lines:
        starts = [int(round(float(a) * 1000)) for a, _ in lt]
    else:
        counts = [max(1, len(l["say"].split())) for l in lines] or [1]
        total = sum(counts)
        acc, starts = 0, []
        for c in counts:
            starts.append(int(dur * acc / total))
            acc += c
    starts[0] = 0 if starts else 0
    ends = starts[1:] + [dur]
    return list(zip(starts, ends))


def _norm(w: str) -> str:
    return re.sub(r"[^a-z0-9%]", "", (w or "").lower())


def _caption_word(ln: dict) -> str:
    """The one word worth flashing: the script's `key`, else a year/number,
    else a capitalised name (not sentence-initial), else the longest content
    word."""
    if ln.get("key"):
        return ln["key"]
    say = ln["say"]
    m = _YEAR_RE.search(say) or re.search(r"\d[\d,.]*%?", say)
    if m:
        return m.group(0)
    toks = re.findall(r"[A-Za-z][A-Za-z'’-]*", say)
    names = [t for i, t in enumerate(toks) if i > 0 and t[0].isupper()]
    if names:
        return names[0]
    content = [t for t in toks if t.lower() in _content_words(t)]
    return max(content or toks or [say.split()[0]], key=len)


def _word_time(word: str, words: list[dict], lo_ms: int, hi_ms: int) -> int | None:
    target = _norm(word)
    for w in words:
        s = w.get("start_s")
        if not isinstance(s, (int, float)):
            continue
        ms = int(s * 1000)
        if lo_ms - 150 <= ms < hi_ms and _norm(str(w.get("text"))) == target:
            return ms
    return None


def plan_stage(contract: dict) -> dict:
    """The stage plan for one section, beat-relative ms:

      slides   [{kind, in, out, query?, query_b?, text?, label?}]  screen content
      shots    [{framing, in, out}]                                 camera framings
      captions [{text, in, out, kind}]                              one-word captions
      title    section title shown on the idle screen

    Slides persist across presenter cutaways (the screen keeps its content);
    shots tile the whole beat."""
    lines = contract.get("lines") or []
    dur = int(contract.get("duration_ms") or 4000)
    windows = _line_windows(contract)
    words = contract.get("word_times") or []

    # 1. Visual segments: a non-hold line starts one; hold extends it.
    segs: list[dict] = []
    for ln, (a, b) in zip(lines, windows):
        show = ln.get("show", "hold")
        if show == "hold" and segs:
            segs[-1]["out"] = b
            continue
        segs.append({"show": show if show != "hold" else "presenter", "in": a, "out": b, "line": ln})
    # Merge flickers: a visual change shorter than MIN_SHOT_MS joins the
    # previous segment (its slide is dropped, the shot continues).
    merged: list[dict] = []
    for s in segs:
        if merged and s["out"] - s["in"] < MIN_SHOT_MS:
            merged[-1]["out"] = s["out"]
            continue
        merged.append(s)
    segs = merged
    if segs:
        segs[0]["in"] = 0
        segs[-1]["out"] = dur

    # 2. Slides: each slide segment holds the screen until the next slide.
    slides: list[dict] = []
    for s in segs:
        if s["show"] not in SLIDE_KINDS:
            continue
        ln = s["line"]
        sl = {"kind": s["show"], "in": s["in"]}
        if s["show"] in ("image", "compare"):
            sl["query"] = ln["query"]
            if s["show"] == "compare":
                sl["query_b"] = ln["query_b"]
        else:
            sl["text"] = ln["slide"]
            if ln.get("label"):
                sl["label"] = ln["label"]
        if slides:
            slides[-1]["out"] = s["in"]
        slides.append(sl)
    if slides:
        slides[-1]["out"] = dur
    # A spoken date is short ("1916." ≈ 0.6 s): shown alone it flashes by.
    # When a photo follows, the photo takes over the date's slot and carries
    # the date as a stamp for its whole time on screen.
    stamped: list[dict] = []
    for sl in slides:
        prev = stamped[-1] if stamped else None
        if (prev and prev["kind"] == "date" and prev["out"] - prev["in"] < 1500
                and sl["kind"] in ("image", "compare") and prev["out"] == sl["in"]):
            sl["stamp"] = prev["text"]
            sl["in"] = prev["in"]
            stamped[-1] = sl
            continue
        stamped.append(sl)
    slides = stamped

    # 3. Camera framings: establish wide, slides alternate screen/wide,
    #    presenter lines cut to the presenter; never the same framing three
    #    times running; long shots change framing halfway.
    shots: list[dict] = []
    for i, s in enumerate(segs):
        if s["show"] == "presenter":
            fr = "presenter"
        elif i == 0:
            fr = "wide"
        elif s["show"] in ("image", "compare"):
            fr = "screen"
        else:
            fr = "wide"
        if len(shots) >= 2 and shots[-1]["framing"] == shots[-2]["framing"] == fr:
            fr = "medium" if fr != "medium" else "wide"
        if shots and shots[-1]["framing"] == fr and fr != "presenter":
            fr = "medium" if fr != "medium" else ("wide" if s["show"] != "presenter" else fr)
        a, b = s["in"], s["out"]
        # A long shot changes framing every LONG_SHOT_MS or so, alternating
        # with a neighbouring framing so each cut stays motivated.
        pieces = max(1, -(-(b - a) // LONG_SHOT_MS))
        alt = {"screen": "wide", "wide": "medium", "medium": "screen", "presenter": "medium"}[fr]
        for k in range(pieces):
            shots.append({"framing": fr if k % 2 == 0 else alt,
                          "in": a + (b - a) * k // pieces, "out": a + (b - a) * (k + 1) // pieces})

    # 4. Captions: one word per line, at the moment it is spoken.
    captions: list[dict] = []
    for ln, (a, b) in zip(lines, windows):
        word = _caption_word(ln)
        if not word:
            continue
        if ln.get("show") in ("date", "figure", "text") and _norm(word) in _norm(ln.get("slide", "")):
            # The screen already shows it big: a caption would just echo it.
            continue
        at = _word_time(word.split()[0], words, a, b)
        start = at if at is not None else a + 60
        kind = "number" if re.search(r"\d", word) else "word"
        captions.append({"text": word.upper(), "in": max(0, start), "out": min(b + 250, start + 1600), "kind": kind})
    for c, nxt in zip(captions, captions[1:]):
        c["out"] = max(c["in"] + 350, min(c["out"], nxt["in"]))
    if captions:
        captions[-1]["out"] = min(captions[-1]["out"], dur)

    return {"slides": slides, "shots": shots, "captions": captions,
            "title": str(contract.get("keyword") or "").replace("*", "").strip()}


def stage_layers(contract: dict) -> list[dict]:
    """scene_export synthesizer for `lecture_hall`. Writes the stage plan to
    contract["stage"] and returns the layers that need stock resolution —
    one background layer per photo, `slot: "screen"` (or screen_left/
    screen_right for a comparison), timed to its slide. Screen photos are
    requested landscape whatever the video's orientation: the screen is wide
    in both compositions."""
    plan = plan_stage(contract)
    contract["stage"] = plan
    layers: list[dict] = []
    for idx, sl in enumerate(plan["slides"]):
        if sl["kind"] == "image":
            layers.append({"role": "background", "slot": "screen", "slide": idx, "fit": "cover",
                           "source": {"query": sl["query"], "orientation": "landscape"},
                           "in": sl["in"], "out": sl["out"]})
        elif sl["kind"] == "compare":
            for slot, q in (("screen_left", sl["query"]), ("screen_right", sl["query_b"])):
                layers.append({"role": "background", "slot": slot, "slide": idx, "fit": "cover",
                               "source": {"query": q, "orientation": "portrait"},
                               "in": sl["in"], "out": sl["out"]})
    return layers


def reconcile(contract: dict) -> None:
    """After stock resolution: copy each photo slide's resolved asset onto
    the slide, and repair slides whose search found nothing — a failed photo
    extends the previous slide (or falls back to the idle title screen); a
    comparison missing one side becomes a single photo. The editor draws
    `stage.slides` only, so this is the single source of truth for what the
    screen shows."""
    plan = contract.get("stage") or {}
    slides = plan.get("slides") or []
    by_slide: dict[int, dict[str, str]] = {}
    for layer in contract.get("layers") or []:
        idx = layer.get("slide")
        if isinstance(idx, int) and layer.get("asset_id"):
            by_slide.setdefault(idx, {})[layer.get("slot") or "screen"] = layer["asset_id"]
    kept: list[dict] = []
    for idx, sl in enumerate(slides):
        got = by_slide.get(idx, {})
        if sl["kind"] == "image":
            if got.get("screen"):
                sl["asset_id"] = got["screen"]
            else:
                sl = None
        elif sl["kind"] == "compare":
            a, b = got.get("screen_left"), got.get("screen_right")
            if a and b:
                sl["asset_id"], sl["asset_id_b"] = a, b
            elif a or b:
                sl["kind"], sl["asset_id"] = "image", a or b
                sl.pop("query_b", None)
            else:
                sl = None
        if sl is None:
            if kept:
                kept[-1]["out"] = slides[idx]["out"]
            continue
        if kept and kept[-1]["out"] < sl["in"]:
            kept[-1]["out"] = sl["in"]
        kept.append(sl)
    plan["slides"] = kept
