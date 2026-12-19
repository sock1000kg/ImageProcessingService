---
type: process
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
consumes:
  - ../objects/runtime/web-app.md
  - ../objects/runtime/engine-workers.md
  - ../objects/runtime/k8s-tenant.md
produces:
  - ../objects/runtime/k8s-tenant.md
---

# deploy-and-seal

Builds and publishes container images, seals secrets with `kubeseal`, renders Kustomize + Helm manifests, and rolls out to the Lab-sock k3s cluster.

## Input → Movement → Output

Merging to `main` triggers `.github/workflows/images.yml` to build and push `socknot1000kg/imgproc-web:main` and/or `imgproc-engine:main`. When secrets change, `infra/seal.sh` encrypts gitignored `infra/app/real-secret.yaml` into `infra/app/sealed-secret.yaml`. Running `KUBE_CONTEXT=default infra/deploy.sh app` applies rendered manifests, runs `nats-setup` and `minio-setup` jobs, and `deployment/web` auto-applies Prisma migrations on pod boot.

## Why this shape

`infra/verify-render.sh` catches manifest regressions and RAM-budget overflows (<= 2560 Mi) locally before anything touches the lab; `kubeseal` keeps plaintext credentials out of git; running `prisma migrate deploy` in `web/Dockerfile` `CMD` ensures schema and code stay in lockstep on rollout.

## Steps

1. CI (`.github/workflows/images.yml`) builds and pushes `linux/amd64` images tagged `:main` and `:<sha>` on pushes to `main` (or manual `docker build/push`).
2. If secrets changed: edit `infra/app/real-secret.yaml` (gitignored) and run `infra/seal.sh` to regenerate `infra/app/sealed-secret.yaml`.
3. Validate locally with `bash infra/verify-render.sh` (never applies to a cluster).
4. Apply to lab: `KUBE_CONTEXT=default infra/deploy.sh app` (`infra/deploy.sh:93-108`), followed by `kubectl --context default -n imgproc rollout restart deployment/web` if only the `:main` image tag updated.

## If you change this

- **Hits:** `infra/app/`, `infra/deploy.sh`, `infra/verify-render.sh`, `.github/workflows/images.yml`, `web/Dockerfile`, `engine/Dockerfile`.
- **Does not hit:** `web/frontend` UI logic or `engine/src/` ML code.

## Surfaces

| Surface | Role |
|---|---|
| GitHub Actions | builds & pushes Docker Hub images |
| Maintainer | runs `seal.sh`, `verify-render.sh`, `deploy.sh app` |
| Lab-sock k3s (`default` context) | runs `imgproc` workloads |

## See

- Objects: [K8sTenant](../objects/runtime/k8s-tenant.md), [WebApp](../objects/runtime/web-app.md), [EngineWorkers](../objects/runtime/engine-workers.md)
- Source: `infra/deploy.sh`, `infra/seal.sh`, `.github/workflows/images.yml`
