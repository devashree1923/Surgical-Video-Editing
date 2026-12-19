"""Video analysis helpers used by the browser editor's background jobs."""

from __future__ import annotations

import math
import os
from functools import lru_cache
from pathlib import Path
from typing import Callable, Iterator


ProgressCallback = Callable[[int, str], None]


def _sample_frames(video_path: Path, interval_seconds: float) -> Iterator[tuple[float, object, float]]:
    import cv2

    capture = cv2.VideoCapture(str(video_path))
    if not capture.isOpened():
        raise ValueError("Could not open this video for analysis.")
    fps = capture.get(cv2.CAP_PROP_FPS)
    frame_count = capture.get(cv2.CAP_PROP_FRAME_COUNT)
    duration = frame_count / fps if fps and frame_count else 0.0
    if not math.isfinite(duration) or duration <= 0:
        capture.release()
        raise ValueError("Could not read this video's duration for analysis.")
    try:
        sample_count = max(1, math.ceil(duration / interval_seconds))
        for index in range(sample_count):
            time_seconds = min(index * interval_seconds, max(0.0, duration - 0.001))
            capture.set(cv2.CAP_PROP_POS_MSEC, time_seconds * 1000)
            ok, frame = capture.read()
            if ok:
                yield time_seconds, frame, duration
    finally:
        capture.release()


def _coalesce_flagged(points: list[dict], interval_seconds: float, duration: float) -> list[dict[str, float]]:
    intervals: list[dict[str, float]] = []
    current_start: float | None = None
    current_end = 0.0
    for point in points:
        if point["flagged"]:
            if current_start is None:
                current_start = point["time_sec"]
            current_end = min(duration, point["time_sec"] + interval_seconds)
        elif current_start is not None:
            intervals.append({"start": current_start, "end": current_end})
            current_start = None
    if current_start is not None:
        intervals.append({"start": current_start, "end": current_end})
    return intervals


def analyze_red_area(
    video_path: Path,
    interval_seconds: float,
    threshold_percent: float,
    progress: ProgressCallback,
) -> dict:
    """Estimate red-colored pixel area; this is a color heuristic, not an ML model."""
    import cv2
    import numpy as np

    points: list[dict] = []
    duration = 0.0
    sample_count = 0
    for index, (time_seconds, frame, duration) in enumerate(
        _sample_frames(video_path, interval_seconds), start=1
    ):
        hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
        low_red = cv2.inRange(hsv, np.array([0, 60, 30]), np.array([10, 255, 255]))
        high_red = cv2.inRange(hsv, np.array([170, 60, 30]), np.array([180, 255, 255]))
        red_mask = cv2.bitwise_or(low_red, high_red)
        red_percent = float(cv2.countNonZero(red_mask) * 100.0 / red_mask.size)
        points.append(
            {
                "time_sec": round(time_seconds, 2),
                "red_area_percent": round(red_percent, 2),
                "flagged": red_percent >= threshold_percent,
            }
        )
        sample_count = index
        progress(index, f"Estimating red-color area ({index} samples)")

    if not points:
        raise ValueError("No frames could be sampled for the red-color estimate.")
    values = [point["red_area_percent"] for point in points]
    return {
        "sample_interval_sec": interval_seconds,
        "threshold_percent": threshold_percent,
        "average_percent": round(sum(values) / len(values), 2),
        "peak_percent": round(max(values), 2),
        "sample_count": sample_count,
        "points": points,
        "suggested_segments": _coalesce_flagged(points, interval_seconds, duration),
        "video_duration_sec": round(duration, 2),
    }


@lru_cache(maxsize=2)
def _load_yolo(model_path: str):
    from ultralytics import YOLO

    return YOLO(model_path)


def detect_instruments(
    video_path: Path,
    interval_seconds: float,
    progress: ProgressCallback,
) -> dict:
    import cv2

    model_path = Path(
        os.getenv(
            "INSTRUMENT_MODEL_PATH",
            str(Path(__file__).resolve().parent / "model" / "best.pt"),
        )
    )
    if not model_path.is_file():
        raise FileNotFoundError(f"Instrument model checkpoint not found: {model_path}")
    model = _load_yolo(str(model_path))
    detections: list[dict] = []
    duration = 0.0
    sample_count = 0
    for index, (time_seconds, frame, duration) in enumerate(
        _sample_frames(video_path, interval_seconds), start=1
    ):
        result = model.predict(frame, imgsz=640, conf=0.55, verbose=False)[0]
        boxes = result.boxes
        if boxes is not None:
            for box in boxes:
                class_id = int(box.cls[0].item())
                names = result.names
                label = names.get(class_id, str(class_id)) if isinstance(names, dict) else names[class_id]
                coordinates = [round(float(value), 4) for value in box.xyxy[0].tolist()]
                detections.append(
                    {
                        "time_sec": round(time_seconds, 2),
                        "label": str(label),
                        "confidence": round(float(box.conf[0].item()), 4),
                        "box_xyxy": coordinates,
                    }
                )
        sample_count = index
        progress(index, f"Detecting instruments ({index} samples)")

    return {
        "sample_interval_sec": interval_seconds,
        "confidence_threshold": 0.55,
        "sample_count": sample_count,
        "detection_count": len(detections),
        "detections": detections,
        "video_duration_sec": round(duration, 2),
    }


@lru_cache(maxsize=1)
def _load_summary_model():
    import torch
    from torchvision.models import ResNet18_Weights, resnet18

    weights = ResNet18_Weights.DEFAULT
    model = resnet18(weights=weights, progress=False)
    model.fc = torch.nn.Identity()
    model.eval()
    return model, weights.transforms()


def _summary_segments(keyframes: list[float], duration: float, requested_seconds: float) -> list[dict[str, float]]:
    if not keyframes:
        return []
    target = min(duration, max(1.0, requested_seconds))
    window = max(0.25, target / len(keyframes))
    ranges: list[list[float]] = []
    for keyframe in keyframes:
        start = max(0.0, keyframe - window / 2)
        end = min(duration, start + window)
        start = max(0.0, end - window)
        if ranges and start <= ranges[-1][1]:
            ranges[-1][1] = max(ranges[-1][1], end)
        else:
            ranges.append([start, end])
    return [{"start": round(start, 2), "end": round(end, 2)} for start, end in ranges]


def summarize_keyframes(
    video_path: Path,
    interval_seconds: float,
    summary_percent: float,
    progress: ProgressCallback,
) -> dict:
    import cv2
    import numpy as np
    import torch
    from PIL import Image
    from sklearn.mixture import GaussianMixture

    model, transform = _load_summary_model()
    model.to("cpu")
    features: list[np.ndarray] = []
    times: list[float] = []
    pending_images: list[object] = []
    pending_times: list[float] = []
    duration = 0.0
    sample_count = 0

    def encode_pending() -> None:
        if not pending_images:
            return
        batch = torch.stack(pending_images)
        with torch.inference_mode():
            encoded = model(batch).numpy()
        features.extend(encoded.astype(np.float32))
        times.extend(pending_times)
        pending_images.clear()
        pending_times.clear()

    for index, (time_seconds, frame, duration) in enumerate(
        _sample_frames(video_path, interval_seconds), start=1
    ):
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        pending_images.append(transform(Image.fromarray(rgb)))
        pending_times.append(time_seconds)
        if len(pending_images) >= 12:
            encode_pending()
        sample_count = index
        progress(index, f"Extracting summary features ({index} samples)")
    encode_pending()

    if not features:
        raise ValueError("No frames could be sampled for the keyframe summary.")

    feature_matrix = np.vstack(features)
    frame_total = len(feature_matrix)
    cluster_count = min(8, max(1, int(round(math.sqrt(frame_total / 2.0)))), frame_total)
    if cluster_count == 1:
        representatives = [int(np.argmin(np.linalg.norm(feature_matrix - feature_matrix.mean(axis=0), axis=1)))]
    else:
        clustering = GaussianMixture(
            n_components=cluster_count,
            covariance_type="diag",
            reg_covar=1e-4,
            n_init=2,
            random_state=0,
        )
        labels = clustering.fit_predict(feature_matrix)
        representatives = []
        for cluster_index in range(cluster_count):
            candidates = np.flatnonzero(labels == cluster_index)
            if not len(candidates):
                continue
            center = clustering.means_[cluster_index]
            representative = candidates[
                np.argmin(np.linalg.norm(feature_matrix[candidates] - center, axis=1))
            ]
            representatives.append(int(representative))

    keyframe_times = sorted({round(times[index], 2) for index in representatives})
    requested_seconds = duration * summary_percent / 100.0
    return {
        "sample_interval_sec": interval_seconds,
        "summary_percent": summary_percent,
        "sample_count": sample_count,
        "keyframes": keyframe_times,
        "suggested_segments": _summary_segments(keyframe_times, duration, requested_seconds),
        "video_duration_sec": round(duration, 2),
        "feature_model": "ResNet-18 ImageNet pretrained weights",
        "cluster_method": "Gaussian Mixture",
    }
