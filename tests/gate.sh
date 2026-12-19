#!/bin/sh
# A broken consent rule must fail for a proof obligation, not a syntax error.
set -eu
cd "$(dirname "$0")/.."
scripts/prove
tmp=$(mktemp -d build/broken-gate.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
cp -R gate/src gate/proofs "$tmp/"
sed 's/ \&\& confirmed$//' gate/src/lib.rt > "$tmp/src/lib.rt"
if scripts/prove "$tmp" >"$tmp/log" 2>&1; then
    echo "Expected Rattle to reject the missing consent check." >&2
    exit 1
fi
grep -Fq 'error: `permit` has goals' "$tmp/log" || { cat "$tmp/log" >&2; exit 1; }
echo "PASS  Rattle rejected the missing consent check"
