---
type: object
cluster: contracts
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/src/domain/command.ts
---

# JobCommand

NATS JetStream dispatch message published by `web/backend` to `jobs.image` (`IMAGE_JOBS`) or `jobs.video` (`VIDEO_JOBS`).

## Why this shape

Splitting image and video onto separate JetStream streams lets KEDA scale image and video worker pools independently while keeping one command builder for both full detection (`image-redact`, `video-redact`) and edit re-renders (`image-render`, `video-render`).

## Shape

- `jobId`, `batchId`, `type` (`image-redact | image-render | video-redact | video-render`).
- `input: { bucket, key }`, `output: { bucket, key }`, `params` (redaction style, thresholds, detection mode, optional `whitelist: { faces, similarityThreshold }`, `whitelistPlates`, or manual edit boxes/tracks).
- Streams & consumers provisioned by `infra/app/nats/setup-streams.sh`: `IMAGE_JOBS` (`jobs.image` / `image-workers`), `VIDEO_JOBS` (`jobs.video` / `video-workers`).

Citations: `web/backend/src/domain/command.ts:27-65`, `web/backend/src/messaging.ts`, `engine/src/main.py:29-43`, `infra/app/nats/setup-streams.sh`

## Connected to

- **owns:** none
- **owned-by:** none (ephemeral JetStream message)
- **joins:** [Job](../data/job.md), [BatchConfig](batch-config.md), [EngineWorkers](../runtime/engine-workers.md)
- **looks-like-but-is-not:** [JobEvent](job-event.md) (reverse direction: workers -> web on `JOB_EVENTS` / `jobs.events`)

## If you change this

- **Hits:** `web/backend/src/domain/command.ts`, `engine/src/main.py`, `engine/src/processors/{image_redact,image_render,video_redact,video_render}.py`, `docs/integration-contracts.md`.
- **Does not hit:** `web/frontend` (never talks to NATS).

## Surfaces

| Surface | Role |
|---|---|
| `web/backend` | publishes on batch start, retry, rerun, and edit |
| `engine` | consumes via durable pull consumers |
| `infra` | provisions NATS streams/consumers & KEDA triggers |

## See

- Source: `web/backend/src/domain/command.ts`
- Consumer dispatch: `engine/src/main.py`
