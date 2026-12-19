---
type: object
cluster: data
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/prisma/schema.prisma
---

# RefreshToken

Server-side revocable refresh token (`refresh_tokens` table) backing the `HttpOnly` `imgproc_refresh` cookie.

## Why this shape

Storing only the SHA-256 `tokenHash` with atomic conditional revocation (`where: { id, revokedAt: null }`) prevents token replay under concurrent refreshes and allows instant logout/password-change invalidation.

## Shape

- `id` (UUID PK), `userId` (FK -> `users.id` cascade), `tokenHash` (`VARCHAR(64)`, unique), `expiresAt`, `revokedAt`, `createdAt`.

Citations: `web/backend/prisma/schema.prisma:70-83`, `web/backend/src/auth.ts:118-145`, `web/backend/src/auth.ts:241-278`

## Connected to

- **owns:** none
- **owned-by:** [User](user.md)
- **joins:** none
- **looks-like-but-is-not:** Access JWT (stateless 15-min HS256 token held in frontend memory, never stored in Postgres)

## If you change this

- **Hits:** `web/backend/src/auth.ts` (`issueRefreshToken`, `rotateRefreshToken`, `revokeRefreshToken`, `changePassword`), `web/backend/src/controllers/auth.controller.ts`, `web/backend/src/services/demo.service.ts` (`resetDemoAccount`).
- **Does not hit:** `engine/`, `web/frontend` storage (cookie is `HttpOnly`, sent automatically on `/api/auth`).

## Surfaces

| Surface | Role |
|---|---|
| `web/backend` | reads / writes |
| `web/frontend` | opaque `HttpOnly` cookie (`Path=/api/auth`) |
| `engine` | none |

## See

- Source: `web/backend/prisma/schema.prisma`
- Token rotation: `web/backend/src/auth.ts`
