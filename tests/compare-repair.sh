#!/bin/sh
# Use the proved engine without a model, runner, database or credentials.
set -eu
cd "$(dirname "$0")/.."
root=$PWD
dir=$(mktemp -d build/compare-test.XXXXXXXX)
trap 'rm -rf "$dir"' EXIT
cp examples/repair/*.rt "$dir/"
printf 'fn run() {}\n' > "$dir/plain.rt"
cp "$dir/fixed.rt" "$dir/with space.rt"
ln -s original.rt "$dir/link.rt"
head -c 16385 /dev/zero > "$dir/oversized.rt"
(
    cd "$dir"
    compare_repair() { "$root/ratchet" compare-repair "$@"; }
    test "$(compare_repair original.rt fixed.rt)" = body
    test "$(compare_repair original.rt 'with space.rt')" = body
    test "$(compare_repair original.rt original.rt)" = unchanged
    for files in 'original.rt weakened.rt' 'weakened.rt weakened.rt' 'plain.rt fixed.rt' 'original.rt oversized.rt' 'link.rt fixed.rt'; do
        set -- $files
        if compare_repair "$1" "$2" >out 2>err; then echo "Unexpected acceptance of $files"; exit 1; fi
        case "$1 $2" in
            'original.rt weakened.rt'|'weakened.rt weakened.rt') grep -qx blocked err ;;
            'plain.rt fixed.rt') grep -qx unconstrained err ;;
            *oversized.rt) grep -q '16384' err ;;
            link.rt*) grep -q 'regular files' err ;;
        esac
        test ! -s out
    done
)
echo "PASS  offline repair comparison, unchanged sources, weakened clauses and invalid input"
