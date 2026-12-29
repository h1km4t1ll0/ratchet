#!/bin/sh
# Use a unique database namespace and workspace per task, as in scripts/test.
set -eu
cd "$(dirname "$0")/../.."
ns="test_$(openssl rand -hex 8)"
dir="$PWD/build/$ns"
mkdir -p "$dir/workspace" "$dir/tenants"
export RATCHET_WORK="$dir/workspace" RATCHET_TENANTS="$dir/tenants"
export RATCHET_UID=$(id -u) RATCHET_GID=$(id -g)
docker network create --internal "$ns" >/dev/null
cleanup() {
  docker container rm -f "$ns" "$ns-proxy" "$ns-runner" >/dev/null 2>&1 || true
  docker network rm "$ns" >/dev/null
  docker compose exec -T db psql -q -U postgres ratchet <<SQL
DELETE FROM ratchet_private.events WHERE space='$ns';
DELETE FROM ratchet_private.objects WHERE space='$ns';
DELETE FROM ratchet_private.accounts WHERE installation='$ns';
DELETE FROM ratchet_private.audit WHERE installation='$ns';
SQL
}
trap cleanup EXIT
docker run --name "$ns-proxy" --rm -d --network "$ns" --read-only --cap-drop=ALL \
  --user "$RATCHET_UID:$RATCHET_GID" -v "${BENCH_SOCKET:?}:/relay:ro" \
  -v "$PWD/tests/live/bridge.py:/bridge.py:ro" python:3.12-slim python -B /bridge.py >/dev/null
cat > "$dir/net.yaml" <<YAML
services:
  runner:
    networks: !override [bench]
  engine:
    networks: !override [storage, bench]
networks:
  bench:
    external: true
    name: $ns
YAML
export COMPOSE_FILE="$PWD/compose.yaml:$dir/net.yaml"
if test "$1" = shares || test "$1" = booking || test "$1" = parcel || test "$1" = caption || test "$1" = packing; then
  docker compose run --name "$ns-runner" -d --no-deps runner >/dev/null
fi
sh tests/launch-engine.sh "$ns" -e "RATCHET_URL=http://$ns-proxy:19874/v1/chat/completions" >/dev/null
sleep 1
if [ "${2:-}" = --paired ]; then
  case "$1" in booking|shares) test "$PAIR_CASE" = "$1" ;; *) exit 2 ;; esac
  mkdir -m 700 "$dir/control"
  sh tests/live/pair-run.sh ratchet "$ns" "$dir"
  exit 0
fi
if test "${BENCH_MATCHED:-}" = 1; then
  set -- sh /suite/matched.sh ratchet "$@"
else
  set -- python -B /suite/ratchet.py "$@"
fi
docker run --rm --network "container:$ns" --read-only --cap-drop=ALL \
  --user "$RATCHET_UID:$RATCHET_GID" -v "$RATCHET_WORK:/test" \
  -v "$PWD/tests/live:/suite:ro" -e RATCHET_WORK=/test -e BENCH_PORT=7000 \
  python:3.12-slim "$@"
