from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask


DEFAULT_ORIGINS = [
    "http://localhost:8080",
    "http://127.0.0.1:8080",
    "https://devashree1923.github.io",
]
allowed_origins = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", ",".join(DEFAULT_ORIGINS)).split(",")
    if origin.strip()
]
max_upload_bytes = int(os.getenv("MAX_UPLOAD_BYTES", str(2 * 1024 * 1024 * 1024)))
max_segments = int(os.getenv("MAX_SEGMENTS", "100"))
process_timeout_seconds = int(os.getenv("PROCESS_TIMEOUT_SECONDS", "1800"))

app = FastAPI(title="Surgical Video Editor API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


def _run(command: list[str], *, cwd: Path | None = None, timeout: int = 60) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            command,
            cwd=str(cwd) if cwd else None,
            check=True,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail="FFmpeg is not installed on the video processing server.",
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(
            status_code=504,
            detail="Video processing took too long and was stopped.",
        ) from exc
    except subprocess.CalledProcessError as exc:
        details = (exc.stderr or "Video processing failed.").strip()
        raise HTTPException(status_code=422, detail=details[-1600:]) from exc


def _probe_duration(input_path: Path) -> float:
    result = _run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(input_path),
        ],
        timeout=60,
    )
    try:
        duration = float(result.stdout.strip())
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="Could not read this video's duration.") from exc
    if not math.isfinite(duration) or duration <= 0:
        raise HTTPException(status_code=422, detail="This video has no playable duration.")
    return duration


def _safe_base_name(filename: str | None) -> str:
    stem = Path(filename or "video").stem
    safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", stem).strip("._-")
    return (safe_stem or "video")[:80]


def _parse_segments(raw_segments: str, duration: float) -> list[dict[str, float]]:
    try:
        value: Any = json.loads(raw_segments)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail="The clip list is not valid JSON.") from exc

    if not isinstance(value, list) or not value:
        raise HTTPException(status_code=400, detail="Add at least one clip before exporting.")
    if len(value) > max_segments:
        raise HTTPException(
            status_code=400,
            detail=f"A single export can contain at most {max_segments} clips.",
        )

    segments: list[dict[str, float]] = []
    for index, item in enumerate(value, start=1):
        if not isinstance(item, dict):
            raise HTTPException(status_code=400, detail=f"Clip {index} is malformed.")
        try:
            start = float(item["start"])
            end = float(item["end"])
        except (KeyError, TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=f"Clip {index} has invalid time values.") from exc
        if not math.isfinite(start) or not math.isfinite(end) or start < 0 or end <= start:
            raise HTTPException(status_code=400, detail=f"Clip {index} must end after it starts.")
        if end > duration + 0.05:
            raise HTTPException(
                status_code=400,
                detail=f"Clip {index} ends beyond the video's duration.",
            )
        segments.append({"start": start, "end": min(end, duration)})
    return segments


def _copy_upload(upload: UploadFile, destination: Path) -> None:
    total_bytes = 0
    with destination.open("wb") as output:
        while True:
            chunk = upload.file.read(1024 * 1024)
            if not chunk:
                break
            total_bytes += len(chunk)
            if total_bytes > max_upload_bytes:
                raise HTTPException(
                    status_code=413,
                    detail=f"Video is larger than the {max_upload_bytes // (1024 * 1024)} MB upload limit.",
                )
            output.write(chunk)
    if total_bytes == 0:
        raise HTTPException(status_code=400, detail="The uploaded video is empty.")


def _render_segment(source: Path, destination: Path, start: float, end: float, work_dir: Path) -> None:
    _run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            f"{start:.3f}",
            "-i",
            str(source),
            "-t",
            f"{end - start:.3f}",
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
            str(destination),
        ],
        cwd=work_dir,
        timeout=process_timeout_seconds,
    )


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok" if shutil.which("ffmpeg") and shutil.which("ffprobe") else "missing_ffmpeg",
        "ffmpeg_available": bool(shutil.which("ffmpeg") and shutil.which("ffprobe")),
        "max_upload_bytes": max_upload_bytes,
    }


@app.post("/api/export")
def export_video(
    video: UploadFile = File(...),
    segments_json: str = Form(...),
) -> FileResponse:
    work_dir = Path(tempfile.mkdtemp(prefix="surgical-editor-"))
    try:
        input_path = work_dir / "source.upload"
        _copy_upload(video, input_path)
        duration = _probe_duration(input_path)
        segments = _parse_segments(segments_json, duration)

        segment_paths: list[Path] = []
        for index, segment in enumerate(segments):
            segment_path = work_dir / f"clip_{index:04d}.mp4"
            _render_segment(
                input_path,
                segment_path,
                segment["start"],
                segment["end"],
                work_dir,
            )
            segment_paths.append(segment_path)

        concat_file = work_dir / "clips.txt"
        concat_file.write_text(
            "".join(f"file '{segment.name}'\n" for segment in segment_paths),
            encoding="utf-8",
        )
        output_path = work_dir / "edited_video.mp4"
        _run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_file),
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                str(output_path),
            ],
            cwd=work_dir,
            timeout=process_timeout_seconds,
        )
        output_name = f"{_safe_base_name(video.filename)}_edited.mp4"
        return FileResponse(
            path=output_path,
            media_type="video/mp4",
            filename=output_name,
            background=BackgroundTask(shutil.rmtree, work_dir, ignore_errors=True),
        )
    except Exception:
        shutil.rmtree(work_dir, ignore_errors=True)
        raise
    finally:
        video.file.close()
