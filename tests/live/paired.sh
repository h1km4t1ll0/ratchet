#!/bin/sh
# One fresh two-turn installation. No interactive model or network credentials.
set -eu
cd "$(dirname "$0")/../.."
umask 077
agent=${1:?expected ratchet or reference}
test "$#" = 1 || test "$#" = 2
export PAIR_CASE=${2-booking}
case "$PAIR_CASE" in booking|shares) ;; *) exit 2 ;; esac
export BENCH_MODEL_PORT=${BENCH_MODEL_PORT:-19875}
curl -fsS --noproxy '*' "http://127.0.0.1:$BENCH_MODEL_PORT/health" >/dev/null
mkdir -p build
work=$(mktemp -d "$PWD/build/paired.XXXXXXXX")
export BENCH_SOCKET="$work"
container=
cleanup() {
  if test -n "$container"; then docker container rm -f "$container" >/dev/null 2>&1 || true; fi
  if test -S "$work/llm.sock"; then unlink "$work/llm.sock"; fi
  rmdir "$work"
}
trap cleanup EXIT
case "$agent" in
  ratchet)
    test -x build/runtime/ratchet
    sh tests/live/ratchet.sh "$PAIR_CASE" --paired ;;
  reference)
    python3 -I tests/live/checkout.py "${REFERENCE_REPO:?}"
    test -d "${REFERENCE_SITE:?}/openai"
    # The networkless bridge and private drive survive both agent processes.
    container=$(docker run --rm -d --init --network none --read-only --pids-limit 150 --memory=2g \
      --cap-drop=ALL --security-opt=no-new-privileges --user "$(id -u):$(id -g)" \
      --tmpfs /tmp:rw,size=256m -v "$REFERENCE_REPO:/repo:ro" -v "$REFERENCE_SITE:/modules:ro" \
      -v "$PWD/tests/live:/suite:ro" -v "$work:/relay:ro" -e HOME=/tmp/user \
      -e PYTHONPATH=/repo:/modules -e OUROBOROS_REPO_DIR=/repo -w /repo \
      python:3.12-slim python -B /suite/bridge.py)
    sh tests/live/pair-run.sh reference "$container" ;;
  *) exit 2 ;;
esac
