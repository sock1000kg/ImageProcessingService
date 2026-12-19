---
type: object
cluster: data
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/prisma/schema.prisma
---

# Job

One image or video redaction unit (`jobs` table) tracking MinIO keys, lifecycle `JobStatus`, detection summary, and human review marks.

## Why this shape

Edits create a new `Job` pointing to the prior one via `replacesJobId` instead of mutating outputs in place, so the previous result stays intact if re-rendering fails; `reviewedAt` (images) and `reviewedTrackIds` (videos) persist review state directly on the row.

## Shape

- `id` (UUID PK), `batchId` (FK -> `batches.id` cascade), `originalFilename`, `inputKey` (`uploads`), `outputKey` (`results`), `inputBytes`, `resultBytes`.
- `status` (`PENDING | QUEUED | PROCESSING | COMPLETED | FAILED`), `progress` (`0–100`), `stage`, `resultSummary` (`Json`), `error` (`Json`).
- `whitelistRefs` (`Int[]` positional indices into `Batch.whitelistKeys`), `replacesJobId`, `reviewedAt`, `reviewedTrackIds` (`Int[]`).

Citations: `web/backend/prisma/schema.prisma:10-18`, `web/backend/prisma/schema.prisma:85-114`, `web/backend/src/services/job-events.service.ts:97-115`

## Connected to

- **owns:** none
- **owned-by:** [Batch](batch.md)
- **joins:** [JobCommand](../contracts/job-command.md), [JobEvent](../contracts/job-event.md), [StorageBuckets](../contracts/storage-buckets.md)
- **looks-like-but-is-not:** `Batch.whitelistKeys` (`whitelistRefs` are positional indices into it — removing a key without remapping shifts indices)

## If you change this

- **Hits:** `web/backend/src/repositories/job.repository.ts`, `web/backend/src/services/job.service.ts`, `web/backend/src/services/job-events.service.ts`, `web/backend/src/services/demo.service.ts` (snapshot/restore + active-job skip on reset), `web/backend/src/auth.ts` (`deleteAccount` active-job guard), `web/frontend/src/hooks/useReview.ts`.
- **Does not hit:** `engine/` schema (unless [JobCommand](../contracts/job-command.md) or [JobEvent](../contracts/job-event.md) payload changes).

## Surfaces

| Surface | Role |
|---|---|
| `web/backend` | reads / writes |
| `web/frontend` | reads / patches review & edit via `/api/jobs` |
| `engine` | indirect via NATS `JobCommand` / `JobEvent` |

## See

- Source: `web/backend/prisma/schema.prisma`
- State transitions: `web/backend/src/domain/job-state.ts`
