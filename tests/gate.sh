#!/bin/sh
# Each mutation must fail its own proof obligation, not just parsing or typing.
set -eu
cd "$(dirname "$0")/.."
case "$#:$*" in
    0:|1:--smoke) ;;
    *) echo "Usage: tests/gate.sh [--smoke]" >&2; exit 2 ;;
esac
./ratchet prove
tmp=$(mktemp -d build/broken-gate.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
cp -R gate/src gate/proofs "$tmp/"

# Reuse the passing theorem with one different source at the same path.
# Even a harmless change must invalidate the old proof before type checking.
printf '\n// Edited after the theorem was generated.\n' >> "$tmp/src/lib.rt"
if docker run --rm --platform linux/amd64 --network none --read-only --tmpfs /tmp:size=128m \
    -v "$PWD/.rattle:/upstream:ro" -v "$PWD/.toolchain:/tc:ro" \
    -v "$PWD/$tmp:/gate:ro" -v "$PWD/build:/out:ro" ubuntu:24.04 sh -ec '
    /tc/rattle typing --crate-name gate --output /tmp/stale.typing \
        $(cat /out/roots) --library-crates core --logic-hashes /out/logic.hashes \
        --checked-logic /tc/bazel/checked_linux_logic --contracts /tc/library/core/core.contracts /out/gate.theorem
' >"$tmp/log" 2>&1; then
    echo "Expected Rattle to reject a stale gate theorem." >&2
    exit 1
fi
grep -Fq 'gate.theorem is out of date, since /gate/src/lib.rt has changed' "$tmp/log" || { cat "$tmp/log" >&2; exit 1; }
cp gate/src/lib.rt "$tmp/src/lib.rt"
echo "PASS  Rattle rejected the stale gate theorem"

expect_rejection() {
    rule=$1
    change=$2
    description=$3
    original=$(sh tests/gate-mutation.sh "$rule" --source)
    target="$tmp/${original#gate/}"
    sh tests/gate-mutation.sh "$rule" "$change" > "$target"
    if scripts/prove "$tmp" >"$tmp/log" 2>&1; then
        echo "Expected Rattle to reject $description." >&2
        exit 1
    fi
    goal=$rule
    if [ "$original" != gate/src/lib.rt ]; then goal="$(basename "$original" .rt)-$rule"; fi
    grep -Fq "error: \`$goal\` has goals" "$tmp/log" || { cat "$tmp/log" >&2; exit 1; }
    cp "$original" "$target"
    echo "PASS  Rattle rejected $description"
}
expect_rejection permit 's/ \&\& confirmed$//' 'the missing consent check'
expect_rejection runner_verdict 's/fields == 2 \&\& passed/fields == 2/' 'a failed verdict'
expect_rejection confirmed_gain 's/^    !(old1 || old2) \&\& (new1 \&\& new2)/    !(old1 || old2) \&\& (new1 || new2)/' 'a gain that only appears in one round'
expect_rejection task_link 's/previous < dependency/previous <= dependency/' 'a repeated phase dependency'
expect_rejection task_link 's/dependency < phase/dependency <= phase/' 'a phase depending on itself'
expect_rejection task_link 's/phase <= 12/phase <= 13/' 'a dependency for a thirteenth phase'
expect_rejection task_link 's/dependency <= available/previous <= available/' 'a dependency without available evidence'
if [ "${1:-}" = --smoke ]; then exit 0; fi

expect_rejection promote 's/^    after > before/    after >= before/' 'a first-round tie'
expect_rejection promote 's/^    after > before \&\& lost == 0/    after > before/' 'a first-round gain that loses an existing pass'
expect_rejection regression 's/^    (old1 || old2)/    (old1 \&\& old2)/' 'ignoring a baseline pass seen in just one round'
expect_rejection regression 's/!(new1 \&\& new2)/!(new1 || new2)/' 'ignoring a lost pass in one candidate round'
expect_rejection confirmed_gain 's/!(old1 || old2)/!(old1 \&\& old2)/' 'counting a previous baseline pass as a new gain'
expect_rejection confirm_promotion 's/^    gains > 0 \&\& /    /' 'promotion without a reproducible gain'
expect_rejection confirm_promotion 's/ \&\& lost == 0 \&\& after/ \&\& after/' 'promotion despite a regression'
expect_rejection confirm_promotion 's/after > repeated/after >= repeated/' 'promotion on a tie with the repeated baseline'
expect_rejection confirm_promotion 's/ \&\& after > before$/ \&\& after >= before/' 'promotion on a tie with the original baseline'

expect_rejection report_output 's/pending_model || visible/pending_model || true/' 'an empty local report'
expect_rejection report_output 's/probe || pending_model || visible/pending_model || visible/' 'requiring output for a synthetic probe'
expect_rejection report_output 's/probe || pending_model || visible/probe || visible/' 'requiring output before the model runs'
expect_rejection task_phase 's/^    same && running/    running/' 'running a phase for a different background task'
expect_rejection task_phase 's/same && running && completed/same \&\& completed/' 'running another phase after a stop'
expect_rejection task_phase 's/completed < phases/completed <= phases/' 'running a phase after the task budget is exhausted'
expect_rejection task_phase 's/phases >= 2/phases >= 1/' 'an incomplete phase budget'
expect_rejection task_phase 's/phases <= 12/phases <= 13/' 'a background task with thirteen phases'
expect_rejection task_resume 's/^    admin && same/    same/' 'resuming a background task without admin privileges'
expect_rejection task_resume 's/ && same && resumable/ \&\& resumable/' 'resuming a replacement task'
expect_rejection task_resume 's/ && resumable && reviewed/ \&\& reviewed/' 'resuming a completed task'
expect_rejection task_resume 's/reviewed == completed/reviewed <= completed/' 'resuming after unseen progress'
expect_rejection task_recover 's/^    active && same_run/    same_run/' 'recovering a phase that was never active'
expect_rejection task_recover 's/ && same_run && same_attempt/ \&\& same_attempt/' 'recovering a report from another run'
expect_rejection task_recover 's/ && same_attempt && base/ \&\& base/' 'recovering a reply from an earlier attempt'
expect_rejection task_recover 's/base == completed/base <= completed/' 'recovering an already counted phase'
expect_rejection task_call 's/^    active && current/    current/' 'dispatching a call after a stop'
expect_rejection task_call 's/^    active && current/    active/' 'billing a different background attempt'
expect_rejection task_call 's/limit <= 480/limit <= 481/' 'exceeding the maximum task budget'
expect_rejection task_call 's/later < limit - used/later <= limit - used/' 'spending the last call reserved for a later phase'
expect_rejection task_call 's/later < limit - used/later < limit/' 'forgetting previous attempts on resume'
expect_rejection runner_verdict 's/terminated \&\& fields == 2/fields == 2/' 'a truncated verdict'
expect_rejection runner_verdict 's/fields == 2 \&\& passed/fields >= 2 \&\& passed/' 'an ambiguous verdict receipt'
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
expect_rejection draft_build 's/turn < budget/turn <= budget/' 'building after the tool budget is exhausted'
expect_rejection draft_build 's/turn < 3/turn <= 3/' 'building on a fourth draft turn'
expect_rejection draft_build 's/ \&\& !rejected$//' 'resubmitting an already rejected implementation'
expect_rejection count_scope 's/if requested { same }/if requested { true }/' 'overriding an explicit unit'
expect_rejection count_scope 's/else { unspecified_task }/else { true }/' 'offering a count for an unrelated task'
expect_rejection line_selected 's/^    present && /    /' 'counting a phantom final line'
expect_rejection line_selected 's/blank && !content/blank \&\& content/' 'counting visible lines as blank'
expect_rejection line_selected 's/!blank && content/!blank \&\& !content/' 'counting blank lines as visible'
expect_rejection text_count 's/^    canonical \&\& /    /' 'a noncanonical decimal result'
expect_rejection text_count 's/actual == expected/actual <= expected/' 'a count below the reference'
expect_rejection text_count 's/ \&\& expected <= bytes$//' 'more text units than input bytes'
expect_rejection repair_body 's/contracted \&\& !schedule \&\& !transform/contracted \&\& !transform/' 'editing a scheduled entry point'
expect_rejection repair_body 's/contracted \&\& !schedule \&\& !transform/contracted \&\& !schedule/' 'editing a transform entry point'
expect_rejection repair_body 's/contracted \&\& !schedule \&\& !transform/!schedule \&\& !transform/' 'editing an uncontracted body'
expect_rejection helper_output 's/^    helpers > 0 \&\& /    /' 'an empty helper set'
expect_rejection helper_output 's/helpers == linked/linked > 0/' 'dropping a helper from the output'
expect_rejection helper_output 's/(!tool || input)/true/' 'a transform that ignores the input'
expect_rejection helper_output 's/ \&\& complete \&\& / \&\& /' 'a second unchecked output'
expect_rejection helper_output 's/ \&\& (!branch || distinct)$//' 'identical reports for both outcomes'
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
expect_rejection program_record '/^    if prior /s/stored \&\& same/stored/' 'replacing the approved executable on recheck'
expect_rejection program_record '/^    if prior /s/stored \&\& same/same/' 'dropping a previously stored approval'
expect_rejection program_record '/^    if prior /s/checked == stored/!checked || stored/' 'minting an unchecked program identity'
expect_rejection program_record '/^    if prior /s/checked == stored/checked || !stored/' 'discarding the initial checked identity'
expect_rejection model_report '/^    nonblank /s/!pending/true/' 'an outstanding command as a completed report'
expect_rejection model_report '/^    nonblank /s/nonblank/true/' 'a whitespace-only report'
expect_rejection model_report '/^    nonblank /s/bytes > 0/true/' 'a zero-length model report'
expect_rejection model_report '/^    nonblank /s/bytes <= 65536/true/' 'an oversized model report'
expect_rejection model_report '/^    nonblank /s/bytes <= 65536/bytes < 65536/' 'rejecting a report at the inclusive size limit'
expect_rejection schedule_edit '/^    if fields /s/fields \&\& source/source/' 'a stale title or schedule'
expect_rejection schedule_edit '/^    if fields /s/fields \&\& source/fields/' 'a stale script'
expect_rejection schedule_edit '/^    if fields /s/source \&\& approval/source/' 'a different reviewed executable'
expect_rejection schedule_edit '/^    if fields /s/Some(changed)/Some(true)/' 'erasing scan history after a rename'
expect_rejection schedule_edit '/^    if fields /s/Some(changed)/Some(false)/' 'reusing scan history after replacing code'
expect_rejection chat_tool '/^    if admin /s/admin \&\& //' 'unauthorized local tool previews'
expect_rejection chat_tool '/^    if admin /s/writable \&\& //' 'local tool execution in read-only mode'
expect_rejection chat_tool '/^    if admin /s/identical \&\& //' 'a matching name with a different program'
expect_rejection chat_tool '/^    if admin /s/identical \&\& pinned/identical/' 'a program without approval evidence'
expect_rejection chat_tool 's/Some(installed)/Some(true)/' 'using a proposal before approval'
expect_rejection run_step '/^    if bound /s/bound \&\& //' 'dispatching another task’s receipt'
expect_rejection run_step '/^    if bound /s/token \&\& //' 'accepting a missing run token'
expect_rejection run_step '/^    if bound /s/ \&\& (!fresh || !recorded)//' 'dispatching a recorded outcome'
expect_rejection run_step '/^    if bound /s/Some(fresh)/Some(true)/' 'repeating an interrupted side effect on recovery'
expect_rejection run_step '/^    if bound /s/!fresh || //' 'dropping a recorded outcome during recovery'
expect_rejection pack_count '/^    size > 0 /s/size > 0 \&\& //' 'a zero-capacity pack'
expect_rejection pack_count '/^    size > 0 /s/count \* size >= needed \&\& //' 'too few packs'
expect_rejection pack_count '/^    size > 0 /s/>= needed/> needed/' 'rejecting an exactly full last pack'
expect_rejection pack_count '/^    size > 0 /s/size < needed/size <= needed/' 'an unnecessary extra pack'
expect_rejection pack_count '/^    size > 0 /s/count == 0/false/' 'subtracting from an empty pack count'
expect_rejection local_report '/^    authorized /s/authorized \&\& //' 'a report without an authorized caller'
expect_rejection local_report '/^    authorized /s/canonical \&\& //' 'an arbitrary installed report program'
expect_rejection local_report '/^    authorized /s/same_rule \&\& //' 'binding the wrong rule to a report'
expect_rejection local_report '/^    authorized /s/pinned \&\& //' 'a report without an approved executable'
expect_rejection local_report '/^    authorized /s/current \&\& //' 'a revoked report installation'
expect_rejection local_report '/^    authorized /s/!file || readable/true/' 'a report reading a file without permission'
expect_rejection local_report '/^    authorized /s/!file || readable/readable/' 'requiring file access for a constant input'
expect_rejection skill_source '/^    (admin /s/(admin || timer) \&\& //' 'a skill without a permitted actor'
expect_rejection skill_source '/^    (admin /s/current \&\& //' 'a scheduled skill from an earlier revision'
expect_rejection skill_source '/^    (admin /s/ \&\& recognized$//' 'an open-ended instruction as a local rule'
expect_rejection skill_source '/^    (admin /s/admin || timer/admin/' 'a matching scheduled skill denied to the scheduler'
expect_rejection skill_impact 's/reviewed || (!delete \&\& unchanged)/reviewed || unchanged/' 'deleting a skill without reviewing linked reports'
expect_rejection skill_impact 's/reviewed || (!delete \&\& unchanged)/reviewed || !delete/' 'editing a skill after its linked reports changed'
expect_rejection skill_impact 's/reviewed || (!delete \&\& unchanged)/reviewed/' 'blocking a harmless identical skill save'
expect_rejection tool_removal '/^    admin /s/admin \&\& //' 'tool removal without an administrator'
expect_rejection tool_removal '/^    admin /s/confirmed \&\& //' 'tool removal without a decision'
expect_rejection tool_removal '/^    admin /s/installed \&\& //' 'tool removal after replacement with the same executable'
expect_rejection tool_removal '/^    admin /s/ \&\& reports$//' 'tool removal after new reports were linked'
expect_rejection event_quantity '/^    minutes > 0 /s/minutes > 0 \&\& //' 'a zero-length calendar interval'
expect_rejection event_quantity '/^    minutes > 0 /s/== minutes/<= minutes/' 'truncating a partial duration unit'
expect_rejection event_quantity '/^    minutes > 0 /s/== minutes/>= minutes/' 'rounding a calendar interval up'
expect_rejection event_quantity '/^    minutes > 0 /s/ \* (unit as u64)//' 'supplying raw minutes to an hours transform'
expect_rejection report_origin '/^    if chat /s/admin \&\& //' 'a non-administrator scheduling from chat'
expect_rejection report_origin '/^    if chat /s/!bound \&\& //' 'a saved job borrowing a chat receipt'
expect_rejection report_origin '/^    if chat /s/ \&\& same / /' 'a stale chat receipt after identical reinstallation'
expect_rejection report_origin '/^    else if bound /s/ \&\& same / /' 'a bound report running a new installation'
expect_rejection report_origin '/^    else { admin }/s/admin/admin || timer/' 'a timer creating its own report preview'
expect_rejection task_record 's/^    if !same { false }/    if !same { true }/' 'a task stored under another ID'
expect_rejection task_record 's/else if local { !cron \&\& /else if local { /' 'a local report taking over a cron task'
expect_rejection task_record 's/else if local { !cron \&\& !script \&\& pinned }/else if local { !cron \&\& pinned }/' 'a script mixed with a local report'
expect_rejection task_record 's/else if local { !cron \&\& !script \&\& pinned }/else if local { !cron \&\& !script }/' 'a local report with no executable field'
expect_rejection task_record 's/else if script { nonblank }/else if script { true }/' 'a malformed script admitted for dispatch'
expect_rejection task_record 's/else { !cron \&\& !pinned }/else { !pinned }/' 'a missing cron script becoming a prompt'
expect_rejection task_record 's/else { !cron \&\& !pinned }/else { !cron }/' 'an orphaned executable becoming a prompt'
expect_rejection task_record 's/else { !cron \&\& !pinned }/else { false }/' 'denying a plain interval prompt'
