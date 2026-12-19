---
type: object
cluster: contracts
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: web/backend/src/dto/batch-config.dto.ts
---

# BatchConfig

Validated redaction configuration JSON stored in `Batch.config` and serialized into worker `JobCommand`s.

## Why this shape

Centralizing defaults (`fast` vs `max_privacy` thresholds, style strengths, normalized `whitelistPlates`) in one Zod schema ensures legacy stored JSON (including the retired `accurate` mode) parses safely without breaking older batches.

## Shape

- `targets` (`["face", "plate"]`), `style` (`blur | pixelate | blackout`), `strength` (default 15 for blur, 8 for pixelate, omitted for blackout), `padding` (`0..0.5`).
- `quality` (`standard | high | max`), `format` (`original | jpg | jpeg | png | webp`; videos always resolve to `mp4` via `resolveOutputExtension`).
- `detectionMode` (`fast | max_privacy`; retired `accurate` falls back to `fast`), `faceConfidenceThreshold`, `plateConfidenceThreshold`, `reviewThreshold`, `similarityThreshold`.
- `whitelistPlates` (up to 20 normalized uppercase strings stripped of spaces/dots/hyphens).

Citations: `web/backend/src/dto/batch-config.dto.ts:7-65`, `web/backend/src/domain/command.ts:11-25`

## Connected to

- **owns:** none
- **owned-by:** [Batch](../data/batch.md)
- **joins:** [JobCommand](job-command.md)
- **looks-like-but-is-not:** [FaceList](../data/face-list.md) (face allow lists are DB rows + S3 files; `whitelistPlates` is plain strings inside `BatchConfig`)

## If you change this

- **Hits:** `web/backend/src/dto/batch-config.dto.ts`, `web/backend/src/domain/command.ts`, `engine/src/processors/image_redact.py`, `engine/src/processors/video_redact.py`, `web/frontend/src/components/RedactionConfigForm.tsx`.
- **Does not hit:** `web/backend/prisma/schema.prisma` (`Batch.config` is untyped `Json`).

## Surfaces

| Surface | Role |
|---|---|
| `web/frontend` | writes via `RedactionConfigForm` / `PlateAllowList` |
| `web/backend` | validates, stores, and maps into `JobCommand` |
| `engine` | reads `params` from `JobCommand` |

## See

- Source: `web/backend/src/dto/batch-config.dto.ts`
