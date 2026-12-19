---
type: process
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
consumes:
  - ../objects/data/user.md
  - ../objects/data/refresh-token.md
  - ../objects/contracts/storage-buckets.md
produces:
  - ../objects/data/user.md
  - ../objects/data/refresh-token.md
---

# auth-and-account

Handles registration, sign-in, token rotation, password changes, and full account deletion with demo-account protection.

## Input → Movement → Output

The browser sends username/password credentials (plus `registerKey` on sign-up) to `/api/auth/*`. The backend validates against `usernameSchema`, verifies `scrypt` hashes, enforces demo-account restrictions, and manages `HttpOnly` refresh cookies plus short-lived HS256 access tokens. Account deletion blocks if any `QUEUED`/`PROCESSING` jobs exist, purges all user MinIO objects concurrently, and cascades the `User` row.

## Why this shape

Separating a 15-minute in-memory access JWT from a DB-backed rotating refresh cookie limits XSS blast radius while allowing instant revocation on logout, password change, or demo reset.

## Steps

1. Validate input via `usernameSchema` (`web/backend/src/config.ts:10-16`) in `web/backend/src/controllers/auth.controller.ts:19-39`.
2. Register (`registerUser`, constant-time `REGISTER_KEY` check) or authenticate (`authenticateUser`) in `web/backend/src/auth.ts:149-176`.
3. Issue access JWT (`username` claim) + rotated `RefreshToken` (`web/backend/src/auth.ts:73-84`, `241-278`) via `Set-Cookie: imgproc_refresh`.
4. `changePassword` and `deleteAccount` (`web/backend/src/auth.ts:178-240`) reject `isDemoUsername(user.username)` with `400 DEMO_ACCOUNT_RESTRICTED`; `deleteAccount` also rejects active jobs (`409 ACTIVE_BATCHES_EXIST`), wipes MinIO via `runWithConcurrency`, then deletes `users`.
5. Frontend `SettingsPage` (`web/frontend/src/pages/SettingsPage.tsx`) hosts `ChangePasswordForm` and `DeleteAccountForm`; `LoginPage` fetches `GET /api/limits` for the optional `"Just looking?"` demo panel.

## If you change this

- **Hits:** `web/backend/src/auth.ts`, `web/backend/src/controllers/auth.controller.ts`, `web/frontend/src/auth.ts`, `web/frontend/src/context/AuthContext.tsx`, `infra/bench/run.sh`.
- **Does not hit:** `engine/` (workers never authenticate users).

## Surfaces

| Surface | Role |
|---|---|
| `web/frontend` | drives `/login`, `/register`, `/settings` |
| `web/backend` | enforces auth, rate limits (`authLimit`, `refreshLimit`), and demo guards |

## See

- Objects: [User](../objects/data/user.md), [RefreshToken](../objects/data/refresh-token.md), [WebApp](../objects/runtime/web-app.md)
- Source: `web/backend/src/auth.ts`
