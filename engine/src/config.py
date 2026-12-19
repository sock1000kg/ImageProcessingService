"""Configuration management for Engine Worker Service.

All runtime defaults live here as typed BaseSettings fields (loaded from environment variables and optional `.env`).
"""

import shutil
import uuid
from typing import Annotated

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

IMAGE_JOB_DEADLINE_SECONDS = 300
VIDEO_JOB_DEADLINE_SECONDS = 10800


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Worker identity
    worker_id: str = Field(default_factory=lambda: f"worker-{uuid.uuid4().hex[:8]}")
    log_level: str = "INFO"

    # NATS JetStream
    nats_url: str = "nats://localhost:4222"
    nats_stream_name: str = "IMAGE_JOBS"
    nats_consumer_name: str = "image-workers"
    nats_subjects: Annotated[list[str], NoDecode] = Field(default_factory=lambda: ["jobs.image"])
    nats_events_subject: str = "jobs.events"

    # MinIO / S3
    minio_endpoint: str = "localhost:9000"
    minio_access_key: str = "imgproclocal"
    minio_secret_key: str = "CHANGE_ME_minio_local"
    minio_secure: bool = False

    # Model weights & defaults
    models_dir: str = "./models"
    yolo_model_name: str = "yolo26n-1280-e5-dashcam-clean.pt"
    # YOLO input size in px (multiple of 32). Larger finds smaller faces/plates but is slower.
    yolo_imgsz: int = 1280
    face_embedding_model: str = "w600k_mbf.onnx"

    # Detection modes: <model_file>@<imgsz>:face=<face_threshold>,plate=<plate_threshold>
    mode_fast: str = "yolo26n-1280-e5-dashcam-clean.pt@1280:face=0.17,plate=0.11"
    # Max privacy face threshold 0.08: lowest two-decimal value beating deface precision (0.670 vs 0.643) at 0.787 recall.
    mode_max_privacy: str = "yolo26s-1280-e5-dashcam-clean.pt@1280:face=0.08,plate=0.05"

    # Resilience & fault tolerance
    max_attempts: int = 3
    # When omitted (0), resolved from pool type: 10800s for video workers, 300s for image workers.
    job_deadline_seconds: int = 0

    # Video processing & tracking
    ffmpeg_bin: str = ""
    ffprobe_bin: str = ""
    video_tracker: str = "bytetrack.yaml"

    # Whitelist biometric cache (Contract §5 & GDPR)
    whitelist_cache_ttl_seconds: int = 900
    whitelist_max_cache_size: int = 1000

    @field_validator("nats_subjects", mode="before")
    @classmethod
    def _parse_subjects(cls, value: object) -> object:
        if isinstance(value, str):
            return [s.strip() for s in value.split(",") if s.strip()]
        return value

    @model_validator(mode="after")
    def _finalize_defaults(self) -> "Settings":
        if self.job_deadline_seconds <= 0:
            self.job_deadline_seconds = VIDEO_JOB_DEADLINE_SECONDS if self.is_video_pool else IMAGE_JOB_DEADLINE_SECONDS
        if not self.ffmpeg_bin:
            self.ffmpeg_bin = shutil.which("ffmpeg") or "ffmpeg"
        if not self.ffprobe_bin:
            self.ffprobe_bin = shutil.which("ffprobe") or "ffprobe"
        return self

    def apply_pool_defaults(self, pool_type: str | None) -> None:
        """Configure stream, consumer, subject, and default deadline when launched with an explicit pool_type."""
        explicit_deadline = "job_deadline_seconds" in self.model_fields_set
        if pool_type == "video":
            self.nats_stream_name = "VIDEO_JOBS"
            self.nats_consumer_name = "video-workers"
            self.nats_subjects = ["jobs.video"]
            if not explicit_deadline:
                self.job_deadline_seconds = VIDEO_JOB_DEADLINE_SECONDS
        elif pool_type == "image":
            self.nats_stream_name = "IMAGE_JOBS"
            self.nats_consumer_name = "image-workers"
            self.nats_subjects = ["jobs.image"]
            if not explicit_deadline:
                self.job_deadline_seconds = IMAGE_JOB_DEADLINE_SECONDS

    @property
    def is_video_pool(self) -> bool:
        """Check if this worker instance is dedicated to the video pool."""
        return "video" in self.nats_consumer_name.lower() or "video" in self.nats_stream_name.lower()


settings = Settings()
