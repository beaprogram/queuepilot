#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
config="$PWD/build/kubeconfig"
if ! kind get clusters | grep -Fxq queuepilot; then
  kind create cluster --name queuepilot --image kindest/node@sha256:099e049362a1526b2db71494e1947aae99bd16290d7c895f2b7ea312e3cbfaed --kubeconfig "$config" --wait 100s
else
  kind export kubeconfig --name queuepilot --kubeconfig "$config"
fi
export KUBECONFIG="$config"
test "$(kubectl config current-context)" = kind-queuepilot
docker build -t queuepilot:demo .
kind load docker-image queuepilot:demo --name queuepilot
helm upgrade --install keda keda --repo https://kedacore.github.io/charts --version 2.21.0 \
  --namespace keda --create-namespace --wait --timeout 5m
kubectl apply -f k8s/base.yaml
kubectl rollout status statefulset/redis -n queuepilot --timeout=160s
kubectl rollout status deployment/api -n queuepilot --timeout=120s
kubectl rollout status deployment/worker -n queuepilot --timeout=120s
kubectl apply -f k8s/scaler.yaml
kubectl wait -n queuepilot --for=condition=Ready scaledobject/queuepilot-backlog --timeout=120s
printf 'To expose the API: KUBECONFIG=%s kubectl -n queuepilot port-forward svc/api 8764:8763\n' "$config"
