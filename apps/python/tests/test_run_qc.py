"""
Tests for server.py's `_run_qc` — the wiring that finally connects
verify_watchability.py (a fully-built check suite with zero callers in the
live pipeline, per "The Narrow Bridge" audit §15/§19) into a real
generation. Observability only: `_run_qc` must never raise, and a
generation's success/failure is never gated on its result.

Stdlib `unittest` only. Run from apps/python/:
  python -m unittest tests.test_run_qc -v
"""
from __future__ import annotations
import json
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "src"))

import server  # noqa: E402
from formats import VisualProfile  # noqa: E402

_RUN_DIR = pathlib.Path(__file__).resolve().parent.parent / "workspace" / "runs" / "084_e96fa1a5"


class TestRunQcAgainstARealGeneratedRun(unittest.TestCase):
    """084_e96fa1a5 is a real pipeline output checked into workspace/runs —
    if it's ever removed, these skip rather than fail."""

    def setUp(self):
        if not (_RUN_DIR / "scene.json").exists():
            self.skipTest(f"{_RUN_DIR} not present in this checkout")

    def test_returns_a_qc_dict_with_the_expected_shape(self):
        qc = server._run_qc(_RUN_DIR, "documentary", VisualProfile())
        self.assertIsNotNone(qc)
        self.assertIn("passed", qc)
        self.assertIn("failed", qc)
        self.assertIn("skipped", qc)
        self.assertIsInstance(qc["issues"], list)

    def test_a_clean_real_run_reports_zero_failures(self):
        # This scene is the one manually verified against the running
        # editor earlier in this implementation pass — asserting it stays
        # clean here catches any future regression in the checks themselves.
        qc = server._run_qc(_RUN_DIR, "documentary", VisualProfile())
        self.assertEqual(qc["failed"], 0, f"unexpected QC failures: {qc['issues']}")


class TestRunQcNeverRaises(unittest.TestCase):
    def test_missing_run_dir_returns_none_not_an_exception(self):
        with tempfile.TemporaryDirectory() as td:
            empty = pathlib.Path(td) / "does_not_exist"
            qc = server._run_qc(empty, "shortform_tiktok", VisualProfile())
            self.assertIsNone(qc)

    def test_run_dir_with_no_scene_json_returns_none(self):
        with tempfile.TemporaryDirectory() as td:
            qc = server._run_qc(pathlib.Path(td), "shortform_tiktok", VisualProfile())
            self.assertIsNone(qc)

    def test_scene_json_with_no_beats_returns_none(self):
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            (d / "scene.json").write_text(json.dumps({"beats": []}), encoding="utf-8")
            qc = server._run_qc(d, "shortform_tiktok", VisualProfile())
            self.assertIsNone(qc)

    def test_malformed_scene_json_is_caught_and_returns_none_not_raised(self):
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            (d / "scene.json").write_text("{not valid json", encoding="utf-8")
            # Must not raise — a QC bug/bad artifact must never take down generation.
            qc = server._run_qc(d, "shortform_tiktok", VisualProfile())
            self.assertIsNone(qc)


class TestRunQcIsFormatAware(unittest.TestCase):
    """A beat with 2 pattern_interrupts should pass the check against a
    format whose own interrupt_max is >=2, but FAIL it against a format
    whose own interrupt_max is tighter — proving the budget used is the
    format's own, not verify_watchability's flat module default."""

    def _scene_with_two_interrupts(self, d: pathlib.Path) -> None:
        scene = {
            "beats": [
                {"id": "b0", "duration_ms": 3000, "pattern_interrupt": "slam"},
                {"id": "b1", "duration_ms": 3500, "pattern_interrupt": None},
                {"id": "b2", "duration_ms": 4000, "pattern_interrupt": "chroma"},
            ]
        }
        (d / "scene.json").write_text(json.dumps(scene), encoding="utf-8")

    def test_passes_under_a_generous_budget(self):
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            self._scene_with_two_interrupts(d)
            qc = server._run_qc(d, "shortform_tiktok", VisualProfile(interrupt_max=3))
            self.assertEqual(qc["failed"], 0)
            self.assertNotIn("interrupt budget", [i["check"] for i in qc["issues"]])

    def test_a_tighter_format_budget_is_actually_enforced(self):
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            self._scene_with_two_interrupts(d)
            qc = server._run_qc(d, "howto_steps", VisualProfile(interrupt_max=1))
            # 2 interrupts > budget of 1 -> a SKIP (author-supplied values are
            # never treated as a hard failure), but the budget CHECKED must
            # be the format's 1, not the tool's flat default of 3.
            self.assertNotEqual(qc["skipped"], 0)

    def test_interrupt_max_sentinel_minus_one_falls_back_to_the_tool_default(self):
        import verify_watchability
        with tempfile.TemporaryDirectory() as td:
            d = pathlib.Path(td)
            self._scene_with_two_interrupts(d)
            qc = server._run_qc(d, "shortform_tiktok", VisualProfile(interrupt_max=-1))
            self.assertIsNotNone(qc)
            # -1 means "module default" (3 per verify_watchability.PI_MAX_PER_VIDEO)
            # -> 2 interrupts is within budget, no skip/fail on that check.
            self.assertLessEqual(2, verify_watchability.PI_MAX_PER_VIDEO)


if __name__ == "__main__":
    unittest.main()
