---
type: process
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
consumes:
  - ../objects/data/user.md
  - ../objects/data/batch.md
  - ../objects/data/face-list.md
  - ../objects/contracts/demo-snapshot.md
  - ../objects/contracts/storage-buckets.md
produces:
  - ../objects/contracts/demo-snapshot.md
  - ../objects/data/batch.md
  - ../objects/data/face-list.md
---

# demo-snapshot-and-reset

Snapshots golden batches into MinIO (`demo-seed/`), seeds the demo user, and resets it daily without disrupting in-flight worker jobs.

## Input → Movement → Output

An operator runs `demo.js snapshot --from-username <user>` to copy a source user's batches and face lists into a versioned `demo-seed/<snapshotId>/` prefix and atomically write `demo-seed/manifest.json`. Daily at 03:00 UTC (or manually via `demo.js reset`), `resetDemoAccount` validates the manifest first, skips any demo batch with `QUEUED`/`PROCESSING` jobs (plus any `FaceList` referenced by its `whitelistKeys`), wipes inactive MinIO prefixes and DB rows, and restores the golden snapshot via bulk `createMany` inside a 60s transaction.

## Why this shape

Validating `manifest.json` before wiping prevents data loss on a broken snapshot; skipping active batches prevents workers from hitting 404s or leaving orphaned results; bulk `createMany` + 60s transaction avoids Prisma's 5s default timeout on 600+ jobs.

## Steps

1. CLI entrypoint `web/backend/src/scripts/demo.ts` dispatches `seed`, `reset`, or `snapshot` using Node 22 `parseArgs`.
2. `snapshotDemoFromUser` (`web/backend/src/services/demo.service.ts:78-258`) copies objects concurrently via `copyObjectIfExists` into `demo-seed/<snapshotId>/`, remaps `whitelistRefs` if any whitelist key was missing, writes `manifest.json` last, and deletes the prior snapshot prefix.
3. `resetDemoAccount` (`web/backend/src/services/demo.service.ts:415-535`) validates `manifest.json` first, partitions active vs inactive batches, protects referenced face lists, deletes only exact inactive IDs (re-checking no jobs became active mid-reset), updates `passwordHash`, and calls `seedDemoAccount({ force: true })`.
4. `infra/app/web/demo-reset-cronjob.yaml` runs `node backend/dist/scripts/demo.js reset` daily at `0 3 * * *` reading `DEMO_USER_USERNAME` from `ConfigMap/web-demo-config`.

## If you change this

- **Hits:** `web/backend/src/services/{demo.service,demo-snapshot}.ts`, `web/backend/src/scripts/demo.ts`, `infra/app/web/{demo-configmap,demo-reset-cronjob}.yaml`.
- **Does not hit:** Non-demo users or `engine/`.

## Surfaces

| Surface | Role |
|---|---|
| `cronjob/web-demo-reset` | runs daily reset automatically in `imgproc` |
| Operator | runs `demo.js snapshot` / `seed` / `reset` via `kubectl exec` or `npm run demo:*` |

## See

- Objects: [DemoSnapshot](../objects/contracts/demo-snapshot.md), [User](../objects/data/user.md), [K8sTenant](../objects/runtime/k8s-tenant.md)
- Source: `web/backend/src/services/demo.service.ts`, `web/backend/src/scripts/demo.ts`
