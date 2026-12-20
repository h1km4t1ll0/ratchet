#!/bin/sh
# Inside the isolated container. A timeout is always ungraded. Once the
# agent is stopped, capture diagnostics before its temporary drive vanishes.
set -eu
status=0
timeout 1800 python -Bu /suite/reference_agent.py "$@" || status=$?
if test "$status" = 124; then
  timeout 10 python -B /suite/after_timeout.py "$@" || echo 'PARTIAL null'
fi
exit "$status"
