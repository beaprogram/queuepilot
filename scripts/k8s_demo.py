"""Run a synthetic backlog and observe both actual HPA scale-out and job outcomes."""
from concurrent.futures import ThreadPoolExecutor
import argparse
import json
import subprocess
import time
from urllib.request import Request, urlopen
from uuid import uuid4


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8764")
    parser.add_argument("--kubeconfig", default="build/kubeconfig")
    parser.add_argument("--context", default="kind-queuepilot")
    args = parser.parse_args()
    command = ["kubectl", "--kubeconfig", args.kubeconfig, "--context", args.context, "-n", "queuepilot"]

    def request(path, data=None):
        req = Request(args.url+path, data=json.dumps(data).encode() if data is not None else None,
                      headers={"Content-Type":"application/json","Idempotency-Key":str(uuid4())})
        with urlopen(req, timeout=8) as response:
            return json.load(response)

    def replicas():
        data = subprocess.check_output(command+["get","deployment","worker","-o","json"])
        return json.loads(data)["status"].get("readyReplicas", 0)

    def submit(mode):
        return request("/jobs", {"text":"review\nindex\ncheck", "mode":mode,"workMs":2400})["id"]

    start = time.monotonic()
    before = replicas()
    if before != 1:
        raise RuntimeError(f"Start with one ready worker, found {before}")
    with ThreadPoolExecutor(max_workers=8) as pool:
        ids = list(pool.map(submit, ["normal"]*32 + ["failOnce","alwaysFail"]))
    peak = before
    samples = []
    while time.monotonic()-start < 110:
        ready = replicas()
        peak = max(peak, ready)
        observations = [request("/jobs/"+id) for id in ids]
        finished = sum(job["state"] in {"completed","dead"} for job in observations)
        samples.append({"seconds":round(time.monotonic()-start,2),"ready_workers":ready,"terminal_jobs":finished})
        if finished == len(ids):
            break
        time.sleep(3)
    assert peak >= 2, "Backlog did not trigger a second ready worker."
    assert sum(row["state"] == "completed" for row in observations) == 33
    assert observations[-2]["attempts"] == 2
    assert observations[-1]["state"] == "dead" and observations[-1]["attempts"] == 3

    recovery_started = time.monotonic()
    original = request("/jobs/"+ids[0])
    subprocess.run(command+["delete","pod","redis-0","--wait=true","--timeout=90s"],check=True,capture_output=True)
    subprocess.run(command+["rollout","status","statefulset/redis","--timeout=120s"],check=True,capture_output=True)
    for _ in range(15):
        try:
            recovered = request("/jobs/"+ids[0])
            break
        except OSError:
            time.sleep(1)
    else:
        raise AssertionError("The API did not reconnect after Redis restarted")
    assert recovered == original
    print(json.dumps({"jobs":len(ids), "completed":33, "dead":1, "peak_ready_replicas":peak,
                      "history":samples, "redis_pod_restart_result_preserved":True,
                      "redis_recovery_seconds":round(time.monotonic()-recovery_started,2)},indent=2))


if __name__ == "__main__":
    main()
