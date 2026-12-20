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
    sh tests/gate-mutation.sh "$rule" "$change" > "$tmp/src/lib.rt"
    if scripts/prove "$tmp" >"$tmp/log" 2>&1; then
        echo "Expected Rattle to reject $description." >&2
        exit 1
    fi
    grep -Fq "error: \`$rule\` has goals" "$tmp/log" || { cat "$tmp/log" >&2; exit 1; }
    echo "PASS  Rattle rejected $description"
}
expect_rejection permit 's/ \&\& confirmed$//' 'the missing consent check'
expect_rejection runner_verdict 's/terminated \&\& fields == 2/fields == 2/' 'a truncated verdict'
expect_rejection runner_verdict 's/fields == 2 \&\& passed/fields >= 2 \&\& passed/' 'an ambiguous verdict receipt'
expect_rejection runner_verdict 's/fields == 2 \&\& passed/fields == 2/' 'a failed verdict'
expect_rejection runner_verdict 's/bytes == 64 \&\& hex/bytes <= 64 \&\& hex/' 'a short executable digest'
expect_rejection runner_verdict 's/bytes == 64 \&\& hex/bytes == 64/' 'a non-hex executable digest'
expect_rejection runner_frame 's/terminated \&\& fields == 1/fields == 1/' 'a truncated runner frame'
expect_rejection runner_frame 's/fields == 1/fields >= 1/' 'an extra runner field'
expect_rejection runner_frame 's/(!line \&\& done)/(!line || done)/' 'a missing completion signal'
expect_rejection hex_call '/^    (custom /s/(custom \&\& (input || post))/(custom || (input || post))/' 'an unrestricted custom tool'
expect_rejection hex_read 's/enabled \&\& reads < 8/reads < 8/' 'a read with a disabled tool'
expect_rejection hex_read 's/reads < 8/reads < 9/' 'a ninth data request'
expect_rejection model_call 's/offered \&\& (!native || structured)/offered/' 'a printed native call'
expect_rejection model_call 's/offered \&\& (!native || structured)/!native || structured/' 'an unadvertised tool'
expect_rejection csv_step 's/if selected { before.checked_add(amount)/if !selected { before.checked_add(amount)/' 'summing excluded rows'
expect_rejection csv_step 's/before.checked_add(amount)/Some(before.wrapping_add(amount))/' 'a wrapping CSV total'
expect_rejection csv_range 's/low <= value \&\& value <= high/low <= value \&\& value < high/' 'excluding the upper endpoint'
expect_rejection csv_strict 's/value < bound/value <= bound/' 'including a strict upper endpoint'
expect_rejection csv_strict 's/value > bound/value >= bound/' 'including a strict lower endpoint'
expect_rejection csv_strict 's/if below {/if !below {/' 'reversing strict inequalities'
expect_rejection unique_edit 's/length > 0 \&\& start == end/length > 0 \&\& start <= end/' 'accepting multiple edit positions'
expect_rejection unique_edit 's/length > 0 \&\& start == end/start == end/' 'accepting an empty edit excerpt'
expect_rejection unique_edit '/pub fn unique_edit/,$s/_ => false,/_ => true,/' 'accepting a missing edit excerpt'
expect_rejection retry_lookup 's/!used \&\& remaining > 1/remaining > 1/' 'a second retry after a duplicate tool lookup'
expect_rejection retry_lookup 's/!used \&\& remaining > 1/!used \&\& remaining > 0/' 'using the final answer turn for a retry'
expect_rejection repair_body 's/contracted \&\& !schedule \&\& !transform/contracted \&\& !transform/' 'editing a scheduled entry point'
expect_rejection repair_body 's/contracted \&\& !schedule \&\& !transform/contracted \&\& !schedule/' 'editing a transform entry point'
expect_rejection repair_body 's/contracted \&\& !schedule \&\& !transform/!schedule \&\& !transform/' 'editing an uncontracted body'
expect_rejection repair_fields 's/^    same_label \&\& same_value/    same_value/' 'renaming a draft on retry'
expect_rejection repair_fields 's/^    same_label \&\& same_value/    same_label/' 'changing a tool example or schedule on retry'
expect_rejection skill_change 's/admin \&\& current \&\& if delete/admin \&\& if delete/' 'overwriting a stale skill'
expect_rejection skill_change 's/nonblank \&\& bytes <= 8192/nonblank \&\& bytes <= 8193/' 'saving an oversized skill'
expect_rejection skill_change 's/if delete { exists }/if delete { true }/' 'deleting a missing skill'
expect_rejection setting_range 's/sections == 1 \&\& keys == 1/sections > 0 \&\& keys == 1/' 'two matching INI sections'
expect_rejection setting_range 's/sections == 1 \&\& keys == 1/sections == 1 \&\& keys > 0/' 'two matching INI keys'
expect_rejection setting_range 's/body < start \&\& start < end/start < end/' 'replacing the section header'
expect_rejection setting_range 's/start < end \&\& end <= next/start < end/' 'replacing part of the next section'
expect_rejection setting_change 's/prefix \&\& suffix \&\& selected/prefix \&\& selected/' 'changing a later setting'
expect_rejection setting_change 's/prefix \&\& suffix \&\& selected/prefix \&\& suffix/' 'a value outside the requested setting'
expect_rejection export_copy 's/current \&\& target \&\& exact/target \&\& exact/' 'export with a stale input'
expect_rejection export_copy 's/current \&\& target \&\& exact/current \&\& exact/' 'export to a different file'
expect_rejection export_copy 's/current \&\& target \&\& exact/current \&\& target/' 'exporting a rewritten selection'
expect_rejection export_copy '/pub fn export_copy/,/^}/s/exact \&\& bytes > 0/exact/' 'an empty export'
expect_rejection export_copy '/pub fn export_copy/,/^}/s/bytes <= 8192/bytes <= 8193/' 'an oversized export'
expect_rejection export_verified '/^    saved /s/saved \&\& same_path/same_path/' 'confirming a denied export'
expect_rejection export_verified '/^    saved /s/saved \&\& same_path/saved/' 'confirming another file'
expect_rejection export_verified '/^    saved /s/same_path \&\& exact/same_path/' 'confirming different bytes'
expect_rejection export_verified '/pub fn export_verified/,/^}/s/current \&\& bytes > 0/current/' 'an empty readback'
expect_rejection export_verified '/pub fn export_verified/,/^}/s/ \&\& current \&\& bytes/ \&\& bytes/' 'a readback after an input changed'
expect_rejection csv_pair '/^    category /s/category != metric \&\& //' 'binding both predicates to one column'
expect_rejection csv_pair '/^    category /s/category == label \&\& //' 'testing the label on another column'
expect_rejection csv_pair '/^    category /s/metric == measure \&\& //' 'testing a different numeric column'
expect_rejection csv_pair '/^    category /s/literal \&\& range/range/' 'accepting another category'
expect_rejection csv_pair '/^    category /s/literal \&\& range/literal/' 'ignoring the threshold of a mixed rule'
expect_rejection export_verified '/^    saved /s/bytes == selected \&\& //' 'a receipt with a different byte count'
expect_rejection export_verified '/pub fn export_verified/,/^}/s/bytes <= 8192/bytes <= 8193/' 'a readback beyond the export limit'
expect_rejection first_integer 's/bound.checked_add(1)/Some(bound)/' 'including an open lower limit'
expect_rejection last_integer 's/bound.checked_sub(1)/Some(bound)/' 'including an open upper limit'
expect_rejection first_integer 's/bound.checked_add(1)/Some(bound.wrapping_add(1))/' 'wrapping the largest open lower limit'
expect_rejection last_integer 's/bound.checked_sub(1)/Some(bound.wrapping_sub(1))/' 'wrapping an open upper limit of zero'
expect_rejection same_interval 's/first <= last \&\& //' 'accepting an empty interval'
expect_rejection same_interval 's/first == low \&\& //' 'ignoring the lower bound of a policy'
expect_rejection same_interval 's/ \&\& last == high//' 'ignoring the upper bound of a policy'
expect_rejection csv_projection 's/target < width \&\& target == index/target == index/' 'an out-of-bounds requested column'
expect_rejection csv_projection 's/target < width \&\& target == index/target < width/' 'returning the condition column instead of the requested field'
expect_rejection csv_projection 's/None => target < width/None => true/' 'an out-of-bounds unbound column'
expect_rejection export_summary '/pub fn export_summary/,/^}/s/confirm \&\& !values/!values/' 'omitting the contents without a confirmation request'
expect_rejection export_summary '/pub fn export_summary/,/^}/s/confirm \&\& !values/confirm/' 'hiding an explicitly requested result'
expect_rejection export_summary '/pub fn export_summary/,/^}/s/n == selected \&\& //' 'a summary with a mismatched byte count'
expect_rejection export_summary '/pub fn export_summary/,/^}/s/n > 0 \&\& //' 'a summary of an empty selection'
expect_rejection export_summary '/pub fn export_summary/,/^}/s/n <= 8192/n <= 8193/' 'a summary beyond the verified export limit'
expect_rejection export_summary '/pub fn export_summary/,/^}/s/None => false/None => true/' 'a summary without readback evidence'
expect_rejection export_count '/pub fn export_count/,/^}/s/canonical \&\& answer/answer/' 'a noncanonical byte count'
expect_rejection export_count '/pub fn export_count/,/^}/s/answer == n \&\& //' 'a wrong byte count in the final answer'
expect_rejection export_count '/pub fn export_count/,/^}/s/n == selected \&\& //' 'a byte count for a different selection'
expect_rejection export_count '/pub fn export_count/,/^}/s/n > 0 \&\& //' 'a byte count for an empty export'
expect_rejection export_count '/pub fn export_count/,/^}/s/n <= 8192/n <= 8193/' 'a byte count beyond the export limit'
expect_rejection export_count '/pub fn export_count/,/^}/s/None => false/None => true/' 'a byte count without readback'
expect_rejection reviewed_program '/pub fn reviewed_program/,/^}/s/width == 64 \&\& same/width == 64/' 'substituting another executable after review'
expect_rejection reviewed_program '/pub fn reviewed_program/,/^}/s/width == 64 \&\& same/same/' 'an incomplete preview digest'
expect_rejection reviewed_program '/pub fn reviewed_program/,/^}/s/!pinned || //' 'requiring a previous preview on the first verification'
expect_rejection export_summary '/pub fn export_summary/,/^}/s/=> saved \&\& confirm/=> confirm/' 'a summary without a successful write'
