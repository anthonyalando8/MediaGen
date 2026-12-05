"""Character presenter: lip-sync cue generation and the deterministic performance planner.
Run with PYTHONPATH=src (see the other tests)."""
import json
import pathlib
import re
import wave

import numpy as np
import pytest

import lipsync
import presenter

ROOT = pathlib.Path(__file__).resolve().parents[3]


def _wav(path, segments, sr=24000):
    """segments: [(duration_s, amplitude)] -> a voiced/silent test signal."""
    parts = []
    for dur, amp in segments:
        t = np.arange(int(dur * sr)) / sr
        parts.append(amp * np.sin(2 * np.pi * 180 * t) * (1 + 0.3 * np.sin(2 * np.pi * 5 * t)))
    x = (np.concatenate(parts) * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes(x.tobytes())
    return path


@pytest.mark.skipif(not (ROOT / "packages/characters/src/lipsync.ts").exists(), reason="monorepo packages/ not mounted")
def test_viseme_table_matches_typescript():
    ts = (ROOT / "packages/characters/src/lipsync.ts").read_text(encoding="utf-8")
    for v, op in lipsync.VISEME_OPEN.items():
        m = re.search(rf"\b{v}: \{{ open: ([0-9.]+)", ts)
        assert m, v
        assert float(m.group(1)) == pytest.approx(op), v
    assert set(lipsync.VISEMES) == set(lipsync.VISEME_OPEN)


def test_ipa_mapping():
    assert lipsync.ipa_to_visemes("mˈæp") == ["MBP", "EE_IH", "MBP"]
    assert lipsync.ipa_to_visemes("θˈɔːt") == ["TH", "OH_OW", "D_T_N"]
    assert lipsync.ipa_to_visemes("wˈaɪ") == ["WQ", "AH_AA", "EE_IH"]
    assert lipsync.ipa_to_visemes("fˈʊd") == ["F_V", "OH_OW", "D_T_N"]


def test_word_visemes_handles_numbers_and_fallback():
    assert len(lipsync.word_visemes("2024")) > 4          # espeak spells it out (or grapheme fallback)
    assert lipsync.word_visemes("...") == ()
    assert lipsync._grapheme_visemes("moon")[0] == "MBP"


def test_cues_rest_in_silence_and_follow_audio(tmp_path):
    wav = _wav(tmp_path / "v.wav", [(0.3, 0.0), (0.8, 0.6), (0.6, 0.0), (0.7, 0.6), (0.3, 0.0)])
    # Whisper-style spans that bleed over the pause (common in practice).
    words = [{"text": "hello", "start_s": 0.3, "end_s": 1.4}, {"text": "world", "start_s": 1.5, "end_s": 2.4}]
    cues = lipsync.build_cues(words, wav)
    assert cues[0][1] == "rest" and cues[-1][1] == "rest"
    assert all(cues[i][0] < cues[i + 1][0] for i in range(len(cues) - 1))
    def viseme_at(t):
        return [c for c in cues if c[0] <= t][-1][1]
    assert viseme_at(0.15) == "rest"               # leading silence
    assert viseme_at(1.45) == "rest"               # the real pause (1.1–1.7 s) closes the mouth
    assert viseme_at(0.6) != "rest"
    v = lipsync.validate(cues, wav)
    assert v["rest_in_pauses"] > 0.9
    assert v["open_in_speech"] > 0.6


def test_degrades_gracefully(tmp_path):
    wav = _wav(tmp_path / "v.wav", [(0.2, 0.0), (1.0, 0.6), (0.2, 0.0)])
    babble = lipsync.build_cues([], wav)           # no words: energy-driven
    assert any(v != "rest" for _, v, _ in babble)
    assert lipsync.build_cues([{"text": "hi", "start_s": 0.1, "end_s": 0.5}], None)  # no audio
    assert lipsync.beat_lipsync([], None) == "0:rest"
    assert lipsync.beat_lipsync([{"text": "x"}], tmp_path / "missing.wav") != ""   # bad input never raises


def test_format_round_trip_shape():
    s = lipsync.format_cues([(0.0, "rest", 1.0), (0.12, "AH_AA", 0.8), (0.3, "rest", 1.0)])
    assert s == "0:rest,0.12:AH_AA:0.8,0.3:rest"


def _beats():
    def b(arch, scene, emo, dur, words):
        return {"archetype": arch, "scene": scene, "emotion": emo, "duration_ms": dur,
                "word_times": [{"text": w, "start_s": 0.2 + i * 0.4, "end_s": 0.5 + i * 0.4} for i, w in enumerate(words)]}
    return [
        b("title_card", "hook", "urgent", 5000, "look at this strange creature".split()),
        b("text_over_dimmed", "insight", "serious", 7000, "first it has three hearts and blue blood".split()),
        b("list_card", "truth", "confident", 6000, "one two three".split()),
        b("broll_montage", "climax", "urgent", 4000, "it escapes".split()),
        b("text_over_dimmed", "tension", "tense", 6000, "but why does it hide".split()),
        b("text_over_dimmed", "payoff", "hopeful", 5000, "you now know the secret".split()),
    ]


def test_no_presenter_is_a_no_op():
    scene = {"beats": _beats()}
    before = json.dumps(scene, sort_keys=True)
    presenter.apply_presenter(scene, [], None)
    presenter.apply_presenter(scene, [], "none")
    assert json.dumps(scene, sort_keys=True) == before


def test_shot_policy():
    beats = _beats()
    auto = presenter.choose_shots(beats, "auto")
    assert auto[0] == "presenter" and auto[-1] == "presenter"     # intro + outro
    assert auto[2] == "off"                                        # never restages a content layout (list)
    assert auto[3] in ("corner", "off")                            # text-free footage: inset at most
    assert "presenter" not in [auto[i] for i in range(len(auto)) if beats[i]["archetype"] not in presenter.PRESENTER_OK]
    host = presenter.choose_shots(beats, "host")
    assert host.count("presenter") >= auto.count("presenter")
    minimal = presenter.choose_shots(beats, "minimal")
    assert minimal.count("presenter") == 2


def test_plan_is_deterministic_and_well_formed():
    s1 = {"beats": _beats()}
    s2 = {"beats": _beats()}
    presenter.apply_presenter(s1, [], "presenter_sam", "host")
    presenter.apply_presenter(s2, [], "presenter_sam", "host")
    assert json.dumps(s1) == json.dumps(s2)
    assert s1["cast"]["presenter"]["variant"] == "presenter_sam"
    prev = None
    for b in s1["beats"]:
        p = b["presenter"]
        if p["shot"] == "off":
            continue
        dur = b["duration_ms"] / 1000
        acts = p["actions"]
        for a, nxt in zip(acts, acts[1:]):
            assert nxt["at"] >= a["at"] + presenter.GESTURE_LEN.get(a["name"], 1.5)   # no overlap
        for a in acts:
            assert 0 <= a["at"] and a["at"] + presenter.GESTURE_LEN.get(a["name"], 1.5) <= dur
        if prev and acts:
            assert acts[0]["name"] != prev[-1]["name"]                                   # no back-to-back repeats
        prev = acts or prev
    # Lexical match: the beat that says "first" counts on its fingers; "look" presents.
    assert any(a["name"] == "count" for a in s1["beats"][1]["presenter"]["actions"])
    assert any(a["name"] in ("present", "wave") for a in s1["beats"][0]["presenter"]["actions"])
    assert s1["beats"][4]["presenter"]["expression"] in ("thinking", "worried")


def test_unknown_variant_falls_back():
    s = {"beats": _beats()}
    presenter.apply_presenter(s, [], "bogus")
    assert s["cast"]["presenter"]["variant"] == "presenter"


RUNS = pathlib.Path(__file__).resolve().parents[1] / "workspace" / "runs"


@pytest.mark.skipif(not any(RUNS.glob("*/beat_0.wav")), reason="no generated runs with real voiceover")
def test_real_voiceover_alignment():
    """Against REAL generated Kokoro voiceover + Whisper timings."""
    checked = 0
    for run in sorted(RUNS.glob("*"))[-6:]:
        scene_p = run / "scene.json"
        if not scene_p.exists() or not (run / "beat_0.wav").exists():
            continue
        scene = json.loads(scene_p.read_text(encoding="utf-8"))
        for i, b in enumerate(scene.get("beats", [])[:3]):
            wav = run / f"beat_{i}.wav"
            if not wav.exists() or not b.get("word_times"):
                continue
            cues = lipsync.build_cues(b["word_times"], wav)
            v = lipsync.validate(cues, wav)
            assert v["best_corr"] > 0.3, (run.name, i, v)
            assert abs(v["lag_ms"]) <= 120, (run.name, i, v)
            assert v["rest_in_pauses"] > 0.8, (run.name, i, v)
            checked += 1
    assert checked > 0


def _long_beat(scene, emo, dur_s, energy=None):
    n = int(dur_s / 0.4) - 1
    b = {"archetype": "text_over_dimmed", "scene": scene, "emotion": emo, "duration_ms": int(dur_s * 1000),
         "word_times": [{"text": "word", "start_s": 0.2 + i * 0.4, "end_s": 0.5 + i * 0.4} for i in range(n)]}
    if energy:
        b["energy"] = energy
    return b


def test_no_gesture_repeats_within_a_beat():
    # Long hook beat (11 s, continuous speech): the pool must not wrap around.
    for scene in ("hook", "insight", "cta"):
        acts = presenter._plan_gestures(_long_beat(scene, "urgent", 11.0), 0, [], "presenter", "excited")
        names = [a["name"] for a in acts]
        assert len(names) == len(set(names)), names
        assert len(names) >= 3


def test_sombre_beats_get_calm_gestures():
    for emo in ("melancholic", "anxious"):
        b = _long_beat("hook", emo, 7.0)
        expr = presenter._expression(b)
        assert expr in presenter.SOMBRE_EXPRESSIONS
        acts = presenter._plan_gestures(b, 0, [], "presenter", expr)
        assert acts and all(a["name"] in presenter.CALM_OK for a in acts), acts
    # Low energy alone is enough to calm the presenter down.
    acts = presenter._plan_gestures(_long_beat("cta", "confident", 7.0, "low"), 3, [], "presenter", "happy")
    assert all(a["name"] in presenter.CALM_OK for a in acts), acts


def test_serious_hook_is_not_excited():
    assert presenter._expression({"scene": "hook", "emotion": "serious"}) == "focused"
    assert presenter._expression({"scene": "hook", "emotion": "urgent"}) == "excited"
    assert presenter._expression({"scene": "hook", "emotion": ""}) == "excited"
