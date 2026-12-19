"""Unit tests for VideoRenderProcessor and per-frame track boxes (Task 11)."""
import os
import sys
import tempfile
from typing import Dict, List, Tuple
from unittest.mock import MagicMock
import cv2
import numpy as np
import pytest
from minio.error import S3Error

# Ensure engine/ and engine/tests/ are in sys.path
TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
ENGINE_DIR = os.path.abspath(os.path.join(TESTS_DIR, ".."))
sys.path.insert(0, ENGINE_DIR)
sys.path.insert(0, TESTS_DIR)

from test_video_redact import _create_synthetic_video  # noqa: E402
from src.processors import (  # noqa: E402
    ImageRenderProcessor,
    InvalidInputFileError,
    TransientStorageError,
    VideoRedactProcessor,
    VideoRenderProcessor,
    get_processor_registry,
)
from src.processors.video_redact import (  # noqa: E402
    TrackManager,
    decode_track_boxes,
    encode_track_boxes,
)


class FakeStorage:
    """In-memory storage client stub supporting download_file and upload_file."""

    def __init__(self, files: Dict[Tuple[str, str], bytes] | None = None):
        self.files: Dict[Tuple[str, str], bytes] = dict(files or {})
        self.uploads: List[Tuple[str, str, bytes, str]] = []

    def download_file(self, bucket: str, key: str) -> bytes:
        if (bucket, key) not in self.files:
            raise S3Error(
                MagicMock(), "NoSuchKey", "Object not found", f"/{bucket}/{key}", "req", "host"
            )
        return self.files[(bucket, key)]

    def upload_file(self, bucket: str, key: str, data: bytes, content_type: str) -> None:
        self.uploads.append((bucket, key, data, content_type))
        self.files[(bucket, key)] = data


def _decode_frames(video_bytes: bytes) -> List[np.ndarray]:
    """Decode MP4 bytes into a list of BGR frames via cv2.VideoCapture."""
    with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tmp:
        tmp.write(video_bytes)
        tmp_path = tmp.name

    frames: List[np.ndarray] = []
    cap = cv2.VideoCapture(tmp_path)
    try:
        while True:
            ret, frame = cap.read()
            if not ret or frame is None:
                break
            frames.append(frame)
    finally:
        cap.release()
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    return frames


def _region_mean(frame: np.ndarray, box: List[int]) -> float:
    """Return mean pixel intensity inside [x1, y1, x2, y2]."""
    x1, y1, x2, y2 = box
    return float(np.mean(frame[y1:y2, x1:x2]))


def _make_png_bytes(width: int = 200, height: int = 200) -> bytes:
    """Create a solid-color PNG image in memory."""
    img = np.full((height, width, 3), 120, dtype=np.uint8)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def test_track_boxes_cover_held_frames():
    """TrackManager.to_track_boxes includes detection frames plus held frames sorted."""
    mgr = TrackManager(fps=25.0, orig_w=320, orig_h=240)
    for f in range(5, 10):
        mgr.add_detection(
            track_id=1,
            label="face",
            frame_idx=f,
            frame_ms=f * 40,
            box=[10, 150, 60, 200],
            confidence=0.9,
        )
    mgr.apply_holds()

    tracks_summary, _ = mgr.to_contract_summary()
    exported = mgr.to_track_boxes(tracks_summary)
    assert exported["version"] == 1
    assert exported["fps"] == 25.0
    assert exported["width"] == 320
    assert exported["height"] == 240
    assert len(exported["tracks"]) == 1

    t = exported["tracks"][0]
    assert t["trackId"] == 1
    assert t["label"] == "face"
    assert "startMs" in t
    assert "endMs" in t
    assert "redacted" in t
    assert "boxes" in t

    track = mgr.tracks[1]
    expected_frames = sorted(set(track.detections.keys()) | set(track.held_boxes.keys()))
    actual_frames = [row[0] for row in t["boxes"]]
    assert actual_frames == expected_frames
    assert len(actual_frames) > 5  # includes held frames before 5 and after 9
    print("  [PASS] test_track_boxes_cover_held_frames")


def test_render_redacts_only_chosen_tracks():
    """video-render redacts only track IDs listed in redactTrackIds."""
    video_bytes = _create_synthetic_video(width=320, height=240, fps=25.0, num_frames=25)
    box1 = [10, 150, 60, 200]
    box2 = [200, 150, 260, 210]
    tracks_payload = {
        "version": 1,
        "fps": 25.0,
        "width": 320,
        "height": 240,
        "tracks": [
            {"trackId": 1, "label": "face", "boxes": [[f, *box1] for f in range(25)]},
            {"trackId": 2, "label": "plate", "boxes": [[f, *box2] for f in range(25)]},
        ],
    }
    tracks_key = "b/j/tracks.json.gz"
    storage = FakeStorage({("results", tracks_key): encode_track_boxes(tracks_payload)})

    renderer = VideoRedactProcessor(model_name="yolo26n-1280-e5-dashcam-clean.pt", imgsz=640)
    processor = VideoRenderProcessor(renderer=renderer)
    out_bytes, summary, content_type = processor.process(
        input_bytes=video_bytes,
        params={
            "redaction": {"style": "blackout", "padding": 0},
            "output": {"quality": "high"},
            "tracks": {"bucket": "results", "key": tracks_key},
            "redactTrackIds": [2],
        },
        storage_client=storage,
    )

    assert content_type == "video/mp4"
    frames = _decode_frames(out_bytes)
    assert len(frames) == 25
    assert _region_mean(frames[5], box2) < 15.0
    assert _region_mean(frames[5], box1) > 30.0

    assert summary["tracksKey"] == tracks_key
    assert summary["redactTrackIds"] == [2]
    assert "video" in summary
    assert "tracks" not in summary
    assert "counts" not in summary
    print("  [PASS] test_render_redacts_only_chosen_tracks")


def test_render_custom_keyframes_slide_and_hold():
    """video-render interpolates customTrack keyframes and holds until endMs."""
    video_bytes = _create_synthetic_video(width=320, height=240, fps=25.0, num_frames=25)
    tracks_key = "b/j/tracks.json.gz"
    tracks_payload = {"version": 1, "fps": 25.0, "width": 320, "height": 240, "tracks": []}
    storage = FakeStorage({("results", tracks_key): encode_track_boxes(tracks_payload)})

    renderer = VideoRedactProcessor(model_name="yolo26n-1280-e5-dashcam-clean.pt", imgsz=640)
    processor = VideoRenderProcessor(renderer=renderer)
    out_bytes, summary, _ = processor.process(
        input_bytes=video_bytes,
        params={
            "redaction": {"style": "blackout", "padding": 0},
            "tracks": {"bucket": "results", "key": tracks_key},
            "redactTrackIds": [],
            "customTracks": [
                {
                    "keyframes": [
                        {"ms": 0, "box": [0, 150, 40, 190]},
                        {"ms": 400, "box": [200, 150, 240, 190]},
                    ],
                    "endMs": 800,
                }
            ],
        },
        storage_client=storage,
    )

    frames = _decode_frames(out_bytes)
    assert len(frames) == 25
    assert _region_mean(frames[5], [100, 150, 140, 190]) < 15.0
    assert _region_mean(frames[15], [200, 150, 240, 190]) < 15.0
    assert _region_mean(frames[22], [200, 150, 240, 190]) > 30.0
    assert len(summary["customTracks"]) == 1
    print("  [PASS] test_render_custom_keyframes_slide_and_hold")


def test_render_rejects_bad_params():
    """video-render raises InvalidInputFileError on malformed params or tracks file."""
    video_bytes = _create_synthetic_video(width=320, height=240, fps=25.0, num_frames=25)
    valid_key = "b/j/tracks.json.gz"
    bad_ver_key = "b/j/bad_ver.json.gz"
    storage = FakeStorage(
        {
            ("results", valid_key): encode_track_boxes(
                {"version": 1, "fps": 25.0, "width": 320, "height": 240, "tracks": []}
            ),
            ("results", bad_ver_key): encode_track_boxes(
                {"version": 2, "fps": 25.0, "width": 320, "height": 240, "tracks": []}
            ),
        }
    )

    renderer = VideoRedactProcessor(model_name="yolo26n-1280-e5-dashcam-clean.pt", imgsz=640)
    processor = VideoRenderProcessor(renderer=renderer)

    bad_cases = [
        # Keyframes falling on the same frame (0ms and 10ms both round to frame 0 at 25fps)
        {
            "tracks": {"bucket": "results", "key": valid_key},
            "redactTrackIds": [],
            "customTracks": [
                {
                    "keyframes": [
                        {"ms": 0, "box": [0, 150, 40, 190]},
                        {"ms": 10, "box": [20, 150, 60, 190]},
                    ],
                    "endMs": 500,
                }
            ],
        },
        # endMs before last keyframe
        {
            "tracks": {"bucket": "results", "key": valid_key},
            "redactTrackIds": [],
            "customTracks": [
                {
                    "keyframes": [{"ms": 400, "box": [0, 150, 40, 190]}],
                    "endMs": 200,
                }
            ],
        },
        # redactTrackIds not a list
        {
            "tracks": {"bucket": "results", "key": valid_key},
            "redactTrackIds": "1,2",
        },
        # tracks file version 2
        {
            "tracks": {"bucket": "results", "key": bad_ver_key},
            "redactTrackIds": [],
        },
        # missing tracks key in storage
        {
            "tracks": {"bucket": "results", "key": "b/j/missing.json.gz"},
            "redactTrackIds": [],
        },
    ]

    for case in bad_cases:
        raised = False
        try:
            processor.process(video_bytes, case, storage_client=storage)
        except InvalidInputFileError:
            raised = True
        assert raised, f"Expected InvalidInputFileError for case: {case}"
    print("  [PASS] test_render_rejects_bad_params")


def test_render_missing_tracks_file_is_invalid_input():
    """A tracks object that does not exist is a permanent input error, not a retry."""
    video_bytes = _create_synthetic_video(width=320, height=240, fps=25.0, num_frames=10)
    processor = VideoRenderProcessor(renderer=VideoRedactProcessor(model_name="yolo26n-1280-e5-dashcam-clean.pt", imgsz=640))

    with pytest.raises(InvalidInputFileError):
        processor.process(
            video_bytes,
            {
                "tracks": {"bucket": "results", "key": "b/j/missing.json.gz"},
                "redactTrackIds": [],
            },
            storage_client=FakeStorage(),
        )
    print("  [PASS] test_render_missing_tracks_file_is_invalid_input")


def test_render_transient_storage_error_is_retried():
    """A temporary storage failure while downloading tracks is transient, so the job is retried."""
    video_bytes = _create_synthetic_video(width=320, height=240, fps=25.0, num_frames=10)

    class FlakyStorage(FakeStorage):
        def download_file(self, bucket: str, key: str) -> bytes:
            raise ConnectionError("storage temporarily unreachable")

    processor = VideoRenderProcessor(renderer=VideoRedactProcessor(model_name="yolo26n-1280-e5-dashcam-clean.pt", imgsz=640))

    with pytest.raises(TransientStorageError):
        processor.process(
            video_bytes,
            {
                "tracks": {"bucket": "results", "key": "b/j/tracks.json.gz"},
                "redactTrackIds": [],
            },
            storage_client=FlakyStorage(),
        )
    print("  [PASS] test_render_transient_storage_error_is_retried")


def test_redact_uploads_track_boxes():
    """video-redact uploads tracks.json.gz next to output_key and sets tracksKey."""
    video_bytes = _create_synthetic_video(width=320, height=240, fps=25.0, num_frames=10)
    storage = FakeStorage()
    processor = VideoRedactProcessor(model_name="yolo26n-1280-e5-dashcam-clean.pt", imgsz=640)

    _, summary, _ = processor.process(
        input_bytes=video_bytes,
        params={},
        output_key="b/j/result.mp4",
        storage_client=storage,
    )

    assert len(storage.uploads) == 1
    bucket, key, data, content_type = storage.uploads[0]
    assert bucket == "results"
    assert key == "b/j/tracks.json.gz"
    assert content_type == "application/gzip"
    decoded = decode_track_boxes(data)
    assert decoded["version"] == 1
    assert summary["tracksKey"] == "b/j/tracks.json.gz"
    assert "sourceKey" not in summary
    assert all(key != "b/j/source.mp4" for _, key, _, _ in storage.uploads)
    assert "tracks" not in summary
    assert "counts" in summary
    expected_track_count = summary["counts"]["faceTracks"] + summary["counts"]["plateTracks"]
    assert len(decoded["tracks"]) == expected_track_count
    print("  [PASS] test_redact_uploads_track_boxes")


def test_redact_without_storage_keeps_tracks_inline():
    """video-redact without a storage client keeps tracks inline and omits tracksKey."""
    video_bytes = _create_synthetic_video(width=320, height=240, fps=25.0, num_frames=10)
    processor = VideoRedactProcessor(model_name="yolo26n-1280-e5-dashcam-clean.pt", imgsz=640)

    _, summary, _ = processor.process(
        input_bytes=video_bytes,
        params={},
    )

    assert "tracks" in summary
    assert isinstance(summary["tracks"], list)
    assert "tracksKey" not in summary
    print("  [PASS] test_redact_without_storage_keeps_tracks_inline")


def test_image_render_still_checks_boxes():
    """ImageRenderProcessor uses clamp_render_box with expected error prefix and clamping."""
    png_bytes = _make_png_bytes(200, 200)
    proc = ImageRenderProcessor()

    try:
        proc.process(png_bytes, {"boxes": [{"box": [50, 50, 40, 60]}]})
        raise AssertionError("Expected InvalidInputFileError for inverted box")
    except InvalidInputFileError as exc:
        assert str(exc).startswith("Box at index 0"), f"Unexpected message: {exc}"

    _, summary, _ = proc.process(png_bytes, {"boxes": [{"box": [-10, 20, 50, 60]}]})
    assert summary["boxes"] == 1
    print("  [PASS] test_image_render_still_checks_boxes")


def test_video_pool_registers_render():
    """get_processor_registry registers video-render only on the video pool."""
    video_reg = get_processor_registry("video")
    image_reg = get_processor_registry("image")
    assert "video-render" in video_reg
    assert "video-render" not in image_reg
    print("  [PASS] test_video_pool_registers_render")


if __name__ == "__main__":
    print("Running video-render tests...")
    test_track_boxes_cover_held_frames()
    test_render_redacts_only_chosen_tracks()
    test_render_custom_keyframes_slide_and_hold()
    test_render_rejects_bad_params()
    test_redact_uploads_track_boxes()
    test_redact_without_storage_keeps_tracks_inline()
    test_image_render_still_checks_boxes()
    test_video_pool_registers_render()
    print("All video-render tests passed!")
