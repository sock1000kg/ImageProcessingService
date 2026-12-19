---
type: object
cluster: data
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/prisma/schema.prisma
---

# Batch

A user's processing group (`batches` table) holding shared redaction `config`, face allow-list references, and child `Job`s.

## Why this shape

Config and whitelist references live once on the batch so multi-file uploads, reruns, and zip downloads share one contract; `deleteRequestedAt` enables background MinIO cleanup without blocking HTTP requests.

## Shape

- `id` (UUID PK), `userId` (FK -> `users.id` cascade), `name` (`VARCHAR(100)`), `config` (`Json` — see [BatchConfig](../contracts/batch-config.md)).
- `whitelistKeys` (`String[]`), `whitelistNames` (`Json` map of key -> display name), `whitelistDeletedAt` (retry marker if whitelist cleanup fails).
- `startedAt` (`null` while draft), `deleteRequestedAt` (soft-delete tombstone purged by `retention.service.ts`).

Citations: `web/backend/prisma/schema.prisma:20-39`, `web/backend/src/services/batch.service.ts:25-145`, `web/backend/src/services/retention.service.ts`

## Connected to

- **owns:** [Job](job.md), [UploadSession](upload-session.md)
- **owned-by:** [User](user.md)
- **joins:** [BatchConfig](../contracts/batch-config.md), [FaceList](face-list.md) (via `whitelistKeys` referencing `uploads/lists/<userId>/<listId>/...`)
- **looks-like-but-is-not:** [DemoSnapshot](../contracts/demo-snapshot.md) (read-only MinIO manifest, not a live `batches` row)

## If you change this

- **Hits:** `web/backend/src/services/batch.service.ts`, `web/backend/src/services/demo.service.ts` (snapshot/restore/reset), `web/backend/src/services/retention.service.ts`, `web/backend/src/dto/batch.dto.ts`, `web/frontend/src/hooks/useBatch.ts`.
- **Does not hit:** `engine/` directly (workers only see [JobCommand](../contracts/job-command.md) messages, never Postgres).

## Surfaces

| Surface | Role |
|---|---|
| `web/backend` | reads / writes |
| `web/frontend` | reads / writes via `/api/batches` |
| `engine` | none |

## See

- Source: `web/backend/prisma/schema.prisma`
- Service: `web/backend/src/services/batch.service.ts`
