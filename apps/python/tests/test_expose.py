"""Exposé format (lines narration + lecture-hall stage): script preparation,
format-aware lint, stage planning, resolution reconciliation, per-line TTS
timing and the stage presenter performance. No network, no LLM, no TTS."""
import copy
import pathlib

import numpy as np
import pytest

import expose
import formats
import presenter
import research
import storycraft
import tts

PROMPTS = pathlib.Path(__file__).resolve().parents[1] / "prompts"


def _line(say, show="hold", **kw):
    return {"say": say, "show": show, "query": "", "query_b": "", "slide": "", "label": "",
            "era": "", "key": "", "pause": "", **kw}


def _script():
    """A small but well-formed Exposé script (raw, as the LLM returns it)."""
    return {"beats": [
        {"id": "s1", "role": "cold_open", "keyword": "the cart", "lines": [
            {"say": "The cart of tomorrow.", "show": "quote", "slide": "The cart of tomorrow"},
            {"say": "Built around you.", "show": "hold"},
            {"say": "May I?", "show": "presenter", "pause": "beat"},
        ]},
        {"id": "s2", "role": "evidence", "keyword": "the store", "lines": [
            {"say": "1937.", "show": "date", "slide": "1937", "key": "1937"},
            {"say": "Sylvan Goldman owns a grocery chain.", "show": "image", "query": "vintage grocery store 1930s"},
            {"say": "Shoppers stop when baskets get heavy.", "show": "hold"},
            {"say": "So he bolts wheels to a folding chair.", "show": "image", "query": "folding chair wheels"},
            {"say": "Nobody wanted it.", "show": "presenter"},
        ]},
        {"id": "s3", "role": "payoff", "keyword": "the cart", "lines": [
            {"say": "The cart of tomorrow.", "show": "presenter"},
            {"say": "Built for the store.", "show": "hold"},
        ]},
    ]}


def _prepared():
    data = expose.lines_to_text(_script())
    return expose.prepare(data)


# ── format registry ─────────────────────────────────────────────────────────
def test_expose_format_loads_with_lines_and_lecture_hall():
    f = formats.load_format(PROMPTS, "expose")
    assert f.narration == "lines"
    assert f.presentation == "lecture_hall"
    assert f.line_words.get("max") == 12
    assert "{topic}" in f.prompt
    assert f.prompt.strip()


def test_other_formats_keep_beat_narration():
    f = formats.load_format(PROMPTS, "explainer_1min")
    assert f.narration == ""
    assert f.presentation == ""


def test_expose_structures_and_signals():
    assert storycraft.FORMAT_STRUCTURES["expose"][0] == "chronological_expose"
    for sid in storycraft.FORMAT_STRUCTURES["expose"]:
        assert sid in storycraft.STRUCTURES
    assert storycraft.rank_structures("How supermarkets make you spend more", "expose")[0] == "consumer_expose"
    assert storycraft.rank_structures("How the credit score took over your life", "expose")[0] in (
        "institutional", "consumer_expose")
    block = expose.prompt_block("Why the shopping cart was invented", "expose", "Sylvan Goldman, 1937.")
    assert "Sylvan Goldman" in block


# ── lines_to_text / prepare ─────────────────────────────────────────────────
def test_lines_to_text_normalises_and_derives_text():
    data = expose.lines_to_text({"beats": [{"lines": [
        "Plain string line.",
        {"text": "Alias field.", "show": "bogus", "visual_query": "a dog"},
        {"say": "  ", "show": "image"},
        {"say": "Held.", "pause": "LONG", "era": "Past"},
    ]}, {"text": "beat without lines"}]})
    b0 = data["beats"][0]
    assert [l["say"] for l in b0["lines"]] == ["Plain string line.", "Alias field.", "Held."]
    assert b0["lines"][1]["show"] == "image" and b0["lines"][1]["query"] == "a dog"
    assert b0["lines"][0]["show"] == "hold"
    assert b0["lines"][2]["pause"] == "beat" and b0["lines"][2]["era"] == "past"
    assert b0["text"] == "Plain string line. Alias field. Held."
    assert data["beats"][1] == {"text": "beat without lines"}


def test_prepare_makes_every_section_a_lecture_hall_beat():
    data = _prepared()
    for b in data["beats"]:
        assert b["archetype"] == "lecture_hall"
        assert b["transition"] == "cut"
        assert b["keyword"] == b["keyword"].upper()
    assert data["beats"][2]["lines"][0]["show"] == "presenter"


def test_prepare_repairs_show_instructions():
    data = expose.lines_to_text({"beats": [{"role": "nonsense", "lines": [
        {"say": "Opening hold.", "show": "hold"},
        {"say": "A photo.", "show": "image", "query": "red barn"},
        {"say": "Same photo again.", "show": "image", "query": "Red Barn"},
        {"say": "Only one side.", "show": "compare", "query": "old phone"},
        {"say": "In 1984 it changed.", "show": "date"},
        {"say": "No number here.", "show": "figure"},
        {"say": "Quote me.", "show": "quote"},
        {"say": "One.", "show": "presenter"},
        {"say": "Two.", "show": "presenter"},
        {"say": "Three.", "show": "presenter"},
        {"say": "Key missing.", "show": "hold", "key": "elephant"},
    ]}]})
    lines = expose.prepare(data)["beats"][0]["lines"]
    shows = [l["show"] for l in lines]
    assert data["beats"][0]["role"] == "cold_open"
    assert shows[0] == "presenter"           # hold can't open a section
    assert shows[2] == "hold"                # duplicate query
    assert shows[3] == "image"               # compare without query_b
    assert lines[4]["slide"] == "1984"       # date without slide → first year
    assert shows[5] == "hold"                # figure with no number
    assert lines[6]["slide"] == "Quote me"   # quote without slide → the line
    assert shows[7:10].count("presenter") <= 2
    assert lines[10]["key"] == ""            # key not in the line is dropped


def test_validate_lines_gates():
    data = _prepared()
    # 10 lines: under the 30-line floor.
    with pytest.raises(ValueError, match="lines"):
        expose.validate_lines(data, {"min": 1, "max": 12})
    big = copy.deepcopy(data)
    big["beats"][1]["lines"] *= 8
    expose.validate_lines(big, {"min": 1, "max": 12})
    big["beats"][1]["lines"][0] = _line(" ".join(["word"] * 17))
    with pytest.raises(ValueError, match="17 words"):
        expose.validate_lines(big, {"min": 1, "max": 12})
    with pytest.raises(ValueError, match="no lines"):
        expose.validate_lines({"beats": [{"lines": []}]})


# ── lint ────────────────────────────────────────────────────────────────────
def test_lint_accepts_short_lines_you_and_callbacks():
    data = _prepared()
    r = expose.lint_expose(data["beats"], "Sylvan Goldman invented the cart in 1937.", "shopping cart")
    assert not r["severe"], r["issues"]
    assert r["stats"]["returns_to_opening"]
    assert r["stats"]["avg_words"] < 7.5


def test_lint_flags_expose_specific_problems():
    beats = [
        {"lines": [_line("Did you know carts were invented?"), _line("Let's dive in.")]},
        {"lines": [_line("The cart was"), _line("invented in 1937."), _line("by a grocer"),
                   _line("in Oklahoma City."), _line("then it spread."),
                   _line("Sales rose 38% in 1940."), _line("Sales rose 38% in 1940."),
                   _line("Why? Why? Why? Why?")]},
        {"lines": [_line("Thanks for watching.")]},
    ]
    r = expose.lint_expose(beats, "Goldman invented the cart in 1937.", "carts")
    joined = " | ".join(r["issues"])
    assert "banned" in joined
    assert "split across lines" in joined
    assert "questions" in joined
    assert "not in the source notes" in joined and "1940" in joined
    assert r["severe"]


def test_lint_reports_lines_copied_from_the_prompt():
    beats = [{"lines": [_line("Your coffee shop."), _line("Lovely."), _line("May I?")]}]
    r = expose.lint_expose(beats)
    assert any("copied from the prompt" in i for i in r["issues"])


def test_lint_empty_is_not_severe():
    assert expose.lint_expose([])["severe"] is False


# ── stage plan ──────────────────────────────────────────────────────────────
def _contract(beat_index=1, with_times=True):
    beat = copy.deepcopy(_prepared()["beats"][beat_index])
    n = len(beat["lines"])
    c = {"lines": beat["lines"], "keyword": beat["keyword"], "duration_ms": n * 2000}
    if with_times:
        c["line_times"] = [[i * 2.0, i * 2.0 + 1.8] for i in range(n)]
        c["word_times"] = [{"text": "Nobody", "start_s": 8.3}]
    return c


def test_plan_stage_slides_shots_and_captions():
    plan = expose.plan_stage(_contract())
    # date (short? no — 2 s) then two photos; slides tile from first slide to end.
    kinds = [s["kind"] for s in plan["slides"]]
    assert kinds == ["date", "image", "image"]
    for a, b in zip(plan["slides"], plan["slides"][1:]):
        assert a["out"] == b["in"]
    assert plan["slides"][-1]["out"] == 10000
    # Shots tile the whole beat, no gaps.
    assert plan["shots"][0]["in"] == 0 and plan["shots"][-1]["out"] == 10000
    for a, b in zip(plan["shots"], plan["shots"][1:]):
        assert a["out"] == b["in"]
    assert plan["shots"][-1]["framing"] == "presenter"
    # One caption per line; the word-timed one lands on its word.
    # One caption per line, except the date line: its slide already shows "1937".
    assert len(plan["captions"]) == 4
    assert "1937" not in [c["text"] for c in plan["captions"]]
    nobody = next(c for c in plan["captions"] if c["text"] == "NOBODY")
    assert nobody["in"] == 8300
    assert plan["title"] == "THE STORE"


def test_plan_stage_short_date_becomes_stamp():
    c = _contract()
    c["line_times"][0] = [0.0, 0.6]
    for i in range(1, len(c["line_times"])):
        c["line_times"][i] = [0.8 + (i - 1) * 2.0, 0.8 + (i - 1) * 2.0 + 1.8]
    c["duration_ms"] = 9000
    plan = expose.plan_stage(c)
    first = plan["slides"][0]
    assert first["kind"] == "image" and first["stamp"] == "1937" and first["in"] == 0


def test_plan_stage_merges_flickers_and_splits_long_shots():
    lines = [_line("A.", "image", query="q1"), _line("B.", "image", query="q2"), _line("C.", "presenter")]
    c = {"lines": lines, "duration_ms": 12000, "line_times": [[0, 0.3], [0.5, 1.0], [1.2, 12]]}
    plan = expose.plan_stage(c)
    assert len(plan["slides"]) == 1                     # q2 lasted 0.7 s → merged
    assert len(plan["shots"]) >= 3                       # 10.8 s presenter shot split up
    long_shots = [s for s in plan["shots"] if s["out"] - s["in"] > expose.LONG_SHOT_MS]
    assert not long_shots


def test_plan_stage_without_line_times_is_proportional():
    plan = expose.plan_stage(_contract(with_times=False))
    assert plan["shots"][0]["in"] == 0 and plan["shots"][-1]["out"] == 10000
    assert all(c["out"] > c["in"] for c in plan["captions"])


def test_plan_stage_never_three_same_framings():
    lines = [_line(f"Photo {i}.", "image", query=f"q{i}") for i in range(8)]
    c = {"lines": lines, "duration_ms": 16000, "line_times": [[i * 2, i * 2 + 1.9] for i in range(8)]}
    fr = [s["framing"] for s in expose.plan_stage(c)["shots"]]
    assert all(not (a == b == d) for a, b, d in zip(fr, fr[1:], fr[2:]))


def test_stage_layers_and_reconcile():
    lines = [_line("A photo.", "image", query="red barn"),
             _line("Then and now.", "compare", query="old phone", query_b="new phone"),
             _line("Missing photo.", "image", query="nothing found"),
             _line("Half compare.", "compare", query="left", query_b="right")]
    c = {"lines": lines, "duration_ms": 8000, "line_times": [[i * 2, i * 2 + 1.9] for i in range(4)]}
    layers = expose.stage_layers(c)
    assert [l["slot"] for l in layers] == ["screen", "screen_left", "screen_right", "screen", "screen_left", "screen_right"]
    assert layers[0]["source"]["orientation"] == "landscape"
    ids = {0: "a_barn", 1: "a_old", 2: "a_new", 3: None, 4: "a_left", 5: None}
    for i, l in enumerate(layers):
        if ids[i]:
            l["asset_id"] = ids[i]
    c["layers"] = layers
    expose.reconcile(c)
    slides = c["stage"]["slides"]
    assert [s["kind"] for s in slides] == ["image", "compare", "image"]
    assert slides[0]["asset_id"] == "a_barn"
    assert (slides[1]["asset_id"], slides[1]["asset_id_b"]) == ("a_old", "a_new")
    assert slides[1]["out"] == slides[2]["in"]          # failed photo extended the compare
    assert slides[2]["asset_id"] == "a_left"
    assert slides[-1]["out"] == 8000


# ── TTS line timing ─────────────────────────────────────────────────────────
def test_synthesize_lines_times_and_gaps():
    sr = 24000

    def say(text):
        tone = np.full(int(sr * 0.5), 0.3, dtype=np.float32)
        pad = np.zeros(int(sr * 0.2), dtype=np.float32)
        return np.concatenate([pad, tone, pad]), sr

    lines = [{"say": "One."}, {"say": "Two.", "pause": "beat"}, {"say": "Three."}]
    samples, out_sr, times = tts._synthesize_lines(lines, say)
    assert out_sr == sr and len(times) == 3
    # Silence trimmed to the 30 ms pad on each side.
    clip = 0.5 + 2 * 0.03
    assert times[0][1] - times[0][0] == pytest.approx(clip, abs=0.01)
    assert times[1][0] - times[0][1] == pytest.approx(expose.LINE_GAP_S, abs=0.005)
    assert times[2][0] - times[1][1] == pytest.approx(expose.REVEAL_GAP_S, abs=0.005)
    assert len(samples) / sr == pytest.approx(times[-1][1], abs=0.005)


# ── presenter on stage ──────────────────────────────────────────────────────
def test_plan_stage_performance_spacing_and_segments():
    c = _contract()
    c["stage"] = expose.plan_stage(c)
    c["role"] = "evidence"
    actions, segments = presenter.plan_stage_performance(c, [])
    ats = [a["at"] for a in actions]
    assert all(b - a >= 2.2 - 1e-6 for a, b in zip(ats, ats[1:]))
    assert all(a["name"] != b["name"] for a, b in zip(actions, actions[1:]))
    assert segments[0]["start"] == 0 and segments[-1]["end"] == pytest.approx(10.0)
    for a, b in zip(segments, segments[1:]):
        assert a["end"] == b["start"] and a["expression"] != b["expression"]


# ── research ────────────────────────────────────────────────────────────────
def test_research_requests_full_extract(monkeypatch):
    calls = []

    def fake_get(params, timeout):
        calls.append(params)
        if params.get("list") == "search":
            return {"query": {"search": [{"title": "Shopping cart"}]}}
        return {"query": {"pages": [{"title": "Shopping cart",
                                     "extract": "The shopping cart was invented by Sylvan Goldman in 1937. " * 5}]}}

    monkeypatch.setattr(research, "_get", fake_get)
    monkeypatch.setattr(research, "_cfg", lambda: {"enabled": True, "max_chars": 2000, "timeout_s": 1})
    notes = research.research_notes("Why the shopping cart was invented")
    assert "Goldman" in notes
    assert all("exchars" not in p for p in calls)
