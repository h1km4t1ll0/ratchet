#!/bin/sh
# Called only by paired.sh via a disposable agent. A stopped proxy cannot
# forward repeat requests, even if an agent ignores its prior configuration.
set -eu
agent=$1
case "$PAIR_CASE" in booking|shares) ;; *) exit 2 ;; esac
ns=$2
case "$agent" in
  ratchet)
    echo "$ns" |grep -Eq '^test_[0-9a-f]{16}$'
    test "$3" = "$PWD/build/$ns"
    control=$3/control
    engine=$(docker inspect -f '{{.Id}}' "$ns")
    test "$RATCHET_WORK" = "$3/workspace" ;;
  reference) echo "$ns" |grep -Eq '^[0-9a-f]{64}$' ;;
  *) exit 2 ;;
esac
proxy=
stop_proxy() {
  if [ -n "$proxy" ]; then
    kill "$proxy" 2>/dev/null || true
    wait "$proxy" 2>/dev/null || true
    if test -f "$BENCH_SOCKET/llm.$proxy.ready"; then unlink "$BENCH_SOCKET/llm.$proxy.ready"; fi
    proxy=
  fi
  if [ -S "$BENCH_SOCKET/llm.sock" ]; then unlink "$BENCH_SOCKET/llm.sock"; fi
}
cleanup_pair() {
  stop_proxy
  if [ "$agent" = ratchet ] && [ -f "$control/session" ]; then unlink "$control/session"; fi
}
trap cleanup_pair EXIT
start_proxy() {
  test ! -e "$BENCH_SOCKET/llm.sock"
  node "tests/live/$1.mjs" &
  proxy=$!
  for n in 1 2 3 4 5; do
    kill -0 "$proxy"
    if test -f "$BENCH_SOCKET/llm.$proxy.ready" && test -S "$BENCH_SOCKET/llm.sock"; then return; fi
    sleep 1
  done
  exit 1
}
client() {
  docker run --rm --network "container:$engine" --read-only --pids-limit 32 --memory=128m \
    --cap-drop=ALL --security-opt=no-new-privileges --user "$RATCHET_UID:$RATCHET_GID" \
    -v "$RATCHET_WORK:/test" -v "$control:/control" -v "$PWD/tests/live:/suite:ro" \
    -e BENCH_PORT=7000 python:3.12-slim "$@"
}
turn() {
  phase=$1
  seconds=$2
  shift 2
  status=0
  if [ "$agent" = ratchet ]; then
    client timeout "$seconds" python -Bu /suite/pair_client.py "$phase" "$PAIR_CASE" || status=$?
  else
    docker exec -e "PAIRED_TURN=$phase" "$ns" timeout "$seconds" python -Bu /suite/reference_agent.py "$PAIR_CASE" "$@" || status=$?
  fi
  kill -0 "$proxy"
  stop_proxy
  case $status in
    0) ;;
    124)
      if [ "$agent" = reference ]; then
        docker exec "$ns" timeout 10 python -B /suite/after_timeout.py "$PAIR_CASE" "$@" || echo 'PARTIAL null'
      fi
      printf 'TIMEOUT {"limit_seconds":%s}\n' "$seconds"
      if [ "$phase" = first ]; then echo 'SKIP first_timeout'; fi
      exit 0 ;;
    *) exit "$status" ;;
  esac
}
if [ "$agent" = ratchet ]; then
  echo "PAIR ratchet $PAIR_CASE/2"
else
  echo "PAIR reference $PAIR_CASE"
fi
echo "PHASE first"
start_proxy model
turn first 1800
if [ "$agent" = ratchet ]; then
  before=$(docker inspect -f '{{.State.StartedAt}}' "$engine")
  docker stop "$engine" >/dev/null
  docker run --rm --network none --read-only --cap-drop=ALL --security-opt=no-new-privileges \
    --user "$RATCHET_UID:$RATCHET_GID" -v "$RATCHET_WORK:/test" -v "$PWD/tests/live:/suite:ro" \
    python:3.12-slim python -B /suite/pair_update.py ratchet "$PAIR_CASE" || { echo 'SKIP fixture_update'; exit 0; }
else
  docker exec "$ns" python -B /suite/pair_update.py reference "$PAIR_CASE" || { echo 'SKIP fixture_update'; exit 0; }
fi
echo 'RESTART offline'
echo 'PHASE offline'
start_proxy pair_reject
if [ "$agent" = ratchet ]; then
  docker start "$engine" >/dev/null
  test "$before" != "$(docker inspect -f '{{.State.StartedAt}}' "$engine")"
  sleep 1
fi
turn offline 180 --changed
