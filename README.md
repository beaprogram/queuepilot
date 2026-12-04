# QueuePilot

[Open the live job console](https://queuepilot-8mk6.onrender.com/). Run a sample job to see normal processing, retry, or dead-lettering. The free service can take about a minute to wake after inactivity.

[![Verify](https://github.com/beaprogram/queuepilot/actions/workflows/verify.yml/badge.svg)](https://github.com/beaprogram/queuepilot/actions/workflows/verify.yml)

A durable document-processing queue with Kubernetes worker autoscaling. The API accepts fictional text jobs with idempotency keys. Workers count lines and hash content. Redis coordinates queued, leased, delayed, completed and dead-letter states using atomic Lua scripts.

## Run locally

```sh
docker compose up -d --build --wait
curl http://127.0.0.1:8763/health
curl http://127.0.0.1:8763/metrics
curl -H 'Content-Type: application/json' -d '{"text":"overview\nchecks","mode":"failOnce"}' http://127.0.0.1:8763/jobs
```

Read `GET /jobs/<id>` until the result appears. The synthetic fail-once mode succeeds on its second attempt. The always-fail mode enters the dead-letter queue after its third. The Compose endpoint is a loopback-only demo for fictional input.

## Kubernetes demo

Use Docker, kind, Helm, kubectl and Python 3. Run `./scripts/kind-up.sh` and the port-forward command it prints. In another terminal, run `python3 scripts/k8s_demo.py`. The test injects a 34-job backlog, observes worker scale-out, checks terminal outcomes, restarts the Redis pod and checks that its persistent record survives.

## Delivery guarantees

Redis server time defines the lease deadline. Each claim receives a unique token and only an unexpired matching token may publish a result. Expired claims return to the ready list or exhaust the attempt limit. Processing may execute multiple times while result publication remains fenced. Redis persists local state with an append-only file on a Kubernetes PVC. KEDA observes the ready list, with one worker kept awake to recycle delayed jobs and expired leases.

`npm ci && npm test` verifies the real Redis API path, idempotency, delayed retry, dead-letter recording and rejection of stale results. The verification harness uses a separate key namespace.

## Recorded cluster run

In the local kind cluster, KEDA scaled from one to three ready workers within 9.73 seconds. All 34 jobs reached a terminal state by the 41.17-second sample. The 33 successful jobs included the fail-once retry. The deliberately failing job reached the dead-letter queue. The recorded result was unchanged after restarting Redis on its persistent volume, with recovery verified in 3.68 seconds. [Run evidence](docs/kubernetes-evidence.json)

## Continuous verification

GitHub Actions starts a Kubernetes cluster on a Linux runner and runs the same 34-job workload. The run summary reports ready replicas, terminal jobs, and Redis recovery evidence. The cluster exists for the duration of the verification job.

For a dedicated server, see [Deploy QueuePilot to Kubernetes](docs/deployment.md).

## Public web deployment

The Render blueprint runs the job console and a single worker on one free web service. Set `REDIS_URL` to a dedicated TLS-enabled Valkey or Redis connection in the service's secret settings. For Aiven Valkey, use the `rediss://` scheme with the endpoint and credentials Aiven provides. The hosted queue accepts built-in sample workloads, limits concurrent and per-minute admissions, and retains up to 500 jobs. Kubernetes scaling is verified in the separate cluster workflow.

Use `node verify-hosted.mjs https://your-service.onrender.com` to check normal processing, retry, and dead-letter behavior. Render can pause the worker while the service is idle. Queued jobs and leases remain in the external store so processing can resume when the web service wakes.
