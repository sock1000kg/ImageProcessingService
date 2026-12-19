---
type: object
cluster: data
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/prisma/schema.prisma
---

# FaceList (UI: "Allow list")

Saved reusable set of reference face photos (`face_lists` table) stored under `uploads/lists/<userId>/<listId>/`.

## Why this shape

Batches reference a saved face list's S3 keys directly in `Batch.whitelistKeys` instead of copying files per batch, saving storage while requiring active-batch protection during demo reset.

## Shape

- `id` (UUID PK), `userId` (FK -> `users.id` cascade), `name` (`VARCHAR(100)`), `keys` (`String[]`), `faceNames` (`Json` map of key -> original filename), `createdAt`.
- Object path convention: `uploads/lists/<userId>/<listId>/face-<n|uuid>.<ext>`.

Citations: `web/backend/prisma/schema.prisma:56-68`, `web/backend/src/services/face-list.service.ts:71-135`

## Connected to

- **owns:** face photo objects under `uploads/lists/<userId>/<listId>/` in [StorageBuckets](../contracts/storage-buckets.md)
- **owned-by:** [User](user.md)
- **joins:** [Batch](batch.md) (referenced by key in `Batch.whitelistKeys`)
- **looks-like-but-is-not:** `Batch.config.whitelistPlates` (plate allow list is plain strings inside JSON config, not a `FaceList`)

## If you change this

- **Hits:** `web/backend/src/services/face-list.service.ts`, `web/backend/src/services/batch.service.ts` (allow-list binding), `web/backend/src/services/demo.service.ts` (snapshot key remapping & active-batch protection on reset), `web/frontend/src/components/SavedFaceListsPanel.tsx`.
- **Does not hit:** `engine/src/processors/plate_ocr.py`.

## Surfaces

| Surface | Role |
|---|---|
| `web/backend` | reads / writes via `/api/face-lists` |
| `web/frontend` | reads / writes (`SavedFaceListsPanel`, `BatchCreateForm`) |
| `engine` | reads face photos via S3 keys in `JobCommand` |

## See

- Source: `web/backend/prisma/schema.prisma`
- Service: `web/backend/src/services/face-list.service.ts`
