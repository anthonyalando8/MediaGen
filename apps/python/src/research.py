"""
research.py — lightweight factual grounding for script generation.

Until now the script LLM received nothing but the topic string, so every
specific (a date, a ship's name, a figure) was the model's guess. This module
fetches a few relevant paragraphs from Wikipedia's public API (no key, one or
two HTTP requests) and returns them as plain-text "source notes" that
storycraft.storycraft_block() puts in the prompt.

Design constraints:
  * never raises and never blocks long: any failure → "" (the prompt then
    tells the model not to invent precise specifics);
  * relevance-gated: a page is used only if it actually covers the topic's
    content words, so a product pitch or an invented premise gets no notes
    rather than misleading ones;
  * a long topic (an ingested source brief, see ingest.py) IS the source —
    no lookup;
  * config.yaml `research: {enabled, max_chars, timeout_s}`; absent block =
    enabled with defaults; `enabled: false` turns it off.
"""
from __future__ import annotations

import json
import pathlib
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from functools import lru_cache

import yaml

API = "https://en.wikipedia.org/w/api.php"
UA = "SeaBytes/1.0 (local video script grounding)"
_STOP = set("""a an the and or but so of to in on at for with by from as is are was were be it its this that why how
what who when where which do does did can could would should will about into over after before more most very
your you my our their facts weird top best ways things""".split())


def _cfg() -> dict:
    p = pathlib.Path("config.yaml")
    try:
        cfg = (yaml.safe_load(p.read_text(encoding="utf-8")) or {}) if p.exists() else {}
    except Exception:
        cfg = {}
    r = cfg.get("research") or {}
    return {"enabled": r.get("enabled", True), "max_chars": int(r.get("max_chars", 2200)),
            "timeout_s": float(r.get("timeout_s", 6))}


def _get(params: dict, timeout: float) -> dict:
    url = API + "?" + urllib.parse.urlencode({**params, "format": "json", "formatversion": 2})
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 2:
                raise
            time.sleep(2.0 * (attempt + 1))  # rate limited: back off politely
    return {}


def topic_terms(topic: str) -> set[str]:
    words = re.findall(r"[a-z0-9]+", (topic or "").lower())
    # Years count; list counts ("5 weird facts") don't.
    return {w for w in words if w not in _STOP and len(w) > 2 and not (w.isdigit() and len(w) < 4)}


def search_query(topic: str) -> str:
    """The topic's content words in their original order — 'weird facts'
    and list counts only pull in noise (e.g. "Weird Al" Yankovic)."""
    terms = topic_terms(topic)
    seen, out = set(), []
    for w in re.findall(r"[A-Za-z0-9']+", topic or ""):
        lw = w.lower().strip("'")
        if lw in terms and lw not in seen:
            seen.add(lw)
            out.append(w)
    return " ".join(out) or topic


def _stem(w: str) -> str:
    """Crude suffix strip so salty/salt, floods/flood, lookouts/lookout match."""
    for suf in ("ings", "ing", "ies", "es", "ed", "s", "y"):
        if len(w) > len(suf) + 3 and w.endswith(suf):
            return w[: -len(suf)]
    return w


def coverage(terms: set[str], text: str) -> float:
    """Share of the topic's content words that appear in `text` (crude stems)."""
    if not terms:
        return 0.0
    have = {_stem(w) for w in re.findall(r"[a-z0-9]+", text.lower())}
    return sum(1 for t in terms if _stem(t) in have) / len(terms)


_WORK_WORDS = {"song", "single", "album", "band", "film", "movie", "novel", "book", "episode", "game", "series",
               "show", "musical", "opera", "painting", "poem"}
_WORK_RE = re.compile(r"\b(?:is|was) an? (?:[\w-]+ ){0,4}(?:song|single|album|EP|band|film|movie|novel|book|episode|"
                      r"video game|television series|TV series|musical|opera|painting|poem)\b", re.I)


def _is_creative_work(text: str) -> bool:
    """The page's first sentence says it is about a song, film, novel…"""
    first = (text or "").strip().split(". ", 1)[0]
    return bool(_WORK_RE.search(first))


def select_passages(terms: set[str], pages: list[tuple[str, str]], max_chars: int) -> str:
    """Keep the paragraphs that mention the topic most, in page order, up to
    max_chars. Pages whose text covers < 50% of the topic terms are dropped."""
    out: list[str] = []
    used = 0
    years = {t for t in terms if re.fullmatch(r"1[0-9]{3}|20[0-9]{2}", t)}
    for n, (title, text) in enumerate(pages):
        if coverage(terms, title + " " + text) < 0.5:
            continue
        if _is_creative_work(text) and not (terms & _WORK_WORDS):
            # "Why the ocean is salty" → "Ocean Breathes Salty" (a song): the
            # title matches every topic word but the page is about the work.
            continue
        # The lead page must be ABOUT the topic: its title shares a topic
        # word (or the text covers nearly all of them), and any year in the
        # topic appears in it. Otherwise an invented premise ("the keeper who
        # saved a ship in 1911") matches some unrelated real lighthouse, and
        # the notes would push the model to conflate the two.
        if n == 0 or not out:
            title_hit = coverage(terms, title) > 0
            if not (title_hit or coverage(terms, text) >= 0.8):
                return ""
            if years and not all(y in text for y in years):
                return ""
        paras = [p.strip() for p in text.split("\n") if len(p.strip()) > 80 and not p.strip().startswith("==")]
        scored = sorted(range(len(paras)), key=lambda i: (-coverage(terms, paras[i]), i))
        keep = sorted(scored[: max(3, len(paras) // 3)])
        block = [f"[{title}]"]
        for i in keep:
            p = paras[i]
            if used + len(p) > max_chars:
                p = p[: max(0, max_chars - used)].rsplit(". ", 1)[0] + "."
            if len(p) < 60:
                break
            block.append(p)
            used += len(p)
            if used >= max_chars:
                break
        if len(block) > 1:
            out.append("\n".join(block))
        if used >= max_chars:
            break
    return "\n\n".join(out)


@lru_cache(maxsize=64)
def research_notes(topic: str) -> str:
    """Plain-text source notes for `topic`, or "" when unavailable/irrelevant."""
    cfg = _cfg()
    if not cfg["enabled"] or not topic or len(topic) > 300:
        return ""
    terms = topic_terms(topic)
    if not terms:
        return ""
    try:
        hits = _get({"action": "query", "list": "search", "srsearch": search_query(topic), "srlimit": 3}, cfg["timeout_s"])
        titles = [h["title"] for h in (hits.get("query") or {}).get("search", [])][:2]
        if not titles:
            return ""
        pages = []
        for t in titles:  # full-text extracts come back one page per request
            # No `exchars`: the API caps it at 1,200 characters (the intro
            # only). The full plain-text extract is trimmed locally instead.
            ex = _get({"action": "query", "prop": "extracts", "explaintext": 1, "exsectionformat": "plain",
                       "titles": t}, cfg["timeout_s"])
            pages += [(p.get("title", ""), (p.get("extract", "") or "")[:30000])
                      for p in (ex.get("query") or {}).get("pages", [])]
        notes = select_passages(terms, pages, cfg["max_chars"])
        print(f"[research] {len(notes)} chars of notes from {[t for t, _ in pages]}" if notes
              else f"[research] no relevant source for {topic!r}")
        return notes
    except Exception as e:  # network, JSON, anything — grounding is optional
        print(f"[research] skipped ({type(e).__name__}: {e})")
        return ""
