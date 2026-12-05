"""
storycraft.py — narrative structure, writing craft and visual direction for
script generation.

Why this exists (see docs/architecture/watchability.md): every format prompt
spent most of its words on JSON/motion fields and described ONE fixed arc, the
LLM was given nothing but the topic string, and the visual planner chose each
beat's look from its rhetorical `type` alone. Videos came out as "fact, image,
fact, image" in the same rhythm whatever the subject.

This module adds, inside the SAME single LLM call:

  * a shortlist of narrative structures suited to the format, ranked by cheap
    topic signals, from which the model picks one and declares it;
  * craft rules that override the prompts' opening/ending habits (rhetorical
    questions, "did you know", restating the hook);
  * factual grounding: source notes from research.py when available, or an
    explicit "don't invent precise specifics" instruction when not;
  * per-beat visual direction — `shot` (the visual PURPOSE of the beat),
    `era`, and `visual_query_b` for beats that genuinely show two things —
    which `direct_visuals` (llm.py) turns into composition choices.

`lint_narration` is a deterministic post-check used for retry decisions and
for the generation manifest. Nothing here calls a network or an LLM.
"""
from __future__ import annotations

import re
from collections import Counter

# ─────────────────────────────────────────────────────────────────────────────
# Narrative structures
# ─────────────────────────────────────────────────────────────────────────────
STRUCTURES: dict[str, dict] = {
    "chronological": {
        "label": "Chronological",
        "use": "events that unfold over time — a biography, a disaster, an invention",
        "movements": [
            "open on the first moment where something is at stake (not on background)",
            "each beat moves time forward and raises the stakes or changes the situation",
            "the turn: the moment everything changed",
            "aftermath: what it led to, ending on a consequence the viewer did not expect at the start",
        ],
    },
    "present_to_past": {
        "label": "Present to past",
        "use": "something that exists or is known today whose origin is surprising",
        "movements": [
            "open in the present on a concrete, slightly puzzling image or fact",
            "cut back in time to where it began (say when — a year, a decade, a person)",
            "reveal the circumstances step by step, planting one detail that matters later",
            "the turn: the decision, accident or discovery that set things in motion",
            "return to the present — the opening image now means something new",
        ],
    },
    "mystery": {
        "label": "Mystery / curiosity",
        "use": "a 'why' or 'how' with a non-obvious answer",
        "movements": [
            "open on the odd fact or the unanswered question, stated concretely",
            "rule out the obvious explanation",
            "reveal the clues in an order that narrows the answer",
            "the turn: the actual explanation, as clearly as possible",
            "what that explanation changes or connects to — the payoff",
        ],
    },
    "problem_resolution": {
        "label": "Problem and resolution",
        "use": "a relatable problem, a habit, a product, a how-to",
        "movements": [
            "open on a specific, recognisable moment of the problem (a scene, not a statistic)",
            "show the cost — what it actually does over time",
            "why the usual fix fails",
            "the turn: what works, shown concretely",
            "the changed picture — the same moment as the opening, resolved",
        ],
    },
    "documentary": {
        "label": "Documentary",
        "use": "a place, phenomenon, discovery or issue with context and consequences",
        "movements": [
            "cold open on one specific scene or finding",
            "context: what led here",
            "the developments, each caused by the last",
            "complication: what doesn't fit or what it cost",
            "where things stand now, and what it means",
        ],
    },
    "investigative": {
        "label": "Investigative",
        "use": "a claim, myth, legend or contested story",
        "movements": [
            "open on the claim as people tell it",
            "the evidence for it",
            "the evidence that does not fit",
            "the turn: what the record actually supports",
            "why the popular version survived, or what it hides",
        ],
    },
    "countdown": {
        "label": "Countdown",
        "use": "ranked lists and collections of facts",
        "movements": [
            "open with the single most surprising detail as a teaser (without its number)",
            "each item: the fact, then the one detail that makes it stick",
            "items escalate — each one more surprising or consequential than the last",
            "link items with cause, contrast or callback, not with 'next up'",
            "the top item pays off the teaser; close on what the items add up to",
        ],
    },
    # ── Exposé structures (prompts/formats/expose) ─────────────────────────
    "chronological_expose": {
        "label": "Chronological exposé",
        "use": "a history with a hidden mechanism behind something familiar",
        "movements": [
            "cold open: the familiar claim as the world presents it, then the cut-in",
            "the central claim the video will test, in one short line",
            "evidence in date order: each step a date, a person, one concrete detail",
            "escalation: how the steps connect into one mechanism",
            "return: hold the opening claim up against the evidence",
            "payoff: a recap or reversal that makes the viewer re-see the opening",
        ],
    },
    "consumer_expose": {
        "label": "Consumer exposé",
        "use": "an everyday product, place or habit that was designed around the viewer",
        "movements": [
            "cold open: the everyday moment as it is sold to you",
            "the claim: you think you choose; who actually designed this",
            "each mechanism: who built it, when, and the one detail that proves it",
            "escalation: the mechanisms working together",
            "return: walk the viewer back through what they did, step by step",
            "payoff: the question or reversal the recap earns",
        ],
    },
    "institutional": {
        "label": "Institutional investigation",
        "use": "an institution, system, platform or technology and what it really does",
        "movements": [
            "cold open: the official purpose, in its own words",
            "the claim: what the record shows instead",
            "evidence: decisions, dates and numbers from the record",
            "escalation: the incentive that explains the evidence",
            "return: the official purpose re-read in that light",
            "payoff: who benefits, who pays, what to watch for",
        ],
    },
}

# Which structures each format may use, in default preference order.
FORMAT_STRUCTURES: dict[str, list[str]] = {
    "calm_narrative": ["present_to_past", "chronological", "mystery"],
    "documentary": ["documentary", "investigative", "present_to_past", "chronological"],
    "explainer_1min": ["mystery", "present_to_past", "problem_resolution"],
    "explainer_5min": ["mystery", "documentary", "investigative", "problem_resolution"],
    "shortform_tiktok": ["mystery", "problem_resolution", "present_to_past", "investigative"],
    "listicle": ["countdown"],
    "listicle_top5": ["countdown"],
    "howto_steps": ["problem_resolution"],
    "ad_commercial": ["problem_resolution"],
    "expose": ["chronological_expose", "consumer_expose", "institutional", "investigative", "present_to_past"],
}
DEFAULT_STRUCTURES = ["mystery", "present_to_past", "problem_resolution", "chronological"]

_SIGNALS: list[tuple[re.Pattern, str]] = [
    # Exposé structures first: only the expose format allows them, and there
    # they should outrank the generic present_to_past on the same "history"
    # signal. Other formats never see them (scores only cover allowed ids).
    (re.compile(r"\b(store|shop|shopping|supermarket|mall|buy|buying|price|brand|menu|casino|fast food|restaurant|spend|spending|packag\w*)s?\b", re.I), "consumer_expose"),
    (re.compile(r"\b(government|bank|police|school|algorithm|platform|insurance|credit|airline|hospital|agency|system)s?\b", re.I), "institutional"),
    (re.compile(r"\b(history|invented|invention|origin|rise of)\b|\bhow .* (took over|won|changed)\b", re.I), "chronological_expose"),
    (re.compile(r"\b(1[0-9]{3}|20[0-2][0-9])s?\b|\bhistory\b|\bancient\b|\bwho (saved|built|invented|discovered)\b|\bthe (day|night|year)\b", re.I), "present_to_past"),
    (re.compile(r"\b(storm|flood|disaster|sinking|wreck|collapse|war|battle|rescue)\b", re.I), "chronological"),
    (re.compile(r"^(why|how)\b|\bwhy\b|\bhow (do|does|did|can)\b", re.I), "mystery"),
    (re.compile(r"\b(myth|really|true|truth|claim|legend|actually|debunk)\b", re.I), "investigative"),
    (re.compile(r"\b(habit|stop|fix|avoid|better|beat|improve|focus|procrastinat|app|tool)\b", re.I), "problem_resolution"),
    (re.compile(r"\b(discovered|discovery|species|found|scientists)\b", re.I), "documentary"),
]


def rank_structures(topic: str, format_id: str) -> list[str]:
    """Allowed structures for the format, best topic match first (stable)."""
    allowed = list(FORMAT_STRUCTURES.get(format_id, DEFAULT_STRUCTURES))
    hits = [s for rx, s in _SIGNALS if rx.search(topic or "")]
    score = {s: -(len(hits) - hits.index(s)) if s in hits else 0 for s in allowed}
    return sorted(allowed, key=lambda s: (score[s], allowed.index(s)))


# ─────────────────────────────────────────────────────────────────────────────
# Prompt block
# ─────────────────────────────────────────────────────────────────────────────
SHOTS = ("wide", "detail", "people", "archival", "evidence", "contrast", "then_now", "data", "presenter", "text")
ERAS = ("past", "present", "timeless")

# Phrases that mark generic AI narration. Checked case-insensitively.
BANNED_PHRASES = [
    "did you know", "have you ever wondered", "have you ever", "imagine a world", "in this video",
    "let's look at", "let's take a look", "let's dive", "let's explore", "now let's", "next up",
    "moving on", "here's where it gets interesting", "but here's the thing", "here's the thing",
    "the truth is", "buckle up", "stay tuned", "without further ado", "in today's world",
    "delve", "testament to", "tapestry", "game-changer", "game changer", "unlock the",
    "it's important to note", "in conclusion", "the lesson here", "and that's why",
    "fascinating world", "mind-blowing", "you won't believe",
]

# Stock closing lines: an ending made of these says nothing.
GENERIC_ENDINGS = [
    "permanent mark", "forever changed", "changed forever", "serves as a reminder", "a reminder of",
    "remains a reminder", "only the memory", "lives on", "stands as a", "a testament", "never be forgotten",
    "the rest is history", "left its mark", "mark on history", "in the end, it",
]


def _structure_menu(ranked: list[str]) -> str:
    lines = []
    for n, sid in enumerate(ranked, 1):
        s = STRUCTURES[sid]
        tag = "  ← suggested for this topic" if n == 1 and len(ranked) > 1 else ""
        lines.append(f"  {sid} — {s['label']}: for {s['use']}.{tag}")
        for m in s["movements"]:
            lines.append(f"      · {m}")
    return "\n".join(lines)


def facts_block(research_notes: str = "") -> str:
    """The factual-grounding rule shared by every format's prompt block."""
    if research_notes.strip():
        return (
            "SOURCE NOTES (from a reference lookup — use them as your factual basis):\n"
            f"{research_notes.strip()}\n\n"
            "- Specific names, dates, numbers and quotes must come from these notes or from the topic itself.\n"
            "- Use the notes to find the story: a surprising detail, a turning point, a consequence.\n"
            "- If the notes do not cover something, say it in general terms instead of inventing it."
        )
    return (
        "- No source notes are available. Do NOT invent precise names, dates, numbers, ship names or quotes.\n"
        "  Use only well-established facts; where unsure, stay general (\"that winter\", \"a crew of dozens\").\n"
        "- If the premise is a legend or a story, tell it as a story — don't dress invented details up as record."
    )


def storycraft_block(topic: str, format_id: str, research_notes: str = "") -> str:
    ranked = rank_structures(topic, format_id)
    facts = facts_block(research_notes)
    return f"""

══════════════════════════════════════════════════════════════════════
STORYTELLING — applies on top of everything above. Where an earlier
instruction about openings, endings, questions or visual_query conflicts with
this section, THIS SECTION WINS. Keep the exact JSON shape required above and
add only the fields named here.
══════════════════════════════════════════════════════════════════════
NARRATIVE STRUCTURE — choose the ONE that best fits this topic:
{_structure_menu(ranked)}

Add a top-level object:
  "narrative": {{"structure": "<one id from the list>", "question": "the question the viewer
                 is waiting to have answered (not spoken)", "turn": "<id of the beat where
                 the understanding changes>"}}
The beats must follow the chosen structure's movements in order (a movement
can span several beats).

WRITING CRAFT
- Start inside the subject: the first sentence is a specific moment, image,
  number or contradiction. No preamble.
- Never use: {", ".join('"' + p + '"' for p in BANNED_PHRASES[:18])}, or similar
  signposting. Connect beats with cause and consequence instead: "But…",
  "So…", "That meant…", "By morning…", "Which is why…".
- Every beat adds new information or moves the story. Never restate an
  earlier beat in different words.
- Vary rhythm. At least one beat in three must contain a SHORT sentence of
  3-7 words ("The tank held." / "Nobody listened." / "Then it rained."),
  placed alongside a longer sentence so the beat still meets the word count
  required above.
  Do not give every beat the same shape (claim + consequence, claim +
  consequence).
- At most ONE rhetorical question in the whole script, and only if the next
  beat answers it. Do not end on a question unless the topic is genuinely
  unresolved.
- Plant a detail early that pays off at the turn. Hold the key reveal back
  until the turn beat.
- The final beat must add meaning — a consequence, a reframing, the answer —
  not a restatement of the opening and not a generic moral or slogan.
- If the story opened in the present, the final beat returns to that same
  present image or place, now seen differently.
- Sound like a person talking: contractions, concrete nouns, active verbs.
  Second person ("you") only where it is natural, never in every beat.
- *Emphasis* asterisks: at most one word per beat, only where it truly lands.
- Write years and figures as digits ("1919", "2.3 million", "21 people").

FACTS
{facts}
- Accuracy beats drama: no exaggerated claims, no fake suspense.

VISUAL DIRECTION — add these to EVERY beat:
  "shot": "wide | detail | people | archival | evidence | contrast | then_now | data | presenter | text",
  "era":  "past | present | timeless",
  "visual_query_b": "ONLY for shot contrast/then_now: a second literal 2-5 word image search for the other side"
- `shot` is the visual PURPOSE of the beat:
    wide = establishing place/scale · detail = close-up of the specific object
    or action named · people = a human moment · archival = historical photo or
    map · evidence = a document, record, instrument or screen · contrast = two
    different things the sentence explicitly compares — this vs that,
    expected vs actual — not merely a dramatic moment (needs visual_query_b) · then_now = past vs present (needs
    visual_query_b) · data = a real figure worth seeing large · presenter = a
    host speaking straight to camera (direct explanations, the turn, the close;
    1-3 beats max) · text = the one line the viewer should read (max once).
- The visual must show what the sentence MEANS, not repeat its keyword. For
  "Nobody realised how much that decision would cost" show the decision (the
  meeting, the document, the people), not the subject's logo.
- Past-era beats: put ONE period cue in visual_query ("1919 street",
  "vintage harbor", "old map"). Keep queries to 2-5 words — longer stock
  searches return nothing.
- Direct a progression: vary shots (never the same shot twice in a row),
  move between wide and detail, and if the structure returns to the present,
  return to the opening place or image.
"""


# ─────────────────────────────────────────────────────────────────────────────
# Deterministic narration lint
# ─────────────────────────────────────────────────────────────────────────────
_WORD = re.compile(r"[a-z0-9']+")
_STOP = set("""a an the and or but so of to in on at for with by from as is are was were be been it its this that
these those he she they them his her their you your we our i my me not no do does did have has had will would can
could just than then there here what when where who why how which into over about after before more most very""".split())


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", (text or "").replace("*", "")) if s.strip()]


def _content_words(text: str) -> set[str]:
    return {w for w in _WORD.findall((text or "").lower()) if w not in _STOP and len(w) > 2}


def lint_narration(beats: list[dict]) -> dict:
    """Score a script's narration for the generic-AI patterns this module
    exists to remove. Returns {"issues": [...], "severe": bool, "stats": {...}}.
    Severe = worth one retry (banned phrases, heavy question use, an ending
    that restates the opening, or verbatim repetition)."""
    texts = [str(b.get("text") or "") for b in beats if b.get("text")]
    issues: list[str] = []
    joined = " ".join(texts).lower().replace("*", "")
    banned = sorted({p for p in BANNED_PHRASES if p in joined})
    if banned:
        issues.append("banned phrases: " + ", ".join(banned))

    sents = [s for t in texts for s in _sentences(t)]
    questions = sum(1 for s in sents if s.endswith("?"))
    if questions > 1:
        issues.append(f"{questions} rhetorical questions")

    starts = Counter(" ".join(_WORD.findall(s.lower())[:2]) for s in sents if s)
    repeated_starts = {k: v for k, v in starts.items() if v >= 3 and k}
    if repeated_starts:
        issues.append("repeated sentence openings: " + ", ".join(f"'{k}'×{v}" for k, v in repeated_starts.items()))

    you = sum(1 for t in texts if re.search(r"\byou(r|'re)?\b", t, re.I))
    if texts and you / len(texts) > 0.75 and len(texts) >= 4:
        issues.append(f"second person in {you}/{len(texts)} beats")

    emph = [len(re.findall(r"\*[^*]+\*", t)) for t in texts]
    if texts and sum(e > 1 for e in emph) > len(texts) / 2:
        issues.append("multiple *emphasis* words in most beats")

    echo = 0.0
    if len(texts) >= 3:
        a, z = _content_words(texts[0]), _content_words(texts[-1])
        echo = len(a & z) / max(1, min(len(a), len(z)))
        if echo >= 0.5:
            issues.append(f"ending restates the opening ({echo:.0%} word overlap)")

    last = (texts[-1].lower().replace("*", "") if texts else "")
    stock_end = sorted({p for p in GENERIC_ENDINGS if p in last})
    if stock_end:
        issues.append("generic ending: " + ", ".join(stock_end))

    dup = [s for s, n in Counter(s.lower() for s in sents).items() if n > 1]
    if dup:
        issues.append(f"{len(dup)} repeated sentence(s)")

    lengths = [len(_WORD.findall(s)) for s in sents]
    short = sum(1 for n in lengths if n < 8)
    if len(sents) >= 6 and short == 0:
        issues.append("no short sentences (flat rhythm)")

    severe = bool(banned) or questions > 2 or echo >= 0.6 or bool(dup) or bool(stock_end)
    return {
        "issues": issues,
        "severe": severe,
        "stats": {
            "beats": len(texts), "sentences": len(sents), "questions": questions,
            "banned": banned, "you_beats": you, "short_sentences": short,
            "mean_sentence_words": round(sum(lengths) / len(lengths), 1) if lengths else 0,
            "opening_ending_overlap": round(echo, 2), "generic_ending": stock_end,
        },
    }
