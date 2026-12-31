#!/bin/sh
# Restart tests against an isolated, memory-only database.
set -eu
usage() {
    echo "Usage: sh tests/mission-soak.sh PHASES (3-12) GAP_MINUTES (1-1440)" >&2
    echo "       sh tests/mission-soak.sh --outage | --pair | --single | --personal" >&2
    echo "       sh tests/mission-soak.sh --radar | --agenda | --interests | --alerts | --recommend | --initiative" >&2
    exit 2
}
if [ "$#" -eq 1 ] && [ "$1" = --personal ]; then
    # Give every journey its own installation. Reusing the previous process
    # could hide a leaked preference, a stale identity or a missing grant.
    for journey in interests recommend initiative alerts agenda radar; do
        printf 'Testing personal journey: %s\n' "$journey"
        sh "$0" "--$journey"
    done
    exit 0
elif [ "$#" -eq 1 ] && [ "$1" = --outage ]; then
    set -- mission_outage.py 3 1
elif [ "$#" -eq 1 ] && [ "$1" = --pair ]; then
    set -- mission_pair.py 4 1
elif [ "$#" -eq 1 ] && [ "$1" = --radar ]; then
    set -- mission_radar.py 3 1
elif [ "$#" -eq 1 ] && [ "$1" = --agenda ]; then
    set -- mission_agenda.py 3 1
elif [ "$#" -eq 1 ] && [ "$1" = --interests ]; then
    set -- mission_interests.py 3 1
elif [ "$#" -eq 1 ] && [ "$1" = --alerts ]; then
    set -- mission_alerts.py 3 1
elif [ "$#" -eq 1 ] && [ "$1" = --recommend ]; then
    set -- mission_recommend.py 3 1
elif [ "$#" -eq 1 ] && [ "$1" = --initiative ]; then
    set -- mission_initiative.py 3 1
elif [ "$#" -eq 1 ] && [ "$1" = --single ]; then
    set -- mission_single.py 3 1
else
    [ "$#" -eq 2 ] || usage
    case "$1" in [3-9]|1[0-2]) ;; *) usage ;; esac
    case "$2" in ''|0*|*[!0-9]*|?????*) usage ;; esac
    [ "$2" -le 1440 ] || usage
    set -- mission_soak.py "$@"
fi

cd "$(dirname "$0")/.."
engine=build/runtime/ratchet
[ -f "$engine" ] && [ -x "$engine" ] && [ ! -L "$engine" ] || {
    echo "Run scripts/compile first." >&2
    exit 1
}
for file in tests/mission_soak.py tests/mission_outage.py tests/mission_pair.py tests/mission_single.py \
    tests/mission_radar.py tests/mission_agenda.py tests/mission_interests.py tests/mission_alerts.py \
    tests/mission_recommend.py tests/mission_initiative.py; do
    [ -f "$file" ] && [ ! -L "$file" ] || { echo "Expected the local mission drivers." >&2; exit 1; }
done

# Give Docker an empty stdin. Older macOS shells can reread script fragments
# after wait when the shell and its children share a here-document on stdin.
script=$(cat <<'SOAK'
umask 077
repo=$(pwd -P)
project="soak_$(openssl rand -hex 12)"
HEX_PG=$(openssl rand -hex 32)
HEX_GATEWAY=$(openssl rand -hex 32)
HEX_KEY=$(openssl rand -hex 32)
HEX_UID=$(id -u)
HEX_GID=$(id -g)
export HEX_PG HEX_GATEWAY HEX_KEY HEX_UID HEX_GID
export COMPOSE_PROJECT_NAME="$project" COMPOSE_DISABLE_ENV_FILE=1
export COMPOSE_FILE="$repo/runtime/develop/compose.yaml"

compose() {
    docker compose --project-name "$project" --file "$COMPOSE_FILE" --env-file "$COMPOSE_ENV_FILES" "$@"
}

started=false
cleanup() {
    status=$?
    trap - EXIT
    trap '' HUP INT TERM
    if [ -s "$work/runner.cid" ]; then
        docker container rm -f "$(cat "$work/runner.cid")" >/dev/null 2>&1 || true
    fi
    if [ "$started" = true ]; then
        compose down --volumes --timeout 2 </dev/null || status=1
    fi
    cd "$repo"
    rm -f "$work/runner.cid" "$work/empty.env"
    rmdir "$work"
    exit "$status"
}
work=$(mktemp -d "$repo/build/mission-soak.XXXXXXXX")
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
cd "$work"
export COMPOSE_ENV_FILES="$work/empty.env" HEX_WORKSPACE="$work"
: > "$COMPOSE_ENV_FILES"

occupied=$(compose ps --all --quiet </dev/null)
network="${project}_default"
existing=$(docker network ls --quiet --filter "name=^$network$")
[ -z "$occupied$existing" ] || { echo "Disposable project already exists." >&2; exit 1; }
started=true
compose up -d --wait --wait-timeout 45 --pull never db </dev/null
db=$(compose ps --quiet db </dev/null)
storage=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}{{end}}{{end}}' "$db")
[ "$storage" = tmpfs ] || { echo "Expected a memory-only database." >&2; exit 1; }
owner=$(docker network inspect -f '{{.Internal}} {{index .Labels "com.docker.compose.project"}} {{index .Labels "com.docker.compose.network"}}' "$network")
[ "$owner" = "true $project default" ] || { echo "Expected the private project network." >&2; exit 1; }

compose exec -T db psql -X -q -v ON_ERROR_STOP=1 -U postgres ratchet <<SQL
CREATE ROLE ratchet_gateway NOINHERIT LOGIN PASSWORD '$HEX_GATEWAY';
GRANT ratchet_api TO ratchet_gateway;
SQL
compose up -d --wait --wait-timeout 45 --pull never dbapi </dev/null

# Record the container before starting the long wait so TERM always has an ID to clean up.
export RATCHET_KEY="$HEX_KEY" RATCHET_NAMESPACE="$project" RATCHET_DB_URL=http://dbapi:3000/rpc/ratchet
docker create --init --pull never --platform linux/amd64 --network "$network" \
    --cidfile "$work/runner.cid" --read-only --pids-limit 96 --memory=512m --cpus=1 \
    --cap-drop=ALL --security-opt=no-new-privileges --user "$HEX_UID:$HEX_GID" \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 -w /tmp \
    -v "$repo/build/runtime/ratchet:/engine:ro" -v "$repo/tests/mission_soak.py:/suite/mission_soak.py:ro" \
    -v "$repo/tests/mission_outage.py:/suite/mission_outage.py:ro" \
    -v "$repo/tests/mission_pair.py:/suite/mission_pair.py:ro" \
    -v "$repo/tests/mission_single.py:/suite/mission_single.py:ro" \
    -v "$repo/tests/mission_radar.py:/suite/mission_radar.py:ro" \
    -v "$repo/tests/mission_agenda.py:/suite/mission_agenda.py:ro" \
    -v "$repo/tests/mission_interests.py:/suite/mission_interests.py:ro" \
    -v "$repo/tests/mission_alerts.py:/suite/mission_alerts.py:ro" \
    -v "$repo/tests/mission_recommend.py:/suite/mission_recommend.py:ro" \
    -v "$repo/tests/mission_initiative.py:/suite/mission_initiative.py:ro" \
    -e RATCHET_KEY -e RATCHET_DB_URL -e RATCHET_NAMESPACE \
    python:3.12-slim python -B -u "/suite/$1" "$2" "$3" </dev/null >/dev/null
runner=$(cat "$work/runner.cid")
docker start --attach "$runner" </dev/null &
wait "$!"
[ "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$runner")" = "exited 0" ]
SOAK
)
# Generate credentials inside a clean shell, never in the arguments to env.
exec env -i PATH="$PATH" HOME="$HOME" /bin/sh -eu -c "$script" mission-soak "$@" </dev/null
