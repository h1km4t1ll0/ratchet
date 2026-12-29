#!/bin/sh
# From the repository root, with the local llama-server in docs/AGENT_TASKS.md.
set -eu
cd "$(dirname "$0")/../.."
umask 077
agent=${1:?expected ratchet or reference}
shift
unset BENCH_MATCHED
if test "${1:-}" = --matched; then
  export BENCH_MATCHED=1 BENCH_USAGE=1
  shift
fi
case "$agent" in
  ratchet|reference) ;;
  ouroboros) agent=reference ;;
  *) exit 2 ;;
esac
variant=
if test "${1:-}" = --changed; then
  variant=--changed
  shift
fi
if test "${BENCH_MATCHED:-}" = 1; then
  test "$#" = 1 || exit 2
  python3 -B tests/live/comparison.py "$agent" "$1" "$variant"
else
  test "$#" -gt 0 || set -- invoice incident handoff returns
fi
if test "$agent" = ratchet; then
  test -x build/runtime/ratchet
else
  REFERENCE_REPO=${REFERENCE_REPO:-${OURO_REPO:-}}
  REFERENCE_SITE=${REFERENCE_SITE:-${OURO_SITE:-}}
  python3 -I tests/live/checkout.py "${REFERENCE_REPO:?}"
  test -d "${REFERENCE_SITE:?}/openai"
fi
mkdir -p build
export BENCH_MODEL_PORT=${BENCH_MODEL_PORT:-19875}
curl -fsS "http://127.0.0.1:$BENCH_MODEL_PORT/health" >/dev/null
work=$(mktemp -d "$PWD/build/live.XXXXXXXX")
export BENCH_SOCKET="$work"
node tests/live/model.mjs &
proxy=$!
cleanup() {
  kill "$proxy" 2>/dev/null || true
  wait "$proxy" 2>/dev/null || true
  if test -f "$work/llm.$proxy.ready"; then unlink "$work/llm.$proxy.ready"; fi
  if test -S "$work/llm.sock"; then unlink "$work/llm.sock"; fi
  rmdir "$work"
}
trap cleanup EXIT
for n in 1 2 3 4 5; do
  kill -0 "$proxy"
  if test -f "$work/llm.$proxy.ready"; then break; fi
  sleep 1
done
test -f "$work/llm.$proxy.ready"
test -S "$work/llm.sock"
kill -0 "$proxy"
for task in "$@"; do
  case "$task" in parcel|packing|caption|bulletin|roster|vacancies|kiln|inspection|pickup|sorting|restock|dispatch|release|maintenance|invoice|incident|handoff|returns) ;; *) exit 2 ;; esac
  echo "BEGIN $agent $task $variant"
  if test "$agent" = ratchet; then
    sh tests/live/ratchet.sh "$task" "$variant"
  else
    status=0
    if test "${BENCH_MATCHED:-}" = 1; then
      set -- sh /suite/matched.sh reference "$task" "$variant"
    else
      set -- sh /suite/turn.sh "$task" "$variant"
    fi
    docker run --rm --init --network none --read-only --pids-limit 150 --memory=2g \
      --cap-drop=ALL --security-opt=no-new-privileges --user "$(id -u):$(id -g)" \
      --tmpfs /tmp:rw,size=256m -v "$REFERENCE_REPO:/repo:ro" -v "$REFERENCE_SITE:/modules:ro" \
      -v "$PWD/tests/live:/suite:ro" -v "$work:/relay:ro" -e HOME=/tmp/user \
      -e PYTHONPATH=/repo:/modules -e OUROBOROS_REPO_DIR=/repo -w /repo \
      python:3.12-slim "$@" || status=$?
    case "$status" in
      0) ;;
      124) test "${BENCH_MATCHED:-}" != 1 || exit 124
           printf 'TIMEOUT {"case":"%s","limit_seconds":1800}\n' "$task" ;;
      *) exit "$status" ;;
    esac
  fi
done
