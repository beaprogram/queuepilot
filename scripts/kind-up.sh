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
./scripts/deploy-workload.sh kind-queuepilot
printf 'To expose the API: KUBECONFIG=%s kubectl -n queuepilot port-forward svc/api 8764:8763\n' "$config"
