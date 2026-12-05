"""
Tests for media_resolve.py's near-duplicate ("avoid_tokens") guard — added
to catch two DIFFERENT stock photos of the same generic scene landing on
consecutive beats, which the pre-existing exact-id/URL `exclude` set can't
see (it only catches the SAME asset reused twice). See "The Narrow Bridge"
audit, §06/§19.

Stdlib `unittest` only, no network — exercises `_score_candidate` and
`_best_candidate` directly (pure functions) rather than the provider fetch
functions, which need real API keys.

Run from apps/python/:
  python -m unittest tests.test_media_resolve -v
"""
from __future__ import annotations
import pathlib
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "src"))

import media_resolve as mr  # noqa: E402


class TestScoreCandidateAvoidTokens(unittest.TestCase):
    def test_no_avoid_tokens_is_unaffected_back_compat(self):
        q = {"office", "desk"}
        score = mr._score_candidate(q, "office desk workspace", "office,desk,workspace", 1080, 1920, True, 9 / 16)
        score_with_none = mr._score_candidate(q, "office desk workspace", "office,desk,workspace", 1080, 1920, True, 9 / 16, avoid_tokens=None)
        self.assertEqual(score, score_with_none)

    def test_empty_avoid_tokens_list_is_unaffected(self):
        q = {"office", "desk"}
        score = mr._score_candidate(q, "office desk", "office,desk", 1080, 1920, True, 9 / 16, avoid_tokens=[])
        score_none = mr._score_candidate(q, "office desk", "office,desk", 1080, 1920, True, 9 / 16, avoid_tokens=None)
        self.assertEqual(score, score_none)

    def test_high_overlap_with_a_prior_visual_is_penalized(self):
        q = {"office", "desk"}
        prior = frozenset({"office", "desk", "workspace", "laptop"})
        # This candidate's own tags overlap `prior` heavily — the same
        # generic "office desk" scene as an already-used visual.
        with_penalty = mr._score_candidate(q, "office desk workspace laptop", "office,desk,workspace,laptop",
                                            1080, 1920, True, 9 / 16, avoid_tokens=[prior])
        without_penalty = mr._score_candidate(q, "office desk workspace laptop", "office,desk,workspace,laptop",
                                               1080, 1920, True, 9 / 16, avoid_tokens=None)
        self.assertLess(with_penalty, without_penalty)
        self.assertAlmostEqual(without_penalty - with_penalty, mr._NEAR_DUP_PENALTY, places=5)

    def test_low_overlap_with_a_prior_visual_is_not_penalized(self):
        q = {"kitchen", "knife"}
        prior = frozenset({"office", "desk", "workspace", "laptop"})
        with_prior = mr._score_candidate(q, "kitchen knife chef", "kitchen,knife,chef", 1080, 1920, True, 9 / 16, avoid_tokens=[prior])
        without_prior = mr._score_candidate(q, "kitchen knife chef", "kitchen,knife,chef", 1080, 1920, True, 9 / 16, avoid_tokens=None)
        self.assertEqual(with_prior, without_prior)

    def test_multiple_prior_sets_only_needs_one_match_to_penalize(self):
        q = {"office"}
        unrelated = frozenset({"kitchen", "knife"})
        matching = frozenset({"office", "desk", "workspace"})
        score = mr._score_candidate(q, "office desk workspace", "office,desk,workspace", 1080, 1920, True, 9 / 16,
                                     avoid_tokens=[unrelated, matching])
        baseline = mr._score_candidate(q, "office desk workspace", "office,desk,workspace", 1080, 1920, True, 9 / 16, avoid_tokens=None)
        self.assertLess(score, baseline)

    def test_falsy_entries_in_avoid_tokens_are_skipped_safely(self):
        # A candidate with no text/tags of its own (cand_tokens empty) or a
        # caller passing an empty frozenset shouldn't raise.
        score = mr._score_candidate({"office"}, "", "", None, None, True, 9 / 16, avoid_tokens=[frozenset(), None])
        self.assertIsNotNone(score)


class TestBestCandidatePrefersDistinctOverNearDuplicate(unittest.TestCase):
    def test_an_equally_relevant_but_distinct_candidate_wins_over_a_near_duplicate_of_an_earlier_beat(self):
        # Both candidates match the query equally well (2 of 2 tokens) — the
        # only thing that should decide between them is the near-duplicate
        # guard, isolating exactly the behavior this feature adds.
        q_tokens = mr._tokens("desk night")
        prior_visual_tokens = frozenset(mr._tokens("desk night office workspace laptop"))
        candidates = [
            # Same generic "office desk" scene as the prior beat's visual.
            {"id": "a", "url": "u_a", "text": "desk night office workspace", "tags": "", "width": 1080, "height": 1920},
            # Equally relevant to THIS query, but no relation to the prior visual's tags.
            {"id": "b", "url": "u_b", "text": "desk night calendar planner", "tags": "", "width": 1080, "height": 1920},
        ]
        best, _ = mr._best_candidate(candidates, q_tokens, True, 9 / 16, avoid_tokens=[prior_visual_tokens])
        self.assertEqual(best["id"], "b")

        # Sanity check: WITHOUT the near-duplicate guard the two tie (both
        # score identically on relevance+aspect alone) and "a" wins as the
        # first-seen candidate — proves the guard, not something else in the
        # scoring, is what changed the outcome.
        best_without_guard, _ = mr._best_candidate(candidates, q_tokens, True, 9 / 16, avoid_tokens=None)
        self.assertEqual(best_without_guard["id"], "a")


class TestContentVideoBias(unittest.TestCase):
    def test_action_query_biases_toward_video(self):
        self.assertEqual(mr._content_video_bias("runner crossing city bridge"), 1)

    def test_static_query_biases_toward_image(self):
        self.assertEqual(mr._content_video_bias("birth certificate close up"), -1)

    def test_neutral_query_has_no_bias(self):
        self.assertEqual(mr._content_video_bias("laptop code screen night"), 0)

    def test_case_insensitive(self):
        self.assertEqual(mr._content_video_bias("RUNNING TRACK STADIUM"), 1)

    def test_static_signal_wins_when_both_present(self):
        # A query mentioning both an action word and a static-subject word —
        # the static reading takes priority (a false "should be a photo" is
        # cheaper than forcing video onto an inherently static subject).
        self.assertEqual(mr._content_video_bias("document on a running desk"), -1)

    def test_empty_query_has_no_bias(self):
        self.assertEqual(mr._content_video_bias(""), 0)


class TestResolveVisualWantVideoDecision(unittest.TestCase):
    """Verifies the branch resolve_visual() takes (video vs image provider
    path) without needing real network/API-key access — patches the
    provider-selection functions and inspects which one was called."""

    def _run(self, query: str, pace: str) -> str:
        with patch.object(mr, "_best_video_candidate") as video_fn, patch.object(mr, "_best_image_candidate") as image_fn:
            video_fn.return_value = {"kind": "video", "url": "v", "id": "v1", "relevance": 1.0, "query": query,
                                      "duration_ms": 5000, "content_tokens": frozenset()}
            image_fn.return_value = {"kind": "image", "url": "i", "id": "i1", "relevance": 1.0, "query": query,
                                      "content_tokens": frozenset()}
            result = mr.resolve_visual(query, mode="hybrid", pace=pace)
            if video_fn.called:
                self.assertFalse(image_fn.called, "should not call both provider paths")
                return "video"
            self.assertTrue(image_fn.called)
            return "image"

    def test_fast_pace_neutral_content_still_gets_video_unchanged_behavior(self):
        self.assertEqual(self._run("laptop code screen night", "fast"), "video")

    def test_fast_pace_but_static_content_now_gets_image_not_video(self):
        # The bug this closes: a fast-paced beat about a document/portrait
        # used to force video just because of the pace label.
        self.assertEqual(self._run("birth certificate close up", "fast"), "image")

    def test_mid_pace_action_content_now_gets_video(self):
        # New capability: content alone can now trigger video even without
        # an explosive/fast pace tag.
        self.assertEqual(self._run("crowd protest march city street", "mid"), "video")

    def test_mid_pace_neutral_content_still_gets_image_unchanged_behavior(self):
        self.assertEqual(self._run("laptop code screen night", "mid"), "image")


class TestFramingHint(unittest.TestCase):
    def test_snap_zoom_biases_close_up(self):
        self.assertEqual(mr._framing_hint("snap_zoom", mr._tokens("keyboard night")), "close up")

    def test_push_in_biases_close_up(self):
        self.assertEqual(mr._framing_hint("push_in", mr._tokens("office desk")), "close up")

    def test_pull_out_biases_wide_shot(self):
        self.assertEqual(mr._framing_hint("pull_out", mr._tokens("city street")), "wide shot")

    def test_tilt_up_biases_wide_shot(self):
        self.assertEqual(mr._framing_hint("tilt_up", mr._tokens("office building")), "wide shot")

    def test_static_has_no_framing_bias(self):
        self.assertIsNone(mr._framing_hint("static", mr._tokens("desk night")))

    def test_handheld_has_no_framing_bias(self):
        self.assertIsNone(mr._framing_hint("handheld", mr._tokens("crowd street")))

    def test_empty_camera_has_no_bias(self):
        self.assertIsNone(mr._framing_hint("", mr._tokens("desk night")))

    def test_query_already_naming_a_framing_term_is_not_overridden(self):
        # The LLM sometimes already writes a framing word itself (e.g.
        # "keyboard macro close up") — don't append a second, possibly
        # conflicting one.
        self.assertIsNone(mr._framing_hint("push_in", mr._tokens("keyboard macro close up")))
        self.assertIsNone(mr._framing_hint("pull_out", mr._tokens("wide city skyline")))

    def test_case_insensitive_camera_value(self):
        self.assertEqual(mr._framing_hint("SNAP_ZOOM", mr._tokens("keyboard")), "close up")


class TestResolveVisualAppliesFramingToTheQuery(unittest.TestCase):
    def _query_sent_to_providers(self, query: str, camera: str) -> str:
        with patch.object(mr, "_best_image_candidate") as image_fn:
            image_fn.return_value = {"kind": "image", "url": "i", "id": "i1", "relevance": 1.0, "query": query, "content_tokens": frozenset()}
            mr.resolve_visual(query, mode="image", camera=camera)
            # First positional arg to _best_image_candidate is the (possibly enriched) query.
            return image_fn.call_args[0][0]

    def test_push_in_camera_appends_close_up_to_the_query_actually_sent(self):
        self.assertEqual(self._query_sent_to_providers("laptop code screen", "push_in"), "laptop code screen close up")

    def test_pull_out_camera_appends_wide_shot(self):
        self.assertEqual(self._query_sent_to_providers("city street", "pull_out"), "city street wide shot")

    def test_static_camera_leaves_the_query_unchanged(self):
        self.assertEqual(self._query_sent_to_providers("laptop code screen", "static"), "laptop code screen")

    def test_no_camera_argument_leaves_the_query_unchanged_back_compat(self):
        with patch.object(mr, "_best_image_candidate") as image_fn:
            image_fn.return_value = {"kind": "image", "url": "i", "id": "i1", "relevance": 1.0, "query": "q", "content_tokens": frozenset()}
            mr.resolve_visual("laptop code screen", mode="image")  # camera omitted entirely
            self.assertEqual(image_fn.call_args[0][0], "laptop code screen")


if __name__ == "__main__":
    unittest.main()
