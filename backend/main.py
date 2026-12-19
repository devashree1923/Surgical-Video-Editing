from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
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
analysis_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="video-analysis")
analysis_jobs: dict[str, dict[str, Any]] = {}
analysis_jobs_lock = threading.Lock()
analysis_job_ttl_seconds = 3600


def _prune_analysis_jobs() -> None:
    cutoff = time.time() - analysis_job_ttl_seconds
    expired = [
        job_id
        for job_id, job in analysis_jobs.items()
        if job.get("updated_at", 0) < cutoff and job.get("status") not in {"queued", "running"}
    ]
    for job_id in expired:
        analysis_jobs.pop(job_id, None)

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
    model_path = Path(
        os.getenv("INSTRUMENT_MODEL_PATH", str(Path(__file__).resolve().parent / "model" / "best.pt"))
    )
    return {
        "status": "ok" if shutil.which("ffmpeg") and shutil.which("ffprobe") else "missing_ffmpeg",
        "ffmpeg_available": bool(shutil.which("ffmpeg") and shutil.which("ffprobe")),
        "max_upload_bytes": max_upload_bytes,
        "instrument_model_available": model_path.is_file(),
    }


def _update_analysis_job(job_id: str, **values: Any) -> None:
    with analysis_jobs_lock:
        job = analysis_jobs.get(job_id)
        if job is not None:
            job.update(values)
            job["updated_at"] = time.time()


def _run_analysis_job(
    job_id: str,
    video_path: Path,
    work_dir: Path,
    analyses: list[str],
    sample_interval_seconds: float,
    blood_threshold_percent: float,
    summary_percent: float,
) -> None:
    try:
        from analysis import analyze_red_area, detect_instruments, summarize_keyframes

        duration = _probe_duration(video_path)
        result: dict[str, Any] = {"video_duration_sec": round(duration, 2)}
        errors: list[dict[str, str]] = []
        total_samples = max(1, math.ceil(duration / sample_interval_seconds))
        feature_count = len(analyses)

        for feature_index, feature in enumerate(analyses):
            start_percent = int(feature_index * 100 / feature_count)
            feature_span = max(1, int(100 / feature_count))

            def report(sample_index: int, stage: str) -> None:
                feature_fraction = min(1.0, sample_index / total_samples)
                percent = min(99, start_percent + int(feature_span * feature_fraction))
                _update_analysis_job(job_id, progress=percent, stage=stage, status="running")

            try:
                _update_analysis_job(
                    job_id,
                    status="running",
                    stage=f"Starting {feature} analysis",
                    progress=start_percent,
                )
                if feature == "blood":
                    result["blood"] = analyze_red_area(
                        video_path,
                        sample_interval_seconds,
                        blood_threshold_percent,
                        report,
                    )
                elif feature == "instruments":
                    result["instruments"] = detect_instruments(
                        video_path,
                        sample_interval_seconds,
                        report,
                    )
                elif feature == "summary":
                    result["summary"] = summarize_keyframes(
                        video_path,
                        sample_interval_seconds,
                        summary_percent,
                        report,
                    )
            except Exception as exc:
                errors.append({"feature": feature, "message": str(exc) or exc.__class__.__name__})

        if not result.keys() - {"video_duration_sec"}:
            error_message = "; ".join(f"{item['feature']}: {item['message']}" for item in errors)
            _update_analysis_job(
                job_id,
                status="failed",
                stage="Analysis failed",
                progress=100,
                error=error_message or "No selected analysis completed.",
            )
        else:
            _update_analysis_job(
                job_id,
                status="completed",
                stage="Analysis complete",
                progress=100,
                result=result,
                warnings=errors,
            )
    except Exception as exc:
        _update_analysis_job(
            job_id,
            status="failed",
            stage="Analysis failed",
            progress=100,
            error=str(exc) or exc.__class__.__name__,
        )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@app.post("/api/analyze")
def start_analysis(
    video: UploadFile = File(...),
    analyses_json: str = Form(...),
    sample_interval_seconds: float = Form(2.0),
    blood_threshold_percent: float = Form(15.0),
    summary_percent: float = Form(20.0),
) -> dict[str, str]:
    try:
        analyses_value = json.loads(analyses_json)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail="Analysis options must be valid JSON.") from exc
    allowed_analyses = {"blood", "instruments", "summary"}
    if (
        not isinstance(analyses_value, list)
        or not analyses_value
        or any(not isinstance(feature, str) or feature not in allowed_analyses for feature in analyses_value)
    ):
        raise HTTPException(status_code=400, detail="Choose blood, instruments, summary, or a combination.")
    if not math.isfinite(sample_interval_seconds) or not 0.25 <= sample_interval_seconds <= 10:
        raise HTTPException(status_code=400, detail="Sample interval must be between 0.25 and 10 seconds.")
    if not math.isfinite(blood_threshold_percent) or not 0 <= blood_threshold_percent <= 100:
        raise HTTPException(status_code=400, detail="Red-area threshold must be between 0 and 100 percent.")
    if not math.isfinite(summary_percent) or not 5 <= summary_percent <= 80:
        raise HTTPException(status_code=400, detail="Summary length must be between 5 and 80 percent.")

    job_id = uuid.uuid4().hex
    work_dir = Path(tempfile.mkdtemp(prefix=f"surgical-analysis-{job_id[:8]}-"))
    suffix = Path(video.filename or "video.mp4").suffix.lower()
    if not re.fullmatch(r"\.[a-z0-9]{1,8}", suffix):
        suffix = ".video"
    video_path = work_dir / f"source{suffix}"

    try:
        with analysis_jobs_lock:
            _prune_analysis_jobs()
            if any(job.get("status") in {"receiving", "queued", "running"} for job in analysis_jobs.values()):
                raise HTTPException(status_code=429, detail="Another analysis is already running. Try again when it finishes.")
            analysis_jobs[job_id] = {
                "job_id": job_id,
                "status": "receiving",
                "stage": "Receiving video",
                "progress": 0,
                "created_at": time.time(),
                "updated_at": time.time(),
            }
        _copy_upload(video, video_path)
        duration = _probe_duration(video_path)
        if math.ceil(duration / sample_interval_seconds) > 12000:
            raise HTTPException(
                status_code=413,
                detail="This video would require too many analysis samples. Increase the sample interval and try again.",
            )
        _update_analysis_job(job_id, status="queued", stage="Queued for analysis", updated_at=time.time())
        analysis_executor.submit(
            _run_analysis_job,
            job_id,
            video_path,
            work_dir,
            list(dict.fromkeys(analyses_value)),
            sample_interval_seconds,
            blood_threshold_percent,
            summary_percent,
        )
        return {"job_id": job_id, "status": "queued"}
    except Exception:
        with analysis_jobs_lock:
            analysis_jobs.pop(job_id, None)
        shutil.rmtree(work_dir, ignore_errors=True)
        raise
    finally:
        video.file.close()


@app.get("/api/jobs/{job_id}")
def get_analysis_job(job_id: str) -> dict[str, Any]:
    with analysis_jobs_lock:
        _prune_analysis_jobs()
        job = analysis_jobs.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Analysis job not found or expired.")
        snapshot = dict(job)
        return {key: value for key, value in snapshot.items() if key != "updated_at"}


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
