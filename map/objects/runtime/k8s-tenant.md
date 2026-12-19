---
type: object
cluster: runtime
universe: live
status: verified
verified_at: 2026-12-19
verified_ref: ed90269
entity: infra/app/kustomization.yaml
---

# K8sTenant (`imgproc` namespace)

Kustomize + Helm deployment of RedactFunnel on the **Lab-sock** k3s cluster (`home-server`, 2C/4T, 12 GB RAM, HDD).

## Why this shape

`infra/app` is a single-namespace tenant (`imgproc`) that plugs into the lab's existing Traefik Gateway API, `cloudflared` tunnel, `sealed-secrets` controller, and VictoriaMetrics stack without modifying shared cluster services; `verify-render.sh` enforces steady-state memory limits (<= 2560 Mi).

## Shape

- Workloads (`infra/app/`): `web/` (`deployment`, `service`, `route`, `demo-configmap`, `demo-reset-cronjob`), `engine-workers/` (`image-worker`, `video-worker`, `scaledobjects`), `postgresql/` (Bitnami 18.6.0), `nats/` (JetStream + `nats-setup` Job), `minio/` (custom image + `minio-setup` Job + `blob-imgproc` HTTPRoute), `sealed-secret.yaml`.
- Cluster-wide KEDA install: `infra/cluster/keda/`.
- Scripts: `infra/deploy.sh [cluster|app]`, `infra/seal.sh`, `infra/verify-render.sh`, `infra/smoke-test.sh`.
- Shared demo email: `ConfigMap/web-demo-config` (`DEMO_USER_USERNAME: demo`) referenced by both `deployment/web` and `cronjob/web-demo-reset`.

Citations: `infra/app/kustomization.yaml`, `infra/app/web/demo-configmap.yaml:1-10`, `infra/app/web/deployment.yaml:166-180`, `infra/app/web/demo-reset-cronjob.yaml:1-91`, `infra/deploy.sh:93-108`

## Connected to

- **owns:** Kubernetes manifests, KEDA ScaledObjects, SealedSecrets, HTTPRoutes
- **owned-by:** Lab-sock k3s cluster (`kubectl --context default`)
- **joins:** [WebApp](web-app.md), [EngineWorkers](engine-workers.md), [StorageBuckets](../contracts/storage-buckets.md)
- **looks-like-but-is-not:** `infra/docker-compose.yaml` (local dev stack, not deployed to k3s)

## If you change this

- **Hits:** `infra/verify-render.sh`, `infra/deploy.sh`, live `imgproc` namespace on `default` context.
- **Does not hit:** `infra/cluster/keda/` unless KEDA version/CRDs change.

## Surfaces

| Surface | Role |
|---|---|
| Maintainer | runs `infra/seal.sh` and `KUBE_CONTEXT=default infra/deploy.sh app` |
| Traefik Gateway + Cloudflare Tunnel | routes public HTTPS traffic into `web` and `minio` |
| GitHub Actions (`.github/workflows/images.yml`) | pushes `:main` and `:<sha>` images to Docker Hub |

## See

- Root kustomization: `infra/app/kustomization.yaml`
- Deploy script: `infra/deploy.sh`
