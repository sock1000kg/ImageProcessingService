---
type: object
cluster: contracts
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/src/storage.ts
---

# StorageBuckets

Two private MinIO/S3 buckets (`uploads` and `results`) accessed internally via `s3Client` and by browsers via SigV4 presigned URLs from `s3PublicClient`.

## Why this shape

Two separate S3 clients are required because SigV4 signatures cover host and path: internal cluster traffic hits `minio:9000` while browser downloads must be signed against `S3_PUBLIC_ENDPOINT` (`https://blob-imgproc.sock1000kg.io.vn`).

## Shape

- `uploads` (`UPLOADS_BUCKET`):
  - `<batchId>/<jobId>/input.<ext>` — original photo/video
  - `<batchId>/whitelist/<file>` — ad-hoc batch whitelist photos
  - `lists/<userId>/<listId>/face-<n|uuid>.<ext>` — saved [FaceList](../data/face-list.md) photos
  - `demo-seed/manifest.json` + `demo-seed/<snapshotId>/...` — golden [DemoSnapshot](demo-snapshot.md)
- `results` (`RESULTS_BUCKET`):
  - `<batchId>/<jobId>/result.<ext>` (plus gzipped video tracks JSON)
  - `demo-seed/<snapshotId>/...` — golden demo results
- `STORAGE_CONCURRENCY = 8` and `runWithConcurrency` live here as the canonical bounded-concurrency helper.

Citations: `web/backend/src/storage.ts:24-75`, `web/backend/src/storage.ts:279-299`, `infra/app/minio/setup-buckets.sh`

## Connected to

- **owns:** all binary inputs, results, face photos, and demo snapshots
- **owned-by:** [K8sTenant](../runtime/k8s-tenant.md) (MinIO deployment)
- **joins:** [Job](../data/job.md), [FaceList](../data/face-list.md), [UploadSession](../data/upload-session.md), [DemoSnapshot](demo-snapshot.md)
- **looks-like-but-is-not:** Postgres (stores only keys and metadata, never media bytes)

## If you change this

- **Hits:** `web/backend/src/storage.ts`, `engine/src/storage.py`, `infra/app/minio/setup-buckets.sh`, `infra/app/minio/route.yaml`, `web/backend/src/services/{batch,face-list,upload,demo}.service.ts`.
- **Does not hit:** `web/frontend` directly (browsers only follow presigned URLs returned by the API).

## Surfaces

| Surface | Role |
|---|---|
| `web/backend` | reads / writes / deletes / presigns |
| `engine` | reads `uploads`, writes `results` |
| `web/frontend` | reads via presigned GET URLs |

## See

- Source: `web/backend/src/storage.ts`
- Provisioning: `infra/app/minio/setup-buckets.sh`
