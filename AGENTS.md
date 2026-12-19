# RedactFunnel

Event-driven cloud-native privacy service that detects and redacts faces and license plates in photos and videos, with face and plate allow lists.

## Where things live

| Folder | What it holds |
|---|---|
| `map/` | System map: nouns, processes, and change-impact index ([map/AGENTS.md](map/AGENTS.md)) |
| `web/` | Express + Prisma backend (`web/backend/`) and React + Vite SPA (`web/frontend/`) |
| `engine/` | Python async NATS JetStream workers for image/video detection, tracking, and rendering |
| `infra/` | Kustomize + Helm k3s manifests (`infra/app/`), KEDA (`infra/cluster/keda/`), deploy/seal/bench scripts |
| `docs/` | Architecture, integration contracts, and design decisions |
| `.relayer/` | Relay workflow rules ([.relayer/rules.md](.relayer/rules.md)) and loop state |

## Route by task

| If you are... | Open |
|---|---|
| Orienting on the codebase or checking what a change hits | [map/AGENTS.md](map/AGENTS.md) |
| Tracing impact before editing a table, contract, or service | [map/effects/CONTEXT.md](map/effects/CONTEXT.md) |
| Editing web API, DB schema, or frontend UI | [map/objects/runtime/web-app.md](map/objects/runtime/web-app.md) |
| Editing Python detection, whitelist, OCR, or rendering | [map/objects/runtime/engine-workers.md](map/objects/runtime/engine-workers.md) |
| Editing Kubernetes manifests, secrets, or deploy scripts | [map/objects/runtime/k8s-tenant.md](map/objects/runtime/k8s-tenant.md) |

## Verification

- Web: `cd web && npm run lint && npm run test && npm run build`
- Engine: `uv run --directory engine pytest`
- Infra: `bash infra/verify-render.sh`
- System map links: `python3 -I map/_tools/links.py map`
