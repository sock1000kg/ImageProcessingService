---
type: process
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
consumes:
  - ../objects/data/batch.md
  - ../objects/data/job.md
  - ../objects/contracts/batch-config.md
  - ../objects/contracts/storage-buckets.md
produces:
  - ../objects/data/batch.md
  - ../objects/data/job.md
  - ../objects/contracts/job-command.md
---

# job-edit-and-rerun

Re-renders a single edited image/video without re-running ML detection, or reruns an entire batch with a new `BatchConfig`.

## Input → Movement → Output

For a single-item edit, the user toggles detections or draws manual boxes/tracks in `ImageResultViewer` or `VideoResultViewer`; `web/backend` creates a new `Job` with `replacesJobId` pointing at the prior job and dispatches `image-render` or `video-render`. For a batch rerun, `web/backend` copies stored originals inside MinIO via server-side `copyObject` into a new `Batch` and dispatches full `*-redact` jobs. When an edit completes, `applyJobEvent` swaps it in and deletes the superseded job.

## Why this shape

Creating a replacement `Job` keeps the previous valid output viewable if rendering fails; using `image-render`/`video-render` skips expensive YOLO/ByteTrack inference when only boxes or styles changed.

## Steps

1. Edit request hits `web/backend/src/controllers/jobs.controller.ts` -> `web/backend/src/services/job.service.ts`, creating a new `Job` (`replacesJobId = oldJob.id`, carrying over `reviewedTrackIds` for videos while resetting `reviewedAt`).
2. `web/backend/src/domain/command.ts` builds `image-render` or `video-render` command; `engine/src/processors/{image_render,video_render}.py` re-renders from the stored original in `uploads`.
3. On completion, `web/backend/src/services/job-events.service.ts` clears `replacesJobId` and cleans up the replaced job.
4. Batch rerun (`RerunBatchPage.tsx` -> `batch.service.ts:396-415`) uses `storage.copyObject` (no bytes streamed through Node) and `resolveOutputExtension` (videos always stay `.mp4`).

## If you change this

- **Hits:** `web/backend/src/services/{job,batch,job-events}.service.ts`, `web/backend/src/domain/command.ts`, `engine/src/processors/{image_render,video_render}.py`, `web/frontend/src/components/{ImageResultViewer,VideoResultViewer}.tsx`.
- **Does not hit:** `web/backend/src/services/upload.service.ts` (originals are already in MinIO).

## Surfaces

| Surface | Role |
|---|---|
| `web/frontend` | interactive box/track editing and rerun config form |
| `web/backend` | creates replacement jobs / cloned batches and dispatches NATS commands |
| `engine` | executes render-only or full-redact processors |

## See

- Objects: [Job](../objects/data/job.md), [Batch](../objects/data/batch.md), [BatchConfig](../objects/contracts/batch-config.md)
- Source: `web/backend/src/services/job.service.ts`, `engine/src/processors/image_render.py`
