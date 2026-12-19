---
type: object
cluster: data
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/prisma/schema.prisma
---

# User

Tenant account row (`users` table) identified by a unique lowercase `username` and an `scrypt` password hash.

## Why this shape

Usernames (not emails) keep self-hosted and demo sign-in frictionless; every batch, face list, upload session, and refresh token cascades on user deletion so account removal leaves no DB orphans.

## Shape

- `id` (UUID PK), `username` (`VARCHAR(64)`, unique, normalized via `^[a-z0-9._-]+$`, 3–64 chars), `passwordHash` (`scrypt$<salt>$<hex>`), `createdAt`, `updatedAt`.
- Demo user is just a normal `User` whose `username` matches `config.DEMO_USER_USERNAME` (checked via `isDemoUsername`).

Citations: `web/backend/prisma/schema.prisma:41-54`, `web/backend/src/config.ts:8-16`, `web/backend/src/auth.ts:32-44`

## Connected to

- **owns:** [Batch](batch.md), [FaceList](face-list.md), [RefreshToken](refresh-token.md), [UploadSession](upload-session.md)
- **owned-by:** none
- **joins:** none
- **looks-like-but-is-not:** `DEMO_USER_USERNAME` config (env/ConfigMap selector, not a separate table)

## If you change this

- **Hits:** `web/backend/src/auth.ts` (JWT claims, login/register/delete), `web/backend/src/controllers/auth.controller.ts`, `web/backend/src/services/demo.service.ts`, `web/frontend/src/types.ts` (`User`), `infra/app/web/demo-configmap.yaml`, `infra/bench/run.sh`.
- **Does not hit:** `engine/` (workers never read `users`), `uploads/demo-seed/` golden snapshot (stores no username).

## Surfaces

| Surface | Role |
|---|---|
| `web/backend` | reads / writes (auth, demo scripts) |
| `web/frontend` | reads (`AuthContext`, `AppLayouts`, `DeleteAccountForm`) |
| `engine` | none |

## See

- Source: `web/backend/prisma/schema.prisma`
- Auth logic: `web/backend/src/auth.ts`
