"""Video Render Processor for 'video-render' job type (Contract §2D, §3 B4).

Re-renders an original video using per-frame track boxes from tracks.json.gz
and optional user-drawn CVAT-style keyframe boxes without running AI models.
"""
import os
import time
import math
import logging
import tempfile
from typing import Any, Callable, Dict, List, Optional, Tuple
import numpy as np
from minio.error import S3Error

from .base import BaseProcessor
from .image_redact import InvalidInputFileError, TransientStorageError
from .image_render import clamp_render_box
from .video_redact import (
    CRF_MAP,
    RESULTS_BUCKET,
    ProgressThrottler,
    VideoRedactProcessor,
    decode_track_boxes,
    parse_redaction,
    video_summary,
)

logger = logging.getLogger(__name__)

# Label used in logs for user-drawn keyframe tracks.
# Why: distinguishes manual user-drawn regions from model-detected 'face'/'plate' tracks.
CUSTOM_TRACK_LABEL = "custom"


def _is_number(value: Any) -> bool:
    """Return True if value is a finite int or float (excluding bool)."""
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def custom_track_boxes(
    track: Any,
    idx: int,
    fps: float,
    frames: int,
    width: int,
    height: int,
) -> Dict[int, List[int]]:
    """Interpolate and hold boxes for one entry of params.customTracks across frames.

    Validates keyframes (non-empty, numeric ms, valid clamped box, strictly
    increasing frame indices) and endMs (>= last keyframe ms), then linearly
    interpolates each coordinate with numpy.interp and holds the last keyframe's
    box until endMs. Raises InvalidInputFileError on any invalid input.
    """
    if not isinstance(track, dict):
        raise InvalidInputFileError(f"Custom track {idx} must be a dictionary.")

    keyframes = track.get("keyframes")
    if not isinstance(keyframes, list) or len(keyframes) == 0:
        raise InvalidInputFileError(f"Custom track {idx} must have a non-empty 'keyframes' list.")

    if frames <= 0:
        raise InvalidInputFileError(f"Custom track {idx} cannot be mapped onto a 0-frame video.")

    keyframe_frames: List[int] = []
    clamped_boxes: List[List[int]] = []
    last_ms: float = 0.0

    for k, kf in enumerate(keyframes):
        if not isinstance(kf, dict):
            raise InvalidInputFileError(f"Keyframe {k} of custom track {idx} must be a dictionary.")

        ms = kf.get("ms")
        if not _is_number(ms):
            raise InvalidInputFileError(f"Keyframe {k} of custom track {idx} must have a numeric 'ms'.")

        box = clamp_render_box(kf.get("box"), f"Keyframe {k} of custom track {idx}", width, height)
        frame_idx = min(frames - 1, max(0, round(ms * fps / 1000)))

        if keyframe_frames and frame_idx <= keyframe_frames[-1]:
            raise InvalidInputFileError(
                f"Custom track {idx} keyframe {k} falls on frame {frame_idx}, "
                f"which is not strictly after previous frame {keyframe_frames[-1]}."
            )

        keyframe_frames.append(frame_idx)
        clamped_boxes.append(box)
        last_ms = float(ms)

    end_ms = track.get("endMs")
    if not _is_number(end_ms) or float(end_ms) < last_ms:
        raise InvalidInputFileError(
            f"Custom track {idx} 'endMs' ({end_ms}) must be a number >= last keyframe ms ({last_ms})."
        )

    end_frame = min(frames - 1, max(0, round(float(end_ms) * fps / 1000)))

    xs1 = [b[0] for b in clamped_boxes]
    ys1 = [b[1] for b in clamped_boxes]
    xs2 = [b[2] for b in clamped_boxes]
    ys2 = [b[3] for b in clamped_boxes]

    result: Dict[int, List[int]] = {}
    for f in range(keyframe_frames[0], end_frame + 1):
        result[f] = [
            int(round(float(np.interp(f, keyframe_frames, xs1)))),
            int(round(float(np.interp(f, keyframe_frames, ys1)))),
            int(round(float(np.interp(f, keyframe_frames, xs2)))),
            int(round(float(np.interp(f, keyframe_frames, ys2)))),
        ]

    return result


class VideoRenderProcessor(BaseProcessor):
    """Processor for 'video-render' job type (Contract §2D).

    Re-renders an original video from saved per-frame track boxes (tracks.json.gz)
    and optional user-drawn keyframe tracks without running AI detection models.
    """

    def __init__(self, renderer: VideoRedactProcessor):
        """Initialize with an existing VideoRedactProcessor to share FFmpeg/render helpers."""
        self.renderer = renderer

    def process(
        self,
        input_bytes: bytes,
        params: Dict[str, Any],
        output_key: str = "",
        storage_client: Optional[Any] = None,
        progress_callback: Optional[Callable[[int, str], None]] = None,
    ) -> Tuple[bytes, Dict[str, Any], str]:
        """Execute video-render pipeline using saved track boxes and custom keyframes."""
        start_time = time.monotonic()

        if not input_bytes or len(input_bytes) == 0:
            raise InvalidInputFileError("Input video file is empty (0 bytes).")

        params = params or {}
        style, strength, padding = parse_redaction(params)
        output_cfg = params.get("output") if isinstance(params.get("output"), dict) else {}
        quality_level = str(output_cfg.get("quality", "high")).lower()
        crf_value = CRF_MAP.get(quality_level, 23)

        tracks_ref = params.get("tracks")
        if not isinstance(tracks_ref, dict):
            raise InvalidInputFileError("'tracks' parameter must be a dictionary with a non-empty 'key'.")
        tracks_key = tracks_ref.get("key")
        if not isinstance(tracks_key, str) or not tracks_key.strip():
            raise InvalidInputFileError("'tracks.key' must be a non-empty string.")
        tracks_bucket = tracks_ref.get("bucket") or RESULTS_BUCKET

        redact_track_ids = params.get("redactTrackIds")
        if not isinstance(redact_track_ids, list) or not all(
            isinstance(tid, int) and not isinstance(tid, bool) for tid in redact_track_ids
        ):
            raise InvalidInputFileError("'redactTrackIds' parameter must be a list of integers.")

        custom_tracks_raw = params.get("customTracks", [])
        if custom_tracks_raw is None:
            custom_tracks_raw = []
        if not isinstance(custom_tracks_raw, list):
            raise InvalidInputFileError("'customTracks' parameter must be a list.")

        active_storage = storage_client or self.renderer.storage_client
        if active_storage is None:
            raise InvalidInputFileError(f"Cannot read the tracks file {tracks_key}: no storage client available.")

        try:
            raw_tracks = active_storage.download_file(tracks_bucket, tracks_key)
        except Exception as exc:
            message = f"Cannot read the tracks file {tracks_key}: {exc}"
            # A missing file never appears, so fail now; anything else (MinIO restarting, network) is retried.
            if isinstance(exc, S3Error) and exc.code == "NoSuchKey":
                raise InvalidInputFileError(message) from exc
            raise TransientStorageError(message) from exc

        track_data = decode_track_boxes(raw_tracks)
        redact_id_set = set(redact_track_ids)

        throttler = ProgressThrottler(callback=progress_callback, min_interval_sec=2.0)

        with tempfile.TemporaryDirectory(dir=tempfile.gettempdir(), prefix="vid_render_") as work_dir:
            input_video_path, metadata, audio_path, _ = self.renderer._prepare_input(work_dir, input_bytes)
            output_video_path = os.path.join(work_dir, "output.mp4")

            boxes_by_frame: Dict[int, List[List[int]]] = {}
            for track_entry in track_data.get("tracks", []):
                if track_entry.get("trackId") in redact_id_set:
                    for row in track_entry.get("boxes", []):
                        frame_idx = int(row[0])
                        boxes_by_frame.setdefault(frame_idx, []).append(
                            [int(row[1]), int(row[2]), int(row[3]), int(row[4])]
                        )

            normalized_custom_tracks: List[Dict[str, Any]] = []
            for idx, ct in enumerate(custom_tracks_raw):
                ct_boxes = custom_track_boxes(
                    ct,
                    idx,
                    metadata.fps,
                    metadata.frames,
                    metadata.width,
                    metadata.height,
                )
                for f, box in ct_boxes.items():
                    boxes_by_frame.setdefault(f, []).append(box)
                normalized_custom_tracks.append(
                    {
                        "keyframes": [
                            {
                                "ms": kf["ms"],
                                "box": ct_boxes[
                                    min(metadata.frames - 1, max(0, round(kf["ms"] * metadata.fps / 1000)))
                                ],
                            }
                            for kf in ct["keyframes"]
                        ],
                        "endMs": ct["endMs"],
                    }
                )

            if normalized_custom_tracks:
                logger.info(
                    f"Rendering {len(redact_id_set)} model tracks and "
                    f"{len(normalized_custom_tracks)} {CUSTOM_TRACK_LABEL} tracks"
                )

            self.renderer._render_pass(
                input_video_path=input_video_path,
                output_video_path=output_video_path,
                audio_path=audio_path,
                metadata=metadata,
                boxes_for_frame=lambda f: boxes_by_frame.get(f, []),
                crf=crf_value,
                style=style,
                strength=strength,
                padding=padding,
                throttler=throttler,
            )

            if progress_callback:
                progress_callback(95, "EXPORTING")

            if not os.path.exists(output_video_path) or os.path.getsize(output_video_path) == 0:
                raise RuntimeError("Failed to encode or export rendered video file.")

            with open(output_video_path, "rb") as f:
                output_bytes = f.read()

        processing_time_ms = int((time.monotonic() - start_time) * 1000)

        result_summary: Dict[str, Any] = {
            "video": video_summary(metadata),
            "tracksKey": tracks_key,
            "redactTrackIds": list(redact_track_ids),
            "customTracks": normalized_custom_tracks,
            "redaction": {
                "style": style,
                "strength": strength,
                "padding": padding,
            },
            "processingTimeMs": processing_time_ms,
        }

        return output_bytes, result_summary, "video/mp4"
