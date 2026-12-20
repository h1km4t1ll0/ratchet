"""Each call starts a separate compiled engine with persistent protocol peers."""

import json


class Interruptions:
    def test_receipt_must_match_the_admitted_run_before_execution(self):
        for changed in [dict(runId=''), dict(runId='z' * 32), dict(phase='recorded'),
                        dict(phase='other'), dict(id='elsewhere'), dict(time=1), dict(scheduledFor=1),
                        dict(next=1), dict(executable='b' * 64)]:
            with self.subTest(changed=changed):
                self.setUp()
                self.seed_run()
                self.db.substitute = changed
                self.call('runJob', dict(id='daily'), error='Invalid task receipt')
                self.assertIn('pending-runs/daily', self.db.records)
                self.assertNotIn('jobs', self.db.records)

    def test_interruption_after_commit_never_repeats_a_report(self):
        for op, calls, status in [('run-reserve', 0, 'unknown'), ('run-record', 1, 'success'),
                                  ('run-publish', 1, 'success')]:
            with self.subTest(op=op):
                self.setUp()
                self.seed_run()
                self.db.after = op
                error = '503' if op == 'run-reserve' else 'Report delivery interrupted'
                self.call('runJob', dict(id='daily'), [self.report_frame] * calls, error)
                self.assertEqual(self.db.refusals, 2 if op == 'run-record' else 1)
                self.db.after = None
                if op != 'run-publish':
                    self.assertNotIn('jobs', self.db.records)
                    self.call('runJob', dict(id='daily'), error='No new run started')
                history = json.loads(self.db.records['jobs'])
                self.assertEqual(history['status'], status)
                self.assertEqual(history['recovered'], op != 'run-publish')
                self.assertIs(history['ok'], status == 'success')
                self.assertEqual(history['scheduledFor'], 0)
                self.assertNotIn('pending-runs/daily', self.db.records)
                self.assertEqual(history['runId'], json.loads(self.db.records['sessions/job-daily'])['runId'])
                self.assertEqual(json.loads(self.db.records['jobs/daily'])['next'], 0)

    def test_refused_claim_or_outcome_write_does_not_invent_success(self):
        self.seed_run()
        self.db.before = 'run-reserve'
        self.call('runJob', dict(id='daily'), error='503')
        self.assertNotIn('pending-runs/daily', self.db.records)
        self.db.before = 'run-record'
        self.call('runJob', dict(id='daily'), [self.report_frame], 'Report delivery interrupted')
        self.db.before = None
        self.call('runJob', dict(id='daily'), error='No new run started')
        history = json.loads(self.db.records['jobs'])
        self.assertEqual(history['status'], 'unknown')
        self.assertFalse(history['ok'])
        self.assertNotIn('sample', history['result'])
