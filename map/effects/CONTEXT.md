# Effects — Change-Impact Index

Open the cards listed for what you are about to change before editing. This index routes — it does not copy waterfalls. If this index disagrees with a card, fix the card.

## Outward (if you are changing X inside the repo)

| If you are changing... | Open these cards first |
|---|---|
| User auth, username rules, JWT, or account deletion | [User](../objects/data/user.md), [RefreshToken](../objects/data/refresh-token.md), [auth-and-account](../processes/auth-and-account.md) |
| Batch fields, redaction options, or thresholds | [Batch](../objects/data/batch.md), [BatchConfig](../objects/contracts/batch-config.md), [JobCommand](../objects/contracts/job-command.md) |
| Job status, review marks, edits, or reruns | [Job](../objects/data/job.md), [JobEvent](../objects/contracts/job-event.md), [job-edit-and-rerun](../processes/job-edit-and-rerun.md) |
| Face allow lists or MinIO object key layout | [FaceList](../objects/data/face-list.md), [StorageBuckets](../objects/contracts/storage-buckets.md), [demo-snapshot-and-reset](../processes/demo-snapshot-and-reset.md) |
| Video chunked upload limits or `ffprobe` validation | [UploadSession](../objects/data/upload-session.md), [StorageBuckets](../objects/contracts/storage-buckets.md), [batch-lifecycle](../processes/batch-lifecycle.md) |
| NATS subjects, streams, or worker dispatch/events | [JobCommand](../objects/contracts/job-command.md), [JobEvent](../objects/contracts/job-event.md), [EngineWorkers](../objects/runtime/engine-workers.md) |
| Demo account credentials, snapshot, or CronJob reset | [DemoSnapshot](../objects/contracts/demo-snapshot.md), [demo-snapshot-and-reset](../processes/demo-snapshot-and-reset.md), [K8sTenant](../objects/runtime/k8s-tenant.md) |
| Kubernetes manifests, memory limits, secrets, or Dockerfiles | [K8sTenant](../objects/runtime/k8s-tenant.md), [WebApp](../objects/runtime/web-app.md), [deploy-and-seal](../processes/deploy-and-seal.md) |

## Outside-in (external consumers pointing into this repo/cluster)

Changes to these surfaces can break silently because nothing inside the repo references them:

| External consumer | What it depends on | Card |
|---|---|---|
| **Cloudflare Tunnel + Traefik Gateway (`traefik` ns)** | `HTTPRoute/web`, `HTTPRoute/minio-blob` (`S3_PUBLIC_ENDPOINT`), `CLIENT_IP_HEADER=cf-connecting-ip`, 100 MB per-request limit (photos & 8 MB video chunks) | [K8sTenant](../objects/runtime/k8s-tenant.md), [StorageBuckets](../objects/contracts/storage-buckets.md) |
| **Docker Hub (`socknot1000kg/imgproc-{web,engine}`)** | `:main` tag pulled by `deployment/web`, `cronjob/web-demo-reset`, and engine worker deployments (`imagePullPolicy: Always`) | [WebApp](../objects/runtime/web-app.md), [EngineWorkers](../objects/runtime/engine-workers.md) |
| **Lab-sock `sealed-secrets` (`kube-system` ns)** | `imgproc-minio`, `imgproc-postgres`, `imgproc-web-auth` keys (`jwtSecret`, `registerKey`, `demoPassword`) | [deploy-and-seal](../processes/deploy-and-seal.md) |
| **Lab-sock Prometheus / VictoriaMetrics** | Postgres exporter metrics port `9187` and pod annotations | [K8sTenant](../objects/runtime/k8s-tenant.md) |
| **GitHub Actions (`.github/workflows/images.yml`)** | Path filters (`web/**`, `engine/src/**`, `engine/models/**`, Dockerfiles) and `dockerhub` environment secrets | [deploy-and-seal](../processes/deploy-and-seal.md) |
