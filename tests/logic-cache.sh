#!/bin/sh
# Reproduce a development checkout restored without the generated call table.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d "${TMPDIR:-/tmp}/ratchet-logic.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/scripts" "$tmp/.toolchain/library/core" "$tmp/build"
cp scripts/logic scripts/hashes "$tmp/scripts/"
cd "$tmp"
export PATH="$PWD:$PATH"
touch .toolchain/library/core/core.contracts
echo mapping > build/roots
echo cached > build/logic.hashes
cat >docker <<'EOF'
#!/bin/sh
set -eu
echo rebuild >> calls
mkdir -p build/call-table/src
echo table > build/call-table/src/Lib.antt
echo regenerated
exit "${HASH_EXIT:-0}"
EOF
chmod +x docker
scripts/logic
test -s build/call-table/src/Lib.antt
test "$(cat build/logic.hashes)" = regenerated
scripts/logic
test "$(cat calls)" = rebuild

# A failed container can leave both the table and partial hash output.
: > build/call-table/src/Lib.antt
if HASH_EXIT=1 scripts/logic; then exit 1; fi
scripts/logic
test "$(wc -l < calls)" -eq 3
echo "PASS  logic cache rebuilds missing Rattle inputs and retries interrupted generation"
