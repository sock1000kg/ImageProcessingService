---
type: object
cluster: runtime
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: engine/src/main.py
---

# EngineWorkers

Stateless Python async worker pools (`socknot1000kg/imgproc-engine:main`) pulling jobs from NATS JetStream, running YOLO/face/OCR/ByteTrack/FFmpeg, and writing results to MinIO.

## Why this shape

Two separate KEDA-scaled deployments (`image-worker` on `IMAGE_JOBS`, `video-worker` on `VIDEO_JOBS`) scale from 0 independently so slow CPU video jobs never block fast photo batches; a 15-second NATS heartbeat + `JOB_DEADLINE_SECONDS` prevents stalled jobs from hanging forever.

## Shape

- Entrypoint `engine/src/main.py` (`EngineWorker`, `pool_type` = `image` | `video`; deadlines 300s image / 10800s video; graceful SIGTERM drain 45s < pod 60s).
- Processors (`engine/src/processors/`): `image_redact.py`, `image_render.py`, `video_redact.py`, `video_render.py`, `face_embedding.py` (YuNet + MobileFaceNet), `plate_ocr.py`, `whitelist.py`, `base.py`.
- Live models (`engine/models/`): `yolo26n-1280-e5-dashcam-clean.pt` (`fast`), `yolo26s-1280-e5-dashcam-clean.pt` (`max_privacy`), `w600k_mbf.onnx`, `yunet.onnx`.

Citations: `engine/src/main.py:22-80`, `engine/src/processors/__init__.py`, `infra/app/engine-workers/scaledobjects.yaml`

## Connected to

- **owns:** ML detection, face matching, plate OCR, tracking, and redaction rendering
- **owned-by:** [K8sTenant](k8s-tenant.md)
- **joins:** [JobCommand](../contracts/job-command.md), [JobEvent](../contracts/job-event.md), [StorageBuckets](../contracts/storage-buckets.md)
- **looks-like-but-is-not:** `engine/training/` (offline training & evaluation scripts, never loaded in production workers)

## If you change this

- **Hits:** `engine/Dockerfile`, `.github/workflows/images.yml` (engine job), `infra/app/engine-workers/{image-worker,video-worker,scaledobjects}.yaml`.
- **Does not hit:** Postgres or `web/frontend` directly (all communication goes through NATS + MinIO).

## Surfaces

| Surface | Role |
|---|---|
| NATS JetStream | pulls `JobCommand`, publishes `JobEvent` |
| MinIO | reads `uploads`, writes `results` |

## See

- Entrypoint: `engine/src/main.py`
- Processors: `engine/src/processors/`
