---
type: object
cluster: contracts
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/src/services/demo-snapshot.ts
---

# DemoSnapshot

Read-only golden demo fixture stored in MinIO (`uploads/demo-seed/manifest.json` + versioned `demo-seed/<snapshotId>/` objects).

## Why this shape

The lab's sample photo/video batches total ~700 MB — too large for git or the Docker image. Storing a versioned snapshot in MinIO enables atomic snapshot swaps (manifest written last, old prefix deleted after) and fast server-side `CopyObject` restores without touching any live user's data.

## Shape

- Zod-validated `demoSnapshotManifestSchema` (`version: 1`, `snapshotId`, `createdAt`, `faceLists[]`, `batches[]` with `jobs[]`).
- Stores no usernames or user IDs; restore generates fresh UUIDs, remaps `whitelistKeys`/`whitelistNames`/`replacesJobId`, and copies objects into the configured `DEMO_USER_USERNAME` account.

Citations: `web/backend/src/services/demo-snapshot.ts:9-69`, `web/backend/src/services/demo.service.ts:78-258`

## Connected to

- **owns:** `demo-seed/<snapshotId>/...` objects in `uploads` and `results`
- **owned-by:** [StorageBuckets](storage-buckets.md)
- **joins:** [User](../data/user.md), [Batch](../data/batch.md), [FaceList](../data/face-list.md)
- **looks-like-but-is-not:** Live demo user rows in Postgres (those are ephemeral copies wiped and restored by `demo.js reset`)

## If you change this

- **Hits:** `web/backend/src/services/demo-snapshot.ts`, `web/backend/src/services/demo.service.ts`, `web/backend/src/scripts/demo.ts`.
- **Does not hit:** `web/frontend`, `engine/`, or non-demo users.

## Surfaces

| Surface | Role |
|---|---|
| `web/backend` (`demo.js snapshot`) | writes atomically from a source user (read-only on source) |
| `web/backend` (`demo.js seed / reset`) | reads & copies into the demo account |

## See

- Schema & helpers: `web/backend/src/services/demo-snapshot.ts`
- Orchestration: `web/backend/src/services/demo.service.ts`
