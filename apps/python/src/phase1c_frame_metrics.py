"""Compute deterministic Phase 1C pixel parity and motion metrics."""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops

POINTS = (
    "before_entry", "during_entry", "settled", "mid_beat",
    "internal_event", "exit", "transition_overlap",
)


def rgb(path: Path, size: tuple[int, int] | None = None) -> np.ndarray:
    image = Image.open(path).convert("RGB")
    if size is not None and image.size != size:
        image = image.resize(size, Image.Resampling.LANCZOS)
    return np.asarray(image, dtype=np.float32)


def metrics(a: np.ndarray, b: np.ndarray) -> dict[str, float]:
    delta = a - b
    mse = float(np.mean(delta * delta))
    return {
        "mae_0_255": round(float(np.mean(np.abs(delta))), 4),
        "rmse_0_255": round(math.sqrt(mse), 4),
        "psnr_db": round(99.0 if mse == 0 else 10 * math.log10((255 * 255) / mse), 4),
        "changed_pixel_fraction": round(float(np.mean(np.any(np.abs(delta) >= 2, axis=2))), 6),
    }


def main(repo: Path, fixture: str) -> None:
    directory = repo / "artifacts" / "motion-phase1c" / fixture
    comparisons: dict[str, dict[str, float]] = {}
    for point in POINTS:
        preview_path = directory / f"preview-{point}.png"
        decoded_path = directory / f"decoded-{point}.png"
        preview = rgb(preview_path, (270, 480))
        decoded = rgb(decoded_path)
        comparisons[point] = metrics(preview, decoded)
        diff = ImageChops.difference(
            Image.open(preview_path).convert("RGB").resize((270, 480), Image.Resampling.LANCZOS),
            Image.open(decoded_path).convert("RGB"),
        )
        diff.save(directory / f"diff-{point}.png")

    preview_motion: dict[str, dict[str, float]] = {}
    decoded_motion: dict[str, dict[str, float]] = {}
    for left, right in zip(POINTS, POINTS[1:]):
        key = f"{left}_to_{right}"
        preview_motion[key] = metrics(rgb(directory / f"preview-{left}.png"), rgb(directory / f"preview-{right}.png"))
        decoded_motion[key] = metrics(rgb(directory / f"decoded-{left}.png"), rgb(directory / f"decoded-{right}.png"))

    video_motion: dict[str, dict[str, float]] = {}
    if fixture == "short":
        names = ("video-20.5", "video-21.0", "video-21.5", "video-22.5")
        for left, right in zip(names, names[1:]):
            video_motion[f"{left}_to_{right}"] = metrics(rgb(directory / f"{left}.png"), rgb(directory / f"{right}.png"))

    result = {
        "fixture": fixture,
        "preview_vs_decoded": comparisons,
        "preview_motion": preview_motion,
        "decoded_motion": decoded_motion,
        "video_motion": video_motion,
    }
    (directory / "frame-metrics.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2])
