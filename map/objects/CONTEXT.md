# Objects — Noun Library

Durable nouns of RedactFunnel, clustered by how an editor asks rather than by folder layout.

## Clusters

| Cluster | Index | What lives here |
|---|---|---|
| `data/` | [data/_index.md](data/_index.md) | PostgreSQL / Prisma models: `user`, `batch`, `job`, `face-list`, `upload-session`, `refresh-token` |
| `contracts/` | [contracts/_index.md](contracts/_index.md) | Cross-boundary formats & storage: `batch-config`, `job-command`, `job-event`, `storage-buckets`, `demo-snapshot` |
| `runtime/` | [runtime/_index.md](runtime/_index.md) | Deployable units: `web-app`, `engine-workers`, `k8s-tenant` |

## Rules

- Open the cluster's `_index.md` first, then only the card(s) you need.
- Regenerate `_index.md` with `python3 -I map/_tools/index.py map/objects/<cluster>` after editing cards.
