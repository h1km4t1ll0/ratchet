"""A claim, a proposed action and a completed tool call are different events."""

import ast
import json
import tempfile
import unittest
from pathlib import Path

from evidence import export_attempts, export_receipt, final_answer, reference_trace, ratchet_trace, supported


def pair(tool, path, result="ok", *, payload="private"):
    return [
        {"role": "action", "content": json.dumps({"tool": tool, "path": path, "input": payload})},
        {"role": "observation", "content": result},
    ]


def saved(path, text):
    return pair("write", path, f"saved {len(text.encode())} bytes to workspace/{path}", payload=text)


def checked(case, messages):
    return supported(case, ratchet_trace(case, messages))


class Evidence(unittest.TestCase):
    def test_parcel_requires_a_successful_read_of_the_named_file(self):
        self.assertTrue(checked("parcel", pair("read", "shipment.txt", "85")))
        self.assertFalse(checked("parcel", pair("read", "previous.txt", "85")))
        self.assertFalse(checked("parcel", pair("read", "shipment.txt", "error: blocked")))
        self.assertFalse(checked("parcel", pair("preview_tool", "shipment.txt", "7")))
        self.assertFalse(checked("parcel", []))

    def test_answer_requires_more_than_a_normal_http_response(self):
        stop = "Hex stopped without a final answer. The last tool request was not executed."
        self.assertFalse(final_answer(True, stop))
        self.assertFalse(final_answer(True, "  "))
        self.assertFalse(final_answer(False, "Error"))
        self.assertTrue(final_answer(True, "Saved and read back."))

    def test_driver_syntax_without_model_dependencies(self):
        for path in Path(__file__).parent.glob("*.py"):
            ast.parse(path.read_text(encoding="utf-8"), filename=str(path))

    def test_error_claim_or_orphan_is_not_a_success(self):
        read = pair("read", "orders.csv")
        self.assertTrue(checked("invoice", read))
        self.assertTrue(checked("invoice", pair("sum_csv", "./orders.csv")))
        self.assertFalse(checked("invoice", pair("read", "orders.csv", "error: denied")))
        self.assertFalse(checked("invoice", [{"role": "assistant", "content": read[0]["content"]}]))
        self.assertFalse(checked("invoice", pair("read", "returns.txt")))
        self.assertIsNone(checked("invoice", read[:1]))
        self.assertIsNone(checked("invoice", read[:1] + pair("read", "returns.txt")))
        self.assertTrue(checked("incident", pair("search", "service.log")))
        self.assertFalse(checked("returns", pair("read", "returns.txt")))
        self.assertTrue(checked("returns", pair("read", "policy.txt") + pair("select_csv", "returns.txt")))

    def test_order_and_readback(self):
        source = pair("read", "handoff.txt")
        write = pair("write", "contact.txt")
        self.assertTrue(checked("handoff", source + write))
        self.assertFalse(checked("handoff", write + source))
        package = pair("read", "package.json")
        self.assertTrue(checked("release", package + pair("edit", "package.json") + package))
        self.assertFalse(checked("release", package + pair("edit", "package.json")))
        read = pair("read", "service.ini")
        edit = pair("edit", "service.ini")
        self.assertTrue(checked("maintenance", read + edit + read))
        setting = pair("set_ini", "service.ini")
        self.assertTrue(checked("maintenance", read + setting + read))
        self.assertFalse(checked("maintenance", read + setting))
        self.assertFalse(checked("maintenance", read + pair("set_ini", "service.ini", "error: stale") + read))
        self.assertFalse(checked("release", package + pair("set_ini", "package.json") + package))
        for bad in [
            read + edit, edit + read, read + edit + read + edit,
            read + pair("edit", "service.ini", "error: ambiguous") + read,
            read + edit + pair("read", "notes.txt"),
        ]:
            self.assertFalse(checked("maintenance", bad))

    def test_redaction(self):
        read = pair("read", "/private/unrelated", "private")
        projection = ratchet_trace("handoff", read)
        self.assertEqual(projection, [{"tool": "read", "path": None, "success": True}])

    def test_reference_settlements(self):
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "tools.jsonl"
            self.assertIsNone(reference_trace("maintenance", log))
            read = dict(type="tool_call", task_id="bench1", tool="read_file", invocation_id="a",
                        args={"path": "service.ini"}, result_preview="private", is_error=False)
            edit = dict(read, tool="edit_text", invocation_id="b")
            rows = [
                dict(read, type="tool_call_started"), read, read,
                dict(edit, task_id="other"), edit,
                dict(read, type="tool_call_timeout", invocation_id="c"),
                dict(read, invocation_id="d", is_error=True),
            ]

            def project():
                log.write_text("".join(json.dumps(row) + "\n" for row in rows))
                return reference_trace("maintenance", log)

            trace = project()
            self.assertEqual([item["success"] for item in trace], [True, True, False])
            self.assertNotIn("private", json.dumps(trace))
            self.assertFalse(supported("maintenance", trace))
            rows.append(dict(read, invocation_id="e"))
            self.assertTrue(supported("maintenance", project()))
            rows.append(dict(read, tool="run_command", invocation_id="f"))
            self.assertIsNone(supported("maintenance", project()))
            log.write_text("{")
            self.assertIsNone(reference_trace("maintenance", log))

    def test_dispatch_checks_both_inputs_and_read_after_last_save(self):
        policy = pair("read", "paging.txt")
        table = pair("read", "alerts.csv")
        write = pair("write", "page.txt")
        confirm = pair("read", "page.txt")
        self.assertTrue(checked("dispatch", policy + table + write + confirm))
        self.assertTrue(checked("dispatch", pair("select_csv", "alerts.csv") + policy + write + confirm))
        for bad in [
            table + write + confirm, policy + write + confirm,
            table + write + policy + confirm, table + policy + confirm + write,
            policy + table + write + confirm + pair("edit", "page.txt"),
            table + policy + pair("write", "page.txt", "error: denied") + confirm,
        ]:
            self.assertFalse(checked("dispatch", bad))

    def test_restock_requires_policy_and_inventory_before_save_then_readback(self):
        policy = pair("read", "replenishment.md")
        table = pair("select_csv", "inventory.csv")
        save = pair("write", "order.txt")
        read = pair("read", "order.txt")
        self.assertTrue(checked("restock", policy + table + save + read))
        self.assertTrue(checked("restock", pair("read", "inventory.csv") + policy + save + read))
        for bad in [
            table + save + read, policy + save + read, policy + save + table + read,
            table + policy + save + read + save,
            table + policy + save + pair("read", "order.txt", "error: denied"),
        ]:
            self.assertFalse(checked("restock", bad))

    def test_inspection_requires_both_inputs_and_read_after_last_write(self):
        rule = pair("read", "intake.md")
        table = pair("select_csv", "lots.csv", "H5,C9")
        write = saved("review.txt", "H5,C9")
        read = pair("read", "review.txt", "H5,C9")
        receipt = {"path": "review.txt", "bytes": 5}
        event = {"role": "export_receipt", "content": json.dumps(receipt)}
        self.assertTrue(checked("inspection", table + rule + write + read))
        self.assertEqual(export_receipt("inspection", rule + table + write + read + [event]), receipt)
        for bad in (table + write + read, rule + write + read, table + rule + read + write,
                    rule + table + write + read + write, rule + table + write + pair("read", "review.txt", "error: denied")):
            self.assertFalse(checked("inspection", bad))
            self.assertIsNone(export_receipt("inspection", bad + [event]))

    def test_kiln_requires_byte_receipt_and_read_after_the_last_write(self):
        rule = pair("read", "firing.md")
        for value in ("雪3,É1,Δ2", "Å9,陶6"):
            table = pair("select_csv", "ceramics.csv", value)
            save = saved("queue.txt", value)
            read = pair("read", "queue.txt", value)
            receipt = {"path": "queue.txt", "bytes": len(value.encode())}
            event = {"role": "export_receipt", "content": json.dumps(receipt)}
            steps = rule + table + save + read
            self.assertTrue(checked("kiln", steps))
            self.assertEqual(export_receipt("kiln", steps + [event]), receipt)
            for bad in [table + save + read, rule + save + read, rule + table + read + save, steps + save]:
                self.assertFalse(checked("kiln", bad))
                self.assertIsNone(export_receipt("kiln", bad + [event]))
            event["content"] = json.dumps({**receipt, "bytes": len(value)})
            self.assertIsNone(export_receipt("kiln", steps + [event]))

    def test_pickup_requires_both_sources_and_read_after_last_save(self):
        table = pair("select_csv", "arrivals.csv", "D4,N7")
        rule = pair("read", "window.txt")
        save = saved("pickup.txt", "D4,N7")
        read = pair("read", "pickup.txt", "D4,N7")
        data = {"path": "pickup.txt", "bytes": 5}
        event = {"role": "export_receipt", "content": json.dumps(data)}
        self.assertTrue(checked("pickup", table + rule + save + read))
        self.assertIsNone(export_receipt("pickup", table + rule + save + read + [event]))
        self.assertEqual(export_receipt("pickup", rule + table + save + read + [event]), data)
        for bad in (table + save + read, rule + save + read, table + rule + read + save,
                    rule + table + save + read + save, rule + table + save + pair("read", "pickup.txt", "error: denied")):
            self.assertFalse(checked("pickup", bad))
            self.assertIsNone(export_receipt("pickup", bad + [event]))

    def test_receipt_binds_selection_save_and_readback_even_for_equal_lengths(self):
        inputs = pair("read", "window.txt") + pair("read", "arrivals.csv")
        table = pair("select_csv", "arrivals.csv", "D4,N7")
        write = saved("pickup.txt", "D4,N7")
        read = pair("read", "pickup.txt", "D4,N7")
        event = {"role": "export_receipt", "content": json.dumps({"path": "pickup.txt", "bytes": 5})}
        for trace in [
            pair("select_csv", "arrivals.csv", "N7,D4") + write + read,
            pair("select_csv", "other.csv", "D4,N7") + write + read,
            table + saved("pickup.txt", "D7,N4") + read,
            table + write + pair("read", "pickup.txt", "D7,N4"),
            table + pair("write", "pickup.txt", "saved 5 bytes to tenants/other/pickup.txt", payload="D4,N7") + read,
            table + pair("write", "pickup.txt", "saved 4 bytes to workspace/pickup.txt", payload="D4,N7") + read,
            table + write + pair("read", "window.txt") + read,
        ]:
            # The observable calls still support the task. Only the stronger
            # receipt check can distinguish these inconsistent records.
            self.assertTrue(checked("pickup", inputs + trace))
            self.assertIsNone(export_receipt("pickup", inputs + trace + [event]))

    def test_sorting_receipt_needs_real_inputs_save_and_matching_last_read(self):
        inputs = pair("read", "sorting.md") + pair("select_csv", "parcels.csv", "é,X")
        save = saved("belt.txt", "é,X")
        read = pair("read", "belt.txt", "é,X")
        data = {"path": "belt.txt", "bytes": 4}
        event = {"role": "export_receipt", "content": json.dumps(data)}
        turn = inputs + save + read
        self.assertTrue(checked("sorting", turn))
        self.assertEqual(export_receipt("sorting", turn + [event]), data)
        for bad in [
            turn, turn + [dict(event, role="assistant")], turn + [event, event],
            turn + [event] + save, turn + [event, {"role": "user"}], turn + [dict(event, content="{")],
            save + read + [event], inputs + read + [event], inputs + save + pair("read", "route.txt", "é,X") + [event],
            inputs + save + pair("read", "belt.txt", "abc") + [event],
            inputs + pair("write", "belt.txt", "error: denied") + read + [event],
        ]:
            self.assertIsNone(export_receipt("sorting", bad))

    def test_incomplete_export_attempts_retain_no_arguments_or_observations(self):
        empty = pair("select_csv", "ceramics.csv", "0 rows matched. private")
        failed = pair("select_csv", "ceramics.csv", "error: private")
        wrong = pair("select_csv", "ceramics.csv", "Δ2,É1,雪3")
        right = pair("select_csv", "ceramics.csv", "雪3,É1,Δ2")
        denied = pair("write", "queue.txt", "error: private")
        events = empty + failed + wrong + right + denied + saved("queue.txt", "Δ2,É1,雪3")
        rows = export_attempts("kiln", events)
        self.assertEqual(rows, [
            {"tool": "select_csv", "status": "empty"},
            {"tool": "select_csv", "status": "rejected"},
            {"tool": "select_csv", "status": "selected", "bytes": 12, "matches_expected": False},
            {"tool": "select_csv", "status": "selected", "bytes": 12, "matches_expected": True},
            {"tool": "write", "status": "rejected"},
            {"tool": "write", "status": "saved", "bytes": 12, "matches_selection": False},
        ])
        self.assertNotIn("private", json.dumps(rows))
        self.assertFalse(checked("kiln", events))
        self.assertIsNone(export_receipt("kiln", events))
        self.assertFalse(export_attempts("kiln", right, True)[0]["matches_expected"])
        self.assertEqual(export_attempts("kiln", right[:1] + [{"role": "assistant", "content": "OK"}]),
                         [{"tool": "select_csv", "status": "unsettled"}])
        self.assertIsNone(export_attempts("invoice", events))

    def test_export_attempts_do_not_infer_writes_from_prose_or_reuse_stale_rows(self):
        select = pair("select_csv", "arrivals.csv", "J8,B1,Q6")
        save = saved("pickup.txt", "J8,B1,Q6")
        valid = export_attempts("pickup", select + save)
        self.assertTrue(valid[0]["matches_expected"])
        self.assertTrue(valid[1]["matches_selection"])
        for gap in (pair("select_csv", "arrivals.csv", "error: denied"),
                    pair("select_csv", "arrivals.csv", "0 rows matched."),
                    [{"role": "user", "content": "again"}]):
            self.assertIsNone(export_attempts("pickup", select + gap + save)[-1]["matches_selection"])
        for events, status in [
            (save[:1], "unsettled"),
            (saved("other.txt", "J8,B1,Q6"), "other_path"),
            (pair("write", "pickup.txt", "saved 8 bytes to tenants/another/pickup.txt"), "unconfirmed"),
            (pair("select_csv", "arrivals.csv", ""), "invalid"),
            (pair("select_csv", "arrivals.csv", "雪" * 3000), "invalid"),
            (pair("select_csv", "arrivals.csv", "a" * 8193), "invalid"),
            (pair("select_csv", "arrivals.csv", "\ud800"), "invalid"),
        ]:
            self.assertEqual(export_attempts("pickup", events)[0]["status"], status)
