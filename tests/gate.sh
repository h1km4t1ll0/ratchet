#!/bin/sh
# Each mutation must fail its own proof obligation, not just parsing or typing.
set -eu
cd "$(dirname "$0")/.."
scripts/prove
tmp=$(mktemp -d build/broken-gate.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
cp -R gate/src gate/proofs "$tmp/"
expect_rejection() {
    rule=$1
    change=$2
    description=$3
    sed "$change" gate/src/lib.rt > "$tmp/src/lib.rt"
    if scripts/prove "$tmp" >"$tmp/log" 2>&1; then
        echo "Expected Rattle to reject $description." >&2
        exit 1
    fi
    grep -Fq "error: \`$rule\` has goals" "$tmp/log" || { cat "$tmp/log" >&2; exit 1; }
    echo "PASS  Rattle rejected $description"
}
expect_rejection permit 's/ \&\& confirmed$//' 'the missing consent check'
expect_rejection hex_call 's/(custom \&\& (input || post))/(custom || (input || post))/' 'an unrestricted custom tool'
expect_rejection hex_read 's/enabled \&\& reads < 8/reads < 8/' 'a read with a disabled tool'
expect_rejection hex_read 's/reads < 8/reads < 9/' 'a ninth data request'
