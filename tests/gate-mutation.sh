#!/bin/sh
# A rejection only tests the original contract if the mutant leaves every
# specification intact. Gate bodies use opening and closing braces in column 1.
set -eu
source=gate/src/lib.rt
sed "$2" "$source" | awk -v rule="$1" '
    NR == FNR { original[FNR] = $0; lines = FNR; next }
    {
        before = original[FNR]
        if (before ~ /^pub fn /) target = index(before, "pub fn " rule "(") == 1
        if (before == "}") body = 0
        if (before != $0) {
            if (!target || !body) invalid = 1
            edits++
        }
        if (before == "{") body = 1
        print
    }
    END {
        if (invalid || edits != 1 || lines != FNR) {
            print "Expected exactly one changed body line in " rule > "/dev/stderr"
            exit 1
        }
    }
' "$source" -
