---
type: object
cluster: contracts
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/src/dto/job-event.dto.ts
---

# JobEvent

NATS JetStream telemetry message emitted by `engine` workers on `jobs.events` (`JOB_EVENTS`) and consumed by `web/backend`.

## Why this shape

`applyJobEvent` is idempotent under JetStream redelivery: unknown jobs are silently dropped (safe if a batch/demo was deleted mid-flight), terminal jobs are not overwritten, and video track summaries are fetched from MinIO with per-frame `boxes` stripped before Postgres storage.

## Shape

- `jobId` (UUID), `status` (`PROCESSING | COMPLETED | FAILED`), optional `batchId`, `progress`, `stage`, `result: { bucket, key }`, `resultSummary`, `error: { code, message }`, `timestamp`.
- `WHITELIST_REFERENCE_ERROR` messages have internal S3 keys rewritten to user-facing filenames in `sanitizeWhitelistReferenceErrorMessage`.

Citations: `web/backend/src/dto/job-event.dto.ts:7-19`, `web/backend/src/services/job-events.service.ts:20-120`, `engine/src/messaging.py`

## Connected to

- **owns:** none
- **owned-by:** none (ephemeral JetStream message)
- **joins:** [Job](../data/job.md), [EngineWorkers](../runtime/engine-workers.md), [WebApp](../runtime/web-app.md)
- **looks-like-but-is-not:** [JobCommand](job-command.md) (web -> engine dispatch)

## If you change this

- **Hits:** `web/backend/src/dto/job-event.dto.ts`, `web/backend/src/services/job-events.service.ts`, `web/backend/src/domain/job-state.ts`, `engine/src/messaging.py`.
- **Does not hit:** KEDA autoscalers (KEDA watches `IMAGE_JOBS` and `VIDEO_JOBS`, not `JOB_EVENTS`).

## Surfaces

| Surface | Role |
|---|---|
| `engine` | publishes progress, completion, failure, and timeout events |
| `web/backend` | consumes via `backend-job-events` durable consumer |

## See

- Source: `web/backend/src/dto/job-event.dto.ts`
- Handler: `web/backend/src/services/job-events.service.ts`
