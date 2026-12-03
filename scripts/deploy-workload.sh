#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ $# -ne 1 || -z "$1" ]]; then
  printf 'Usage: %s <dedicated-cluster-context>\n' "$0" >&2
  exit 2
fi

context="$1"
if [[ "$(kubectl config current-context)" != "$context" ]]; then
  printf 'The kubeconfig must select the requested context: %s\n' "$context" >&2
  exit 2
fi

helm upgrade --install keda keda --repo https://kedacore.github.io/charts --version 2.21.0 \
  --kube-context "$context" --namespace keda --create-namespace --wait --timeout 5m
kubectl --context "$context" apply -f k8s/base.yaml
kubectl --context "$context" -n queuepilot rollout restart deployment/api deployment/worker
kubectl --context "$context" -n queuepilot rollout status statefulset/redis --timeout=160s
kubectl --context "$context" -n queuepilot rollout status deployment/api --timeout=120s
kubectl --context "$context" -n queuepilot rollout status deployment/worker --timeout=120s
kubectl --context "$context" apply -f k8s/scaler.yaml
kubectl --context "$context" -n queuepilot wait --for=condition=Ready scaledobject/queuepilot-backlog --timeout=120s
