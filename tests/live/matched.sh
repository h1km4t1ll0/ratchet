#!/bin/sh
# One wall clock for both isolated drivers, including setup and final reads.
# Buffer the driver's stdout so a score followed by a hang cannot be graded.
set -eu
agent=$1
shift
case "$agent" in
  ratchet)   driver=/suite/ratchet.py ;;
  reference) driver=/suite/reference_agent.py ;;
  *) exit 2 ;;
esac
test "$#" = 2 || exit 2
case "$1" in ''|*[!a-z]*) exit 2 ;; esac
case "$2" in
  '') changed=false ;;
  --changed) changed=true ;;
  *) exit 2 ;;
esac
status=0
result=$(timeout -k 5 600 python -Bu "$driver" "$@") || status=$?
case "$status" in
  0) printf '%s\n' "$result" ;;
  124)
    if test "$agent" = reference; then
      diagnostic=$(timeout -k 2 10 python -B /suite/after_timeout.py "$@") || diagnostic='PARTIAL null'
      printf '%s\n' "$diagnostic"
    fi
    printf 'TIMEOUT {"case":"%s","changed":%s,"limit_seconds":600}\n' "$1" "$changed" ;;
  *) exit "$status" ;;
esac
