# RedactFunnel System Map

Walkable graph of RedactFunnel's nouns, processes, and change-impact waterfalls. The repo source files remain the sole source of truth; this map cites them and never replaces them.

## Universes

| Universe | Meaning |
|---|---|
| **live** | In force. Implement and cite against these. |
| **leftover** | Still on disk, no longer the main path. Touch only if explicitly in scope. |
| **ghost** | Named or retired, not wired (e.g. detection mode `accurate`). Do not implement against these. |

## Name collisions (product vs code)

| Product / UI term | Code / storage name |
|---|---|
| **RedactFunnel** | k8s namespace `imgproc`, Postgres DB/user `imgproc`, Docker images `socknot1000kg/imgproc-{web,engine}` |
| **Allow list** (face) | Prisma `FaceList` (`face_lists`), `/api/face-lists`, `uploads/lists/<userId>/<listId>/`, Batch `whitelistKeys` / `whitelistNames`, Job `whitelistRefs`, Engine `whitelist.py` |
| **Plate allow list** | `Batch.config.whitelistPlates` (JSON array inside `Batch.config`, Engine `plate_ocr.py` — not a DB table) |
| **Review mark / flag** | `Job.reviewedAt` (images) and `Job.reviewedTrackIds` (videos), UI hook `useReview.ts` |
| **Edit / re-render** | New `Job` row with `replacesJobId` -> Engine `image_render.py` / `video_render.py` (never overwrites old output) |
| **Detection mode `accurate`** | **ghost** (retired; `parseBatchConfig` maps stored `"accurate"` to `"fast"`; live modes are `"fast"` and `"max_privacy"`) |

## Where things live

| Folder | What it holds |
|---|---|
| [objects/CONTEXT.md](objects/CONTEXT.md) | Noun cards grouped into `data/`, `contracts/`, and `runtime/` |
| [processes/_index.md](processes/_index.md) | End-to-end movements that actually run |
| [effects/CONTEXT.md](effects/CONTEXT.md) | Change-impact catalog ("if changing X, open these cards") |
| [_meta/schema.md](_meta/schema.md) | Closed node types and frontmatter rules |
| `_templates/` | Blank starters (`object.md`, `process.md`) |
| `_tools/` | `index.py` (rebuilds `_index.md`), `links.py` (verifies every link) |

## Route by question

| Question | Go to |
|---|---|
| "What is X and what owns it?" | [objects/CONTEXT.md](objects/CONTEXT.md) |
| "How does flow Y run end to end?" | [processes/_index.md](processes/_index.md) |
| "If I change X, what breaks?" | [effects/CONTEXT.md](effects/CONTEXT.md) |
| "How do I update or verify this map?" | [CONTEXT.md](CONTEXT.md) |
