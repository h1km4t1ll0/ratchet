#!/bin/sh
# Exercise the verdict-produced engine with disposable peers and no external network.
set -eu
cd "$(dirname "$0")/.."
engine=$PWD/build/runtime/ratchet
if [ "$#" -ne 0 ]; then
    [ "$#" -eq 2 ] && [ "$1" = --engine ] && [ "${2#/}" != "$2" ] || exit 2
    engine=$2
fi
test -x "$engine" || { echo "Run scripts/compile first." >&2; exit 1; }
arch=$(docker version --format '{{.Server.Arch}}')
run_group() {
    # These suites start a second engine for a CLI check or an approval.
    # On ARM Macs both x86-64 processes need room for translation.
    memory=256m
    case "$arch:$suite" in
        arm64:develop_bridge.py) memory=768m ;;
        arm64:background_tasks.py|arm64:task_checkpoint.py|arm64:task_dependencies.py|arm64:task_parallel.py|arm64:task_review.py|arm64:task_inspection.py|arm64:task_restart.py|arm64:task_boot.py|arm64:task_pacing.py|arm64:task_retry.py|arm64:codex_bridge.py|arm64:develop_mission.py|arm64:mcp_client.py) memory=512m ;;
        arm64:task_boot_overlap.py|arm64:task_discovery.py|arm64:task_idle.py|arm64:task_pair_recovery.py|arm64:task_single_recovery.py|arm64:task_usage.py) memory=512m ;;
    esac
    docker run --rm --init --platform linux/amd64 --network none --read-only --pids-limit 64 --memory="$memory" \
        --cap-drop=ALL --security-opt=no-new-privileges --user "$(id -u):$(id -g)" "$@" \
        --tmpfs /tmp:rw,size=8m -w /tmp -v "$engine:/engine:ro" \
        -v "$PWD/tests/runner_frames.py:/suite/runner_frames.py:ro" \
        -v "$PWD/tests/output_limits.py:/suite/output_limits.py:ro" \
        -v "$PWD/tests/saved_programs.py:/suite/saved_programs.py:ro" \
        -v "$PWD/tests/background_tasks.py:/suite/background_tasks.py:ro" \
        -v "$PWD/tests/task_peer.py:/suite/task_peer.py:ro" \
        -v "$PWD/tests/read_pages.py:/suite/read_pages.py:ro" \
        -v "$PWD/tests/task_checkpoint.py:/suite/task_checkpoint.py:ro" \
        -v "$PWD/tests/task_dependencies.py:/suite/task_dependencies.py:ro" \
        -v "$PWD/tests/task_parallel.py:/suite/task_parallel.py:ro" \
        -v "$PWD/tests/task_pair_recovery.py:/suite/task_pair_recovery.py:ro" \
        -v "$PWD/tests/task_single_recovery.py:/suite/task_single_recovery.py:ro" \
        -v "$PWD/tests/task_review.py:/suite/task_review.py:ro" \
        -v "$PWD/tests/task_inspection.py:/suite/task_inspection.py:ro" \
        -v "$PWD/tests/task_restart.py:/suite/task_restart.py:ro" \
        -v "$PWD/tests/task_retry.py:/suite/task_retry.py:ro" \
        -v "$PWD/tests/task_pacing.py:/suite/task_pacing.py:ro" \
        -v "$PWD/tests/task_boot.py:/suite/task_boot.py:ro" \
        -v "$PWD/tests/task_boot_overlap.py:/suite/task_boot_overlap.py:ro" \
        -v "$PWD/tests/task_discovery.py:/suite/task_discovery.py:ro" \
        -v "$PWD/tests/task_idle.py:/suite/task_idle.py:ro" \
        -v "$PWD/tests/task_usage.py:/suite/task_usage.py:ro" \
        -v "$PWD/tests/task_budget.py:/suite/task_budget.py:ro" \
        -v "$PWD/tests/codex_bridge.py:/suite/codex_bridge.py:ro" \
        -v "$PWD/tests/develop_bridge.py:/suite/develop_bridge.py:ro" \
        -v "$PWD/tests/develop_mission.py:/suite/develop_mission.py:ro" \
        -v "$PWD/tests/mission_workers.py:/suite/mission_workers.py:ro" \
        -v "$PWD/tests/mission_focused.py:/suite/mission_focused.py:ro" \
        -v "$PWD/runtime/develop/mission_receipts.py:/suite/develop_host/mission_receipts.py:ro" \
        -v "$PWD/runtime/develop/artifacts.py:/suite/develop_host/artifacts.py:ro" \
        -v "$PWD/runtime/develop/failures.py:/suite/develop_host/failures.py:ro" \
        -v "$PWD/runtime/develop/session.py:/suite/develop_host/session.py:ro" \
        -v "$PWD/tests/stream_stop.py:/suite/stream_stop.py:ro" \
        -v "$PWD/tests/mcp_client.py:/suite/mcp_client.py:ro" \
        -v "$PWD/tests/mcp_native.py:/suite/mcp_native.py:ro" \
        -v "$PWD/tests/receipts:/suite/receipts:ro" \
        python:3.12-slim python -B "/suite/$suite"
}
for suite in runner_frames.py output_limits.py saved_programs.py background_tasks.py read_pages.py task_checkpoint.py task_dependencies.py task_parallel.py task_review.py task_inspection.py task_restart.py task_pair_recovery.py task_single_recovery.py task_boot.py task_boot_overlap.py task_discovery.py task_idle.py task_pacing.py task_retry.py task_budget.py task_usage.py codex_bridge.py develop_bridge.py develop_mission.py stream_stop.py mcp_client.py mcp_native.py; do
    echo "Testing $suite"
    if [ "$suite" = task_parallel.py ]; then
        sample=$(run_group -e RATCHET_TEST_CAPTURE=1)
        test -n "$sample"
    elif [ "$suite" = task_review.py ]; then
        final=$(run_group -e RATCHET_TEST_CAPTURE=1)
        test -n "$final"
    else
        run_group
    fi
done

# Test the real transaction as well as the engine's behavior on a lost
# acknowledgement. Only the throwaway cluster sees the rollback trigger.
printf '%s\n' "$sample" "$final" | docker run --rm --init -i --network none --read-only --memory=384m --pids-limit 64 \
    --cap-drop=ALL --security-opt=no-new-privileges --user postgres \
    --tmpfs /tmp:rw,size=192m,mode=1777 -e PGDATA=/tmp/cluster -e PGHOST=/tmp \
    -v "$PWD/deploy/postgres:/schema:ro" -v "$PWD/tests/receipts:/suite:ro" \
    postgres:16-alpine sh -eu -c '
        initdb -A trust --locale=C -E UTF8 >/dev/null
        pg_ctl -l /tmp/pg.log -o "-k /tmp -c listen_addresses= -c shared_buffers=16MB" -w start ||
            { cat /tmp/pg.log; exit 1; }
        psql -X -q -v ON_ERROR_STOP=1 -d postgres -f /schema/init.sql -f /suite/task-revisions.sql -f /suite/task-finish.sql -f /suite/task-packet.sql
        pg_ctl -m fast -w stop
    '
echo "PASS  PostgreSQL committed the exact Rattle phase and final review batches once and rejected each replay"
