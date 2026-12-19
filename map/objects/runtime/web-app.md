---
type: object
cluster: runtime
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/src/server.ts
---

# WebApp

Single-container Node 22 runtime (`socknot1000kg/imgproc-web:main`) serving the Express REST API, NATS event consumer, cleanup timer, and static React/Vite SPA.

## Why this shape

Bundling the compiled SPA (`frontend/dist`) behind Express removes a separate frontend proxy container and fits the lab node's tight RAM budget; container `CMD` runs `prisma migrate deploy` before starting `server.js`.

## Shape

- Backend routes (`web/backend/src/app.ts:25-31`): `/api/auth`, `/api/uploads`, `/api/limits` (public upload limits + env-gated `demo` creds with `Cache-Control: no-cache`), `/health` & `/ready` & `/api/stats`, `/api/face-lists`, `/api/batches`, `/api/jobs`.
- Frontend routes (`web/frontend/src/App.tsx:66-79`): `/login`, `/register`, `/` (Overview), `/library`, `/batches/new`, `/batches/:id`, `/batches/:id/rerun`, `/settings` (`ChangePasswordForm` + `DeleteAccountForm`).
- Background timer (`server.ts:14-26`): purges soft-deleted batches, retries whitelist cleanups, aborts abandoned multipart uploads every `CLEANUP_INTERVAL_MS`.
- Compiled CLI (`backend/dist/scripts/demo.js`): `seed | reset | snapshot`.

Citations: `web/Dockerfile:22`, `web/backend/src/server.ts:14-103`, `web/backend/src/app.ts:19-49`, `web/frontend/src/App.tsx:63-81`, `web/frontend/src/components/AppLayouts.tsx:35-64`

## Connected to

- **owns:** HTTP API, SPA bundle, Prisma migrations, demo CLI
- **owned-by:** [K8sTenant](k8s-tenant.md)
- **joins:** [User](../data/user.md), [Batch](../data/batch.md), [JobCommand](../contracts/job-command.md), [JobEvent](../contracts/job-event.md), [StorageBuckets](../contracts/storage-buckets.md)
- **looks-like-but-is-not:** [EngineWorkers](engine-workers.md) (WebApp runs `ffprobe` for upload validation, never ML inference or rendering)

## If you change this

- **Hits:** `web/Dockerfile`, `.github/workflows/images.yml` (web job), `infra/app/web/{deployment,demo-configmap,demo-reset-cronjob}.yaml`.
- **Does not hit:** `engine/` unless [JobCommand](../contracts/job-command.md) or [JobEvent](../contracts/job-event.md) changes.

## Surfaces

| Surface | Role |
|---|---|
| End users (browser) | reads / writes via Cloudflare -> Traefik -> `web:3000` |
| `web-demo-reset` CronJob | runs `node backend/dist/scripts/demo.js reset` using the same image |

## See

- Bootstrap: `web/backend/src/server.ts`
- Router: `web/backend/src/app.ts`, `web/frontend/src/App.tsx`
