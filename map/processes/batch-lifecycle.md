---
type: process
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
consumes:
  - ../objects/data/batch.md
  - ../objects/data/face-list.md
  - ../objects/data/upload-session.md
  - ../objects/contracts/batch-config.md
  - ../objects/contracts/storage-buckets.md
produces:
  - ../objects/data/job.md
  - ../objects/contracts/job-command.md
  - ../objects/contracts/job-event.md
---

# batch-lifecycle

Moves uploaded photos and chunked videos through draft creation, NATS dispatch, ML redaction, event ingestion, and UI review.

## Input → Movement → Output

The user creates a draft `Batch` with `BatchConfig` and optional face allow lists, uploads photos (single request) or videos (8 MB multipart chunks validated by `ffprobe`), and clicks Start. `web/backend` marks jobs `QUEUED` and publishes `JobCommand`s to `jobs.image` or `jobs.video`; KEDA scales `EngineWorkers` from 0 to process them, write results to MinIO `results`, and emit `JobEvent`s back on `jobs.events`. `web/backend` applies events to Postgres and the SPA displays presigned results and persists review marks.

## Why this shape

Decoupling uploads, NATS queuing, and worker pools keeps HTTP requests fast, isolates slow CPU video jobs from fast photo batches, and lets `useReview` overlay instant UI clicks on top of polling without losing marks.

## Steps

1. Draft batch + uploads: `web/backend/src/services/batch.service.ts` (photos) and `web/backend/src/services/upload.service.ts` + `video-validation.service.ts` (chunked videos).
2. Batch start builds commands via `web/backend/src/domain/command.ts` and publishes to NATS (`web/backend/src/messaging.ts`).
3. KEDA (`infra/app/engine-workers/scaledobjects.yaml`) scales `image-worker` / `video-worker`; `engine/src/main.py:48-80` pulls messages with 15s heartbeats and runs `image_redact.py` or `video_redact.py`.
4. Worker uploads output to `results` and publishes `JobEvent` on `jobs.events`; `web/backend/src/services/job-events.service.ts:97-120` updates `Job` (stripping video per-frame `boxes` before DB write).
5. Frontend `useBatch.ts` + `useReview.ts` render results via presigned URLs (`presign.service.ts`) and persist `reviewedAt` / `reviewedTrackIds`.

## If you change this

- **Hits:** `web/backend/src/services/{batch,upload,job-events}.service.ts`, `web/backend/src/domain/command.ts`, `engine/src/main.py`, `web/frontend/src/hooks/{useBatch,useReview}.ts`.
- **Does not hit:** `web/backend/src/auth.ts` or `demo-seed/` golden snapshots.

## Surfaces

| Surface | Role |
|---|---|
| `web/frontend` | uploads media, polls status, displays results, saves review marks |
| `web/backend` | orchestrates Postgres, MinIO, and NATS |
| `engine` | executes detection, tracking, OCR, face matching, and rendering |

## See

- Objects: [Batch](../objects/data/batch.md), [Job](../objects/data/job.md), [JobCommand](../objects/contracts/job-command.md), [JobEvent](../objects/contracts/job-event.md)
- Source: `web/backend/src/services/batch.service.ts`, `engine/src/main.py`
