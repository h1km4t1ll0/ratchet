"""Counts, workspace integrity and settled reads have independent grades."""

import unittest
from cases import exact_reply, grade_files, workspace, writable
from evidence import supported


class LineTasks(unittest.TestCase):
    def test_exact_counts_and_unchanged_files(self):
        for changed in (False, True):
            for case in ("roster", "vacancies"):
                with self.subTest(case=case, changed=changed):
                    self.assertFalse(writable(case))
                    files = workspace(case, changed)
                    lines = files["roster.txt"].splitlines()
                    count = sum(bool(line.strip()) == (case == "roster") for line in lines)
                    answer = str(count)
                    self.assertTrue(exact_reply(case, answer, changed))
                    for invalid in (str(len(lines)), answer + "\n", "Count: " + answer, "", None):
                        self.assertFalse(exact_reply(case, invalid, changed))
                    final = {k: v.encode() for k, v in files.items()}
                    self.assertTrue(grade_files(case, "wrong", final, changed))
                    final["archive.txt"] = b""
                    self.assertFalse(grade_files(case, answer, final, changed))

    def test_requires_an_observed_read_of_the_requested_file(self):
        for case in ("roster", "vacancies"):
            for tool in ("read", "read_file"):
                read = dict(tool=tool, path="roster.txt", success=True)
                self.assertTrue(supported(case, [read]))
                self.assertFalse(supported(case, [dict(read, success=False)]))
                self.assertFalse(supported(case, [dict(read, path="archive.txt")]))
                self.assertIsNone(supported(case, [dict(read, success=None)]))
