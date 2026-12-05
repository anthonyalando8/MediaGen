"""
lipsync.py — audio-driven viseme cues for the character presenter.

Input : one beat's voiceover WAV + its Whisper word timings (beat-relative
        seconds, i.e. seconds into that WAV — see scene_export/timeline).
Output: a compact cue string "t:viseme[:amp],..." (t = seconds into the WAV)
        that the editor's character kind (packages/characters/src/lipsync.ts)
        resolves at render time against wherever the VO clip sits on the
        timeline.

Pipeline
--------
1. Phonemes: each word -> IPA via the espeak backend Kokoro already ships
   (kokoro_onnx.tokenizer.Tokenizer.phonemize — handles numbers, names,
   compounds). If that's unavailable, a small grapheme fallback.
2. IPA -> Preston Blair visemes (the MediaGen set, so its PHONEME_TO_VISEME
   semantics carry over).
3. Timing: phonemes spread across the Whisper word span, vowels weighted
   longer than consonants; adjacent duplicates merged.
4. Audio gating: a 10 ms RMS envelope of the REAL recording closes the mouth
   wherever the voice is actually silent (Whisper word spans often bleed over
   pauses/breaths) and scales openness with loudness ("amp").

Degrades gracefully: no words -> envelope-only "babble" (open/close on
energy); no audio -> word-timing-only cues; nothing -> "" (mouth at rest).
"""
from __future__ import annotations

import pathlib
import re
from functools import lru_cache

VISEMES = ("rest", "MBP", "F_V", "TH", "EE_IH", "AH_AA", "EH", "OH_OW", "WQ", "D_T_N")

# Multi-char IPA units first (diphthongs/affricates), then single chars.
_IPA_UNITS: list[tuple[str, list[str]]] = [
    ("aɪ", ["AH_AA", "EE_IH"]), ("aʊ", ["AH_AA", "WQ"]), ("ɔɪ", ["OH_OW", "EE_IH"]),
    ("eɪ", ["EH", "EE_IH"]), ("oʊ", ["OH_OW", "WQ"]), ("əʊ", ["OH_OW", "WQ"]),
    ("tʃ", ["D_T_N"]), ("dʒ", ["D_T_N"]), ("ɜː", ["EH"]), ("ɑː", ["AH_AA"]), ("ɔː", ["OH_OW"]),
    ("iː", ["EE_IH"]), ("uː", ["WQ"]),
]
_IPA_CHAR: dict[str, str] = {
    # vowels
    "a": "AH_AA", "ɑ": "AH_AA", "ɐ": "AH_AA", "ʌ": "AH_AA", "æ": "EE_IH",
    "e": "EH", "ɛ": "EH", "ə": "EH", "ɚ": "EH", "ɜ": "EH", "ᵻ": "EE_IH",
    "i": "EE_IH", "ɪ": "EE_IH", "y": "EE_IH",
    "o": "OH_OW", "ɔ": "OH_OW", "ɒ": "OH_OW", "ʊ": "OH_OW", "u": "WQ",
    # consonants
    "m": "MBP", "b": "MBP", "p": "MBP",
    "f": "F_V", "v": "F_V",
    "θ": "TH", "ð": "TH",
    "t": "D_T_N", "d": "D_T_N", "n": "D_T_N", "l": "D_T_N", "s": "D_T_N", "z": "D_T_N",
    "ʃ": "D_T_N", "ʒ": "D_T_N", "k": "D_T_N", "g": "D_T_N", "ɡ": "D_T_N", "ŋ": "D_T_N",
    "ɾ": "D_T_N", "ʔ": "D_T_N", "x": "D_T_N", "ç": "D_T_N",
    "h": "AH_AA", "j": "EE_IH", "w": "WQ", "ɹ": "EH", "r": "EH",
}
_VOWEL_VISEMES = {"AH_AA", "EH", "EE_IH", "OH_OW", "WQ"}
_IGNORE = set("ˈˌːˑ.‿- ʲ̃ ̩")

# Grapheme fallback (no espeak): crude but keeps the mouth roughly honest.
_GRAPH: list[tuple[str, str]] = [
    ("th", "TH"), ("sh", "D_T_N"), ("ch", "D_T_N"), ("ph", "F_V"), ("oo", "WQ"), ("ee", "EE_IH"),
    ("ou", "AH_AA"), ("ow", "OH_OW"), ("ai", "EH"), ("ay", "EH"), ("ea", "EE_IH"),
]
_GRAPH_CHAR = {
    "a": "AH_AA", "e": "EH", "i": "EE_IH", "o": "OH_OW", "u": "WQ", "y": "EE_IH",
    "m": "MBP", "b": "MBP", "p": "MBP", "f": "F_V", "v": "F_V", "w": "WQ", "r": "EH", "h": "AH_AA",
}


@lru_cache(maxsize=1)
def _tokenizer():
    try:
        from kokoro_onnx.tokenizer import Tokenizer
        return Tokenizer()
    except Exception:   # pragma: no cover — environment without kokoro/espeak
        return None


@lru_cache(maxsize=4096)
def word_visemes(word: str) -> tuple[str, ...]:
    """Viseme sequence for one word (IPA via espeak when available)."""
    w = re.sub(r"[^\w'’-]", "", word).strip("-'’")
    if not w:
        return ()
    tok = _tokenizer()
    if tok is not None:
        try:
            ipa = tok.phonemize(w, lang="en-us")
            seq = ipa_to_visemes(ipa)
            if seq:
                return tuple(seq)
        except Exception:
            pass
    return tuple(_grapheme_visemes(w.lower()))


def ipa_to_visemes(ipa: str) -> list[str]:
    out: list[str] = []
    i = 0
    s = ipa.strip()
    while i < len(s):
        ch = s[i]
        if ch in _IGNORE:
            i += 1
            continue
        for unit, vs in _IPA_UNITS:
            if s.startswith(unit, i):
                out.extend(vs)
                i += len(unit)
                break
        else:
            v = _IPA_CHAR.get(ch)
            if v:
                out.append(v)
            i += 1
    return out


def _grapheme_visemes(w: str) -> list[str]:
    out: list[str] = []
    i = 0
    while i < len(w):
        for g, v in _GRAPH:
            if w.startswith(g, i):
                out.append(v)
                i += len(g)
                break
        else:
            c = w[i]
            if c.isalpha():
                out.append(_GRAPH_CHAR.get(c, "D_T_N"))
            elif c.isdigit():
                out.append("EH")
            i += 1
    # collapse doubled letters ("ll", "ss")
    return [v for j, v in enumerate(out) if j == 0 or v != out[j - 1]]


# ── Audio envelope ──────────────────────────────────────────────────────────

ENV_HOP = 0.01   # seconds per envelope frame


def rms_envelope(wav_path: pathlib.Path | str) -> tuple[list[float], float] | None:
    """(normalised 10 ms RMS envelope, duration_s) or None if unreadable."""
    try:
        import numpy as np
        import soundfile as sf
        data, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    except Exception:
        return None
    x = data.mean(axis=1)
    if x.size == 0:
        return None
    hop = max(1, int(sr * ENV_HOP))
    n = x.size // hop
    if n == 0:
        return None
    frames = x[: n * hop].reshape(n, hop)
    rms = (frames ** 2).mean(axis=1) ** 0.5
    ref = float(np.percentile(rms, 95)) or 1.0
    env = (rms / ref).clip(0, 2.0)
    # light smoothing (30 ms)
    k = np.ones(3) / 3
    env = np.convolve(env, k, mode="same")
    return [float(v) for v in env], x.size / sr


def _env_at(env: list[float], t: float, span: float = 0.05) -> float:
    a = max(0, int(t / ENV_HOP))
    b = max(a + 1, int((t + span) / ENV_HOP))
    seg = env[a:b]
    return max(seg) if seg else 0.0


SILENCE = 0.1    # envelope level (fraction of p95) treated as silence


# ── Cue building ────────────────────────────────────────────────────────────

def build_cues(words: list[dict], wav_path: pathlib.Path | str | None = None) -> list[tuple[float, str, float]]:
    """
    words: [{"text","start_s","end_s"}] in seconds INTO THE WAV.
    Returns [(t, viseme, amp)] sorted, starting and ending at rest.
    """
    envd = rms_envelope(wav_path) if wav_path else None
    env = envd[0] if envd else None
    cues: list[tuple[float, str, float]] = [(0.0, "rest", 1.0)]

    ws = sorted((w for w in words if isinstance(w.get("start_s"), (int, float)) and isinstance(w.get("end_s"), (int, float))),
                key=lambda w: w["start_s"])
    if not ws and env:
        return _babble(env)

    for idx, w in enumerate(ws):
        s, e = float(w["start_s"]), float(w["end_s"])
        if e - s < 0.04:
            e = s + 0.04
        seq = list(word_visemes(str(w.get("text", ""))))
        if not seq:
            continue
        weights = [2.0 if v in _VOWEL_VISEMES else (0.9 if v == "MBP" else 1.0) for v in seq]
        tot = sum(weights)
        t = s
        for v, wt in zip(seq, weights):
            cues.append((t, v, 1.0))
            t += (e - s) * wt / tot
        nxt = ws[idx + 1]["start_s"] if idx + 1 < len(ws) else None
        if nxt is None or nxt - e > 0.09:
            cues.append((e, "rest", 1.0))

    # Audio gating + loudness: close the mouth where the recording is silent.
    if env:
        gated: list[tuple[float, str, float]] = []
        for t, v, _ in cues:
            if v == "rest":
                gated.append((t, v, 1.0))
                continue
            lvl = _env_at(env, t, 0.06)
            if lvl < SILENCE:
                gated.append((t, "rest", 1.0))
            else:
                amp = max(0.55, min(1.25, 0.45 + 0.7 * lvl))
                gated.append((t, v, amp))
        # Close the mouth inside long silent stretches that fall within a word span.
        cues = _insert_pauses(gated, env)

    return _merge(cues)


def _insert_pauses(cues: list[tuple[float, str, float]], env: list[float]) -> list[tuple[float, str, float]]:
    out = list(cues)
    run_start = None
    for i, v in enumerate(env + [1.0]):
        t = i * ENV_HOP
        if v < SILENCE:
            if run_start is None:
                run_start = t
        else:
            if run_start is not None and t - run_start >= 0.12:
                out.append((run_start + 0.02, "rest", 1.0))
                # resume the viseme that was active when the voice comes back
                prev = [c for c in cues if c[0] <= t and c[1] != "rest"]
                if prev:
                    out.append((t, prev[-1][1], prev[-1][2]))
            run_start = None
    out.sort(key=lambda c: c[0])
    return out


def _babble(env: list[float]) -> list[tuple[float, str, float]]:
    """No words: open/close on energy so the mouth still follows the voice."""
    cues = [(0.0, "rest", 1.0)]
    cycle = ("AH_AA", "EH", "OH_OW", "D_T_N", "EE_IH", "MBP")
    k = 0
    for i in range(0, len(env), 12):   # every 120 ms
        lvl = max(env[i:i + 12] or [0])
        if lvl < SILENCE:
            cues.append((i * ENV_HOP, "rest", 1.0))
        else:
            cues.append((i * ENV_HOP, cycle[k % len(cycle)], max(0.55, min(1.2, 0.45 + 0.7 * lvl))))
            k += 1
    return _merge(cues)


def _merge(cues: list[tuple[float, str, float]]) -> list[tuple[float, str, float]]:
    cues = sorted(cues, key=lambda c: c[0])
    out: list[tuple[float, str, float]] = []
    for t, v, a in cues:
        if out and abs(t - out[-1][0]) < 0.012:
            out[-1] = (out[-1][0], v, round(a, 2))    # same instant: later wins
            continue
        if out and out[-1][1] == v:
            continue
        out.append((round(t, 3), v, round(a, 2)))
    if not out or out[-1][1] != "rest":
        out.append(((out[-1][0] + 0.12) if out else 0.0, "rest", 1.0))
    return out


def format_cues(cues: list[tuple[float, str, float]]) -> str:
    parts = []
    for t, v, a in cues:
        parts.append(f"{t:g}:{v}" if abs(a - 1.0) < 1e-6 else f"{t:g}:{v}:{a:g}")
    return ",".join(parts)


def beat_lipsync(words: list[dict], wav_path: pathlib.Path | str | None) -> str:
    """Cue string for one beat's VO (possibly empty)."""
    try:
        return format_cues(build_cues(words or [], wav_path))
    except Exception:   # never fail a generation over lip-sync
        return ""


# ── Validation against the recording ───────────────────────────────────────

# Speech-mouth openness per viseme — mirrors VISEME_SHAPES[*].open in
# packages/characters/src/lipsync.ts (kept in sync by test_presenter_lipsync).
VISEME_OPEN = {"rest": 0.0, "MBP": 0.0, "F_V": 0.2, "TH": 0.24, "EE_IH": 0.3, "AH_AA": 0.9,
               "EH": 0.52, "OH_OW": 0.58, "WQ": 0.3, "D_T_N": 0.27}


def openness_series(cues: list[tuple[float, str, float]], n: int, hop: float = ENV_HOP) -> list[float]:
    """Mouth openness sampled every `hop` s (the renderer's 40 ms lead included)."""
    out = []
    j = 0
    for i in range(n):
        t = i * hop + 0.04
        while j + 1 < len(cues) and cues[j + 1][0] <= t:
            j += 1
        c = cues[j] if cues and cues[0][0] <= t else (0.0, "rest", 1.0)
        out.append(VISEME_OPEN.get(c[1], 0.0) * c[2])
    return out


def validate(cues: list[tuple[float, str, float]], wav_path: pathlib.Path | str) -> dict:
    """
    Objective lip-sync check against the real audio:
      corr      Pearson r between mouth openness and the voice's RMS envelope
      lag_ms    shift of openness that maximises that correlation (+ = mouth late)
      rest_in_silence  fraction of clearly silent 10 ms frames with a closed mouth
      open_in_speech   fraction of clearly voiced frames with an open mouth
    """
    import numpy as np
    envd = rms_envelope(wav_path)
    if not envd:
        return {}
    env = np.array(envd[0])
    op = np.array(openness_series(cues, len(env)))
    def corr(a, b):
        if a.std() < 1e-9 or b.std() < 1e-9:
            return 0.0
        return float(np.corrcoef(a, b)[0, 1])
    best_lag, best = 0, -2.0
    for lag in range(-20, 21):   # ±200 ms
        if lag >= 0:
            r = corr(op[lag:], env[: len(env) - lag])
        else:
            r = corr(op[:lag], env[-lag:])
        if r > best:
            best, best_lag = r, lag
    # Real pauses: silent runs >= 120 ms (shorter silent gaps are stop
    # closures INSIDE words, where a slightly parted mouth is correct),
    # trimmed by the 70 ms viseme cross-fade at each edge.
    quiet = env < SILENCE * 0.8
    silent = np.zeros_like(quiet)
    i = 0
    while i < len(quiet):
        if quiet[i]:
            j = i
            while j < len(quiet) and quiet[j]:
                j += 1
            if j - i >= 12:
                silent[i + 7: j - 6] = True   # minus xfade-out and the 40 ms anticipation
            i = j
        else:
            i += 1
    voiced = env > 0.35
    return {
        "corr": round(corr(op, env), 3),
        "best_corr": round(best, 3),
        "lag_ms": best_lag * 10,
        "rest_in_pauses": round(float((op[silent] < 0.05).mean()) if silent.any() else 1.0, 3),
        "open_in_speech": round(float((op[voiced] > 0.05).mean()) if voiced.any() else 1.0, 3),
        "duration_s": round(envd[1], 2),
    }
