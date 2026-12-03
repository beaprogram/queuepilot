# Deploy QueuePilot to Kubernetes

Use a dedicated Linux VM with a persistent disk, 2 CPU cores, and at least 4 GB of RAM for the single-node Kubernetes server and its workloads. Install [K3s](https://docs.k3s.io/quick-start), Docker, Helm and Python 3 on the VM. The default K3s local-path provisioner provides the Redis volume. Keep admin credentials on the server with owner-only file permissions.

## Build and deploy

Run these commands on the VM from the QueuePilot repository. The current user needs access to Docker and a private K3s kubeconfig. Check the current Kubernetes context before running the deployment.

```sh
kubectl config current-context
docker build -t queuepilot:demo .
docker save queuepilot:demo | sudo k3s ctr images import --digests -
./scripts/deploy-workload.sh <dedicated-cluster-context>
```

The deployment installs KEDA, loads QueuePilot’s Kubernetes manifests, rolls out the API and workers, and waits for the Redis scaler. The image must be present in K3s containerd before starting or updating the deployments. Build and import again when updating QueuePilot, then rerun the deployment script.

## Verify the deployed workload

Forward the API port on the server and run the synthetic checks from a second terminal on the same server. Run the recovery check during setup or a maintenance window because it restarts the Redis pod.

```sh
kubectl -n queuepilot port-forward svc/api 8764:8763
```

```sh
curl --fail http://127.0.0.1:8764/health
python3 scripts/k8s_demo.py --kubeconfig "$KUBECONFIG" --context <dedicated-cluster-context>
```

Check for multiple ready workers, 33 completed jobs, one dead-letter job after its third attempt, and an unchanged result after the Redis pod restarts. The Redis volume survives a pod replacement. Back up the volume separately for node or disk recovery.

## Public access

The API and Redis use internal cluster services. For public access, use an HTTPS ingress or reverse proxy with authentication, a request rate limit, and a job retention policy. Keep the Kubernetes control plane, Redis, and cluster credentials private. Limit SSH access to the operator. After setting up HTTPS, verify the public endpoint and test a synthetic job through it before publishing its URL.
