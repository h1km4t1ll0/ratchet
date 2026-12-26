#!/bin/sh
# Exercise only CLI routing here. tests/gate.sh runs the actual Rattle proof.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d "${TMPDIR:-/tmp}/ratchet-prove.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/project/scripts"
cp ratchet "$tmp/project/"
cat > "$tmp/project/scripts/prove" <<'EOF'
#!/bin/sh
set -eu
test "$#" = 0
test -f ./ratchet
echo gate
exit "${PROOF_EXIT:-0}"
EOF
chmod +x "$tmp/project/scripts/prove"
(
    cd "$tmp"
    export RATCHET_WORK="$PWD/work" RATCHET_TENANTS="$PWD/tenants"
    if ./project/ratchet prove example.rt >out 2>err; then
        echo "Unexpected proof success for an unrelated source file" >&2
        exit 1
    fi
    test ! -s out
    grep -Fq 'Usage: ./ratchet prove' err
    test "$(./project/ratchet prove)" = gate
    test ! -e project/.env
    test ! -e work
    test ! -e tenants
    printf 'EXISTING=keep\n' > project/.env
    status=0
    PROOF_EXIT=23 ./project/ratchet prove >out || status=$?
    test "$status" = 23
    test "$(cat project/.env)" = 'EXISTING=keep'
    test ! -e work
    test ! -e tenants
)
echo "PASS  gate-only proof command rejects extra targets and leaves runtime configuration alone"
