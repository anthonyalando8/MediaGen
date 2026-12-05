"""Storytelling layer: structure selection, craft lint, factual grounding and
visual direction (storycraft.py, research.py, llm.direct_visuals, scene_export
two-panel queries, presenter shot preferences). No network, no LLM."""
import copy

import pytest

import llm
import presenter
import research
import scene_export
import storycraft


# ── narrative structures ────────────────────────────────────────────────────
def test_structures_ranked_by_topic_and_format():
    assert storycraft.rank_structures("5 weird facts about the human brain", "listicle_top5") == ["countdown"]
    assert storycraft.rank_structures("Why the ocean is salty", "shortform_tiktok")[0] == "mystery"
    assert storycraft.rank_structures("The Great Molasses Flood of 1919", "explainer_1min")[0] == "present_to_past"
    assert storycraft.rank_structures("Sprintly, a focus timer app", "ad_commercial") == ["problem_resolution"]
    assert storycraft.rank_structures("Is the Great Wall visible from space? The myth", "documentary")[0] == "investigative"
    # Unknown format falls back to the default list; ranking is stable.
    r = storycraft.rank_structures("anything", "brand_new_format")
    assert set(r) == set(storycraft.DEFAULT_STRUCTURES)
    assert r == storycraft.rank_structures("anything", "brand_new_format")


def test_every_format_structure_is_defined():
    for fmt, ids in storycraft.FORMAT_STRUCTURES.items():
        for sid in ids:
            assert sid in storycraft.STRUCTURES, (fmt, sid)
            assert len(storycraft.STRUCTURES[sid]["movements"]) >= 4


def test_prompt_block_contents():
    b = storycraft.storycraft_block("The Great Molasses Flood of 1919", "explainer_1min", "")
    assert "present_to_past" in b and "suggested" in b
    assert '"narrative"' in b and '"shot"' in b and '"visual_query_b"' in b and '"era"' in b
    assert "Do NOT invent precise names" in b
    notes = storycraft.storycraft_block("x", "documentary", "[Page]\nThe tank burst on 15 January 1919.")
    assert "SOURCE NOTES" in notes and "15 January 1919" in notes and "Do NOT invent" not in notes
    # Literal braces survive (the block is appended AFTER str.format()).
    assert "{" in b and "{{" not in b


# ── narration lint ──────────────────────────────────────────────────────────
def _beats(*texts):
    return [{"text": t} for t in texts]


def test_lint_flags_generic_narration():
    bad = _beats(
        "Did you know your brain is weird? Let's dive in.",
        "Now let's look at the next fact. Your brain eats sugar.",
        "Your brain is weird and your brain is fat?",
        "Your brain is weird? Think about it.",
    )
    L = storycraft.lint_narration(bad)
    assert L["severe"]
    assert "did you know" in L["stats"]["banned"] and "let's dive" in L["stats"]["banned"]
    assert L["stats"]["questions"] == 3
    assert any("ending restates the opening" in i for i in L["issues"])


def test_lint_passes_crafted_narration():
    good = _beats(
        "On 15 January 1919, a steel tank on Commercial Street split open.",
        "It held 2.3 million gallons of molasses. The wave that came out was eight metres high.",
        "Workers had heard the tank groan for years. The company painted it brown so the leaks wouldn't show.",
        "Twenty-one people died. The court blamed the builder, not anarchists.",
        "Within a decade, Massachusetts required engineers to sign off on structures like it.",
    )
    L = storycraft.lint_narration(good)
    assert not L["severe"] and L["issues"] == []


def test_lint_handles_empty_and_missing_text():
    assert storycraft.lint_narration([])["severe"] is False
    assert storycraft.lint_narration([{"keyword": "x"}, {"text": None}])["stats"]["beats"] == 0


# ── factual grounding ───────────────────────────────────────────────────────
def test_research_passage_selection_is_relevance_gated():
    terms = research.topic_terms("The Great Molasses Flood of 1919")
    pages = [("Great Molasses Flood", "The Great Molasses Flood happened in Boston on January 15, 1919. " * 3 + "\n"
              + "A tank of molasses burst and the flood killed 21 people in the North End of Boston, 1919. " * 2)]
    out = research.select_passages(terms, pages, 2000)
    assert out.startswith("[Great Molasses Flood]") and "1919" in out
    # Invented premise: an unrelated real page that shares generic words but not
    # the title or the year is rejected rather than used as "facts".
    terms2 = research.topic_terms("The lighthouse keeper who saved a ship in the 1911 storm")
    pages2 = [("La Jument", "La Jument is a lighthouse in Brittany. A keeper was photographed in a storm in 1989 "
               "as a wave hit the tower and a ship passed. " * 3)]
    assert research.select_passages(terms2, pages2, 2000) == ""


def test_research_is_optional_and_never_raises(monkeypatch):
    research.research_notes.cache_clear()
    monkeypatch.setattr(research, "_cfg", lambda: {"enabled": False, "max_chars": 100, "timeout_s": 1})
    assert research.research_notes("Why the ocean is salty") == ""
    monkeypatch.setattr(research, "_cfg", lambda: {"enabled": True, "max_chars": 100, "timeout_s": 1})
    assert research.research_notes("x" * 400) == ""          # a source brief is its own source

    def boom(*a, **k):
        raise OSError("offline")
    monkeypatch.setattr(research, "_get", boom)
    research.research_notes.cache_clear()
    assert research.research_notes("Why the ocean is salty") == ""
    research.research_notes.cache_clear()


# ── visual direction ────────────────────────────────────────────────────────
def _directed(*specs):
    beats = []
    for i, (typ, shot, extra) in enumerate(specs):
        b = {"id": f"beat_{i}", "type": typ, "keyword": f"K{i}", "text": f"Beat number {i} says something specific.",
             "visual_query": f"query {i}", "camera": "static", "shot": shot, "era": extra.pop("era", "present")}
        b.update(extra)
        beats.append(b)
    return {"beats": beats}


def test_direct_visuals_maps_purpose_to_composition():
    data = _directed(
        ("hook", "wide", {}),
        ("tension", "contrast", {"visual_query_b": "modern steel tank"}),
        ("tension", "contrast", {}),                    # no second subject → no two-panel
        ("flip", "then_now", {"visual_query_b": "north end street today", "era": "past"}),
        ("tension", "detail", {}),
        ("insight", "archival", {"era": "past", "visual_query": "boston harbor"}),
        ("climax", "text", {}),
        ("climax", "text", {}),                         # kinetic type at most once
    )
    out = llm.direct_visuals(data)["beats"]
    arch = [b.get("archetype", "text_over_dimmed") for b in out]
    assert arch[0] == "text_over_dimmed"               # the opening is left to the format
    assert arch[1] == "comparison"
    assert arch[2] not in llm._TWO_SUBJECT_ARCHETYPES
    assert arch[3] == "split_screen"
    assert arch[4] == "bare_visual" and out[4]["camera"] == "push_in"
    assert arch[5] == "lower_third" and out[5]["visual_query"] == "vintage boston harbor"
    assert arch[6] == "kinetic_type" and arch[7] != "kinetic_type"
    assert out[0]["camera"] == "pull_out"


def test_direct_visuals_is_a_no_op_for_undirected_scripts():
    data = {"beats": [{"type": "flip", "text": "a", "visual_query": "q"}, {"type": "tension", "text": "b", "visual_query": "q"}]}
    before = copy.deepcopy(data)
    assert llm.direct_visuals(data) == before


def test_two_panel_gate_only_applies_to_directed_beats():
    undirected = {"type": "payoff", "text": "x"}
    assert llm._content_gate("split_screen", undirected)           # legacy behaviour kept
    assert not llm._content_gate("split_screen", {**undirected, "shot": "wide"})
    assert llm._content_gate("comparison", {**undirected, "shot": "contrast", "visual_query_b": "b"})


def test_two_panel_layers_use_the_second_subject():
    c = {"visual_query": "1919 boston street vintage photo", "visual_query_b": "boston north end today", "keyword": "K"}
    split = scene_export._synthesize_split_screen_layers(c, "portrait")
    assert [l["source"]["query"] for l in split] == ["1919 boston street vintage photo", "boston north end today"]
    pip = scene_export._synthesize_pip_layers(c)
    assert pip[1]["source"]["query"] == "boston north end today"
    legacy = scene_export._synthesize_split_screen_layers({"visual_query": "q"}, "portrait")
    assert [l["source"]["query"] for l in legacy] == ["q", "q"]


def test_presenter_respects_visual_direction():
    beats = [{"archetype": "title_card", "shot": "wide"},
             {"archetype": "lower_third", "shot": "archival"},
             {"archetype": "text_over_dimmed", "shot": "presenter"},
             {"archetype": "text_over_dimmed", "shot": "detail"},
             {"archetype": "text_over_dimmed", "shot": "people"},
             {"archetype": "text_over_dimmed", "shot": "presenter"}]
    for mode in ("auto", "host"):
        shots = presenter.choose_shots(beats, mode)
        assert shots[1] == "off" and shots[3] == "off"              # the image is the point
    auto = presenter.choose_shots(beats, "auto")
    assert auto[2] == "presenter" and auto[5] == "presenter"


def test_research_query_drops_list_noise():
    assert research.search_query("5 weird facts about the human brain") == "human brain"
    assert "1919" in research.topic_terms("The Great Molasses Flood of 1919")
    assert "5" not in research.topic_terms("5 weird facts about the human brain")


def test_lint_flags_stock_endings():
    beats = _beats("On 15 January 1919 a tank split open.", "Twenty-one people died.",
                   "It took weeks to clean the streets, leaving a permanent mark on Boston's history.")
    L = storycraft.lint_narration(beats)
    assert L["severe"] and L["stats"]["generic_ending"] == ["permanent mark"]


def test_relaxed_queries_drop_modifiers_then_trim():
    import media_resolve
    r = media_resolve.relaxed_queries("industrial steel storage tank vintage photo wide shot")
    assert r[0] == "industrial steel storage tank" and r[1] == "industrial steel storage"
    assert media_resolve.relaxed_queries("tank") == []


def test_resolve_visual_falls_back_to_relaxed_query(monkeypatch):
    import media_resolve
    seen = []
    def fake(query, *a, **k):
        seen.append(query)
        return {"kind": "image", "url": "u", "query": query} if query == "industrial steel storage tank" else None
    monkeypatch.setattr(media_resolve, "_resolve_visual_once", fake)
    out = media_resolve.resolve_visual("industrial steel storage tank vintage photo wide shot")
    assert out["query"] == "industrial steel storage tank" and seen[0].endswith("wide shot")


def test_requested_presenter_always_appears():
    # Every beat is image-first by direction; the presenter must still appear once.
    beats = [{"archetype": "text_over_dimmed", "shot": "then_now"},
             {"archetype": "lower_third", "shot": "archival"},
             {"archetype": "text_over_dimmed", "shot": "detail"},
             {"archetype": "bare_visual", "shot": "wide"}]
    for mode in ("auto", "host", "minimal"):
        shots = presenter.choose_shots(beats, mode)
        assert shots.count("presenter") == 1 and shots[2] == "presenter", (mode, shots)


def test_past_contrast_gets_period_cue_on_both_sides():
    data = _directed(("hook", "wide", {}), ("flip", "contrast", {"era": "past", "visual_query_b": "cargo ship dark ocean"}))
    out = llm.direct_visuals(data)["beats"]
    assert out[1]["visual_query_b"] == "vintage cargo ship dark ocean"
    assert out[1]["visual_query"] == "vintage query 1"


def test_budget_respects_directed_purpose():
    # Image-purpose beats never become imageless text cards; a presenter beat
    # keeps a composition the presenter can be staged into.
    b = {"type": "insight", "keyword": "THE TOLL", "text": "Twenty-one people died, and 150 were injured.", "shot": "people"}
    assert not llm._content_gate("definition_card", b)
    assert not llm._content_gate("list_card", b)
    assert llm._content_gate("lower_third", b)
    p = {**b, "shot": "presenter"}
    assert not llm._content_gate("list_card", p) and not llm._content_gate("split_screen", p)
    assert llm._content_gate("text_over_dimmed", p)
    assert llm._content_gate("quote_card", {**b, "shot": "evidence", "text": '"It went like a shot," one man said.'})
    assert llm._content_gate("definition_card", {k: v for k, v in b.items() if k != "shot"})   # legacy unchanged


def test_past_era_beats_stay_on_stills():
    b = {"type": "tension", "text": "The tank held 2.3 million gallons.", "shot": "detail", "era": "past"}
    assert not llm._content_gate("full_bleed_video", b)
    assert llm._content_gate("full_bleed_video", {**b, "era": "present"})


def test_research_skips_pages_about_creative_works():
    terms = research.topic_terms("Why the ocean is salty")
    song = ("Ocean Breathes Salty", "Ocean Breathes Salty is a song by American indie rock band Modest Mouse. "
            "It was released as the lead single from the album Good News for People Who Love Bad News, about the ocean and salty air. " * 2)
    ocean = ("Ocean", "The ocean is the body of salt water that covers about 70% of Earth. Seawater is salty because rivers "
             "carry dissolved salts from rocks into the ocean, where they accumulate as water evaporates. " * 2)
    out = research.select_passages(terms, [song, ocean], 2000)
    assert out.startswith("[Ocean]") and "Modest Mouse" not in out
    # A topic about a work keeps such pages.
    assert research.select_passages(research.topic_terms("The song Ocean Breathes Salty"), [song], 2000)
