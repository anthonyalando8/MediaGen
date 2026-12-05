"""Unresolved sequential-cut layers must not leave black windows in a beat."""
from src.scene_export import _close_unresolved_cut_gaps


def _cut(start, end, asset_id=None):
    layer = {"role": "background", "source": {"query": "octopus"}, "fit": "cover", "in": start, "out": end}
    if asset_id:
        layer["asset_id"] = asset_id
    return layer


def _windows(layers):
    return [(l["in"], l["out"], l.get("asset_id")) for l in layers]


def test_trailing_unresolved_cut_extends_previous():
    layers = [_cut(0, 100, "a"), _cut(100, 200, "b"), _cut(200, 300)]
    assert _windows(_close_unresolved_cut_gaps(layers)) == [(0, 100, "a"), (100, 300, "b")]


def test_middle_unresolved_cut_extends_previous():
    layers = [_cut(0, 100, "a"), _cut(100, 200), _cut(200, 300, "c")]
    assert _windows(_close_unresolved_cut_gaps(layers)) == [(0, 200, "a"), (200, 300, "c")]


def test_leading_unresolved_cuts_pull_next_back():
    layers = [_cut(0, 100), _cut(100, 200), _cut(200, 300, "c")]
    assert _windows(_close_unresolved_cut_gaps(layers)) == [(0, 300, "c")]


def test_all_resolved_or_none_resolved_unchanged():
    resolved = [_cut(0, 100, "a"), _cut(100, 200, "b")]
    assert _close_unresolved_cut_gaps(resolved) == resolved
    unresolved = [_cut(0, 100), _cut(100, 200)]
    assert _close_unresolved_cut_gaps(unresolved) == unresolved


def test_text_and_unwindowed_layers_untouched():
    text = {"role": "text", "text": "HI", "in": 0, "out": 300}
    layers = [text, _cut(0, 150, "a"), _cut(150, 300)]
    result = _close_unresolved_cut_gaps(layers)
    assert result[0] is text
    assert _windows(result[1:]) == [(0, 300, "a")]
