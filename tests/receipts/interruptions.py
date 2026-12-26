"""Each call starts a separate compiled engine with persistent protocol peers."""

import json


class Interruptions:
    def test_bad_records_do_not_block_the_next_due_job(self):
        self.seed_run()
        good = dict(json.loads(self.db.records.pop('jobs/daily')), next=1)
        invalid = {
            'jobs/broken': '{',
            'jobs/clock': json.dumps(dict(good, id='clock', next='1')),
            'jobs/oversize': 'x' * 32769,
            'jobs/' + 'x' * 59: json.dumps(good),
            'jobs/foreign': json.dumps(good),
            'jobs/script': json.dumps(dict(good, id='script', script=False)),
            'jobs/missing': json.dumps(dict(id='missing', cron=good['cron'], next=1, prompt='No script')),
            'jobs/paused': json.dumps(dict(good, id='paused', next=0)),
        }
        self.db.records.update(invalid)
        self.db.records['jobs/daily'] = json.dumps(good)
        self.peer.replies = [self.report_frame]
        self.serve_until(lambda: 'sessions/job-daily' in self.db.records)
        self.pins(good['executable'])
        event = json.loads(self.db.records['jobs'])
        self.assertEqual(event['id'], 'daily')
        self.assertTrue(event['ok'])
        self.assertGreater(json.loads(self.db.records['jobs/daily'])['next'], 1)
        for key, value in invalid.items():
            self.assertEqual(self.db.records[key], value)
        self.assertFalse(any(key.startswith('pending-runs/') for key in self.db.records))
        self.assertFalse(self.db.requests)

    def test_bad_script_cannot_fall_back_to_an_agent_run(self):
        self.seed_run()
        job = json.loads(self.db.records['jobs/daily'])
        interval = dict(id='daily', prompt='Summarize', next=0, minutes='60')
        for broken in (dict(job, id='other'), dict(job, script=False), dict(job, script=None),
                       dict(job, script='  '), dict(job, localTool='other'),
                       dict(interval, executable=job['executable']), dict(interval, localTool='other'),
                       dict(interval, cron=job['cron'])):
            with self.subTest(broken=broken):
                self.db.records['jobs/daily'] = json.dumps(broken)
                before = self.db.records.copy()
                self.call('runJob', dict(id='daily'), error='Invalid task definition')
                self.assertEqual(self.db.records, before)
                self.assertFalse(self.db.requests)

        self.db.records['jobs/daily'] = json.dumps(interval)
        self.db.settings = json.dumps(dict(provider='local', model='fixture', steps='2', tools='list', token=''))
        self.db.answer = 'Report ready'
        outcome = self.call('runJob', dict(id='daily', receipt='status'))
        self.assertEqual(json.loads(outcome), dict(id='daily', ok=True))
        self.assertEqual(len(self.db.requests), 1)

    def test_damaged_definition_cannot_hide_a_recorded_report(self):
        self.seed_run()
        self.db.before = 'run-publish'
        self.call('runJob', dict(id='daily'), [self.report_frame], 'Report delivery interrupted')
        pending = json.loads(self.db.records['pending-runs/daily'])
        self.assertEqual(pending['phase'], 'recorded')
        self.db.before = None
        self.db.records['jobs/daily'] = '{'
        self.call('runJob', dict(id='daily'), error='No new run started')
        event = json.loads(self.db.records['jobs'])
        self.assertTrue(event['recovered'] and event['ok'])
        self.assertEqual(event['runId'], pending['runId'])
        self.assertEqual(event['result'], 'sample')
        self.assertNotIn('pending-runs/daily', self.db.records)
        self.assertEqual(self.db.records['jobs/daily'], '{')
        self.call('runJob', dict(id='daily'), error='invalid JSON')
        self.assertEqual(json.loads(self.db.records['jobs']), event)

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

    def test_manual_guard_must_be_valid_and_echoed_before_execution(self):
        for guard in ['', 'a' * 31, 'g' * 32, '9' * 33, False, None]:
            with self.subTest(guard=guard):
                self.setUp()
                self.seed_run()
                error = 'Invalid task revision' if isinstance(guard, str) else 'expected text for guard'
                self.call('runJob', dict(id='daily', guard=guard), error=error)
                self.assertNotIn('pending-runs/daily', self.db.records)
                self.assertNotIn('jobs', self.db.records)
        for substitute in [{}, dict(guard='b' * 32), dict(guard=None)]:
            with self.subTest(substitute=substitute):
                self.setUp()
                self.seed_run()
                self.db.substitute = substitute
                self.call('runJob', dict(id='daily', guard='a' * 32), error='Invalid task receipt')
                self.assertIn('pending-runs/daily', self.db.records)
                self.assertNotIn('jobs', self.db.records)
