#!/bin/sh
# Exercise the verdict-produced engine with disposable peers and no external network.
set -eu
cd "$(dirname "$0")/.."
test -x build/runtime/ratchet || { echo "Run scripts/compile first." >&2; exit 1; }
for suite in runner_frames.py output_limits.py saved_programs.py background_tasks.py stream_stop.py mcp_client.py mcp_native.py; do
    echo "Testing $suite"
    docker run --rm --platform linux/amd64 --network none --read-only --pids-limit 64 --memory=256m \
        --cap-drop=ALL --security-opt=no-new-privileges --user "$(id -u):$(id -g)" \
        --tmpfs /tmp:rw,size=8m -w /tmp -v "$PWD/build/runtime/ratchet:/engine:ro" \
        -v "$PWD/tests/runner_frames.py:/suite/runner_frames.py:ro" \
        -v "$PWD/tests/output_limits.py:/suite/output_limits.py:ro" \
        -v "$PWD/tests/saved_programs.py:/suite/saved_programs.py:ro" \
        -v "$PWD/tests/background_tasks.py:/suite/background_tasks.py:ro" \
        -v "$PWD/tests/stream_stop.py:/suite/stream_stop.py:ro" \
        -v "$PWD/tests/mcp_client.py:/suite/mcp_client.py:ro" \
        -v "$PWD/tests/mcp_native.py:/suite/mcp_native.py:ro" \
        -v "$PWD/tests/receipts:/suite/receipts:ro" \
        python:3.12-slim python -B "/suite/$suite"
done
