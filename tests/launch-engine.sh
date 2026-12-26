#!/bin/sh
# Stay in the caller's Compose project. An explicit empty setting takes
# precedence over both the parent environment and the project's .env.
set -eu
ns=${1:?test namespace required}
shift
export RATCHET_MCP_SERVERS='[]' RATCHET_PLUGIN_URL='' RATCHET_PLUGIN_DESCRIPTION=''
exec docker compose run --name "$ns" -d --no-deps \
    -e RATCHET_RUNNER="$ns-runner:7881" -e RATCHET_NAMESPACE="$ns" "$@" engine serve
