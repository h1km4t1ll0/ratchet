#!/bin/sh
# Share a private loopback with the real runner. No model or database required.
set -eu
cd "$(dirname "$0")/.."
runner=${1:-}
if [ -z "$runner" ]; then
    runner=$(docker run -d --network none --read-only --pids-limit 64 --memory=6g \
        --cap-drop=ALL --cap-add=SYS_CHROOT --security-opt=no-new-privileges \
        --tmpfs /jail/work:exec,nosuid,nodev,size=256m,mode=0700 \
        --mount "type=bind,src=$PWD/build/proofkit,dst=/jail/proof,readonly" \
        ratchet-runner:local)
    trap 'docker container rm -f "$runner" >/dev/null' EXIT
fi
docker run --rm -i --network "container:$runner" --read-only --pids-limit 32 --memory=128m \
    --cap-drop=ALL --security-opt=no-new-privileges --user "$(id -u):$(id -g)" \
    python:3.12-slim python -B - < tests/runner_review.py
