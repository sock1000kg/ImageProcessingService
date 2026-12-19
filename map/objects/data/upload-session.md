---
type: object
cluster: data
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/prisma/schema.prisma
---

# UploadSession

In-progress S3 multipart upload tracker (`upload_sessions` table) used for chunked video uploads.

## Why this shape

Videos exceed Cloudflare's 100 MB per-request cap, so they upload in 8 MB chunks via S3 multipart; `lastActivityAt` lets `upload-cleanup.service.ts` abort abandoned uploads without killing active ones.

## Shape

- `id` (UUID PK), `userId`, `batchId`, `objectKey`, `filename`, `contentType`, `totalBytes`, `uploadId` (S3 multipart ID), `lastActivityAt`.

Citations: `web/backend/prisma/schema.prisma:116-133`, `web/backend/src/services/upload.service.ts`, `web/backend/src/services/upload-cleanup.service.ts`

## Connected to

- **owns:** in-flight S3 multipart upload in [StorageBuckets](../contracts/storage-buckets.md) (`uploads`)
- **owned-by:** [User](user.md), [Batch](batch.md)
- **joins:** none
- **looks-like-but-is-not:** [Job](job.md) (a `Job` row is created only after `completeMultipartUpload` + `ffprobe` validation succeed)

## If you change this

- **Hits:** `web/backend/src/services/upload.service.ts`, `web/backend/src/services/upload-cleanup.service.ts`, `web/backend/src/auth.ts` (`deleteAccount`), `web/backend/src/services/demo.service.ts` (`resetDemoAccount`), `web/frontend/src/api.ts`.
- **Does not hit:** `engine/` (never sees incomplete uploads), photo uploads (single-request multer).

## Surfaces

| Surface | Role |
|---|---|
| `web/backend` | reads / writes via `/api/uploads` + cleanup timer |
| `web/frontend` | drives multipart lifecycle in `api.ts` |
| `engine` | none |

## See

- Source: `web/backend/prisma/schema.prisma`
- Service: `web/backend/src/services/upload.service.ts`
