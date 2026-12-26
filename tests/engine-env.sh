#!/bin/sh
# No Docker daemon or installation secrets are needed for this regression.
set -eu
cd "$(dirname "$0")/.."
dir=$(mktemp -d)
trap 'rm -f "$dir/docker"; rmdir "$dir"' EXIT
cat > "$dir/docker" <<'STUB'
#!/bin/sh
set -eu
test "$RATCHET_MCP_SERVERS" = '[]'
test "$RATCHET_PLUGIN_URL" = ''
test "$RATCHET_PLUGIN_DESCRIPTION" = ''
test "$RATCHET_URL" = http://fixture:8111/v1/chat/completions
printf '%s\n' "$@"
STUB
chmod 700 "$dir/docker"
export PATH="$dir:$PATH" RATCHET_MCP_SERVERS='[{"tenant":"default","name":"wrong-bridge"}]'
export RATCHET_PLUGIN_URL=http://fixture:9 RATCHET_PLUGIN_DESCRIPTION=private
export RATCHET_URL=http://fixture:8111/v1/chat/completions
actual=$(sh tests/launch-engine.sh test_123 -p 127.0.0.1::7000 -e 'EXAMPLE=one argument')
expected=$(printf '%s\n' compose run --name test_123 -d --no-deps \
    -e RATCHET_RUNNER=test_123-runner:7881 -e RATCHET_NAMESPACE=test_123 \
    -p 127.0.0.1::7000 -e 'EXAMPLE=one argument' engine serve)
test "$actual" = "$expected"
test "$RATCHET_PLUGIN_DESCRIPTION" = private
echo 'PASS  disposable test engines drop deployment bridges and keep their own model and runner'
