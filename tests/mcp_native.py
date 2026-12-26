"""Exercise native MCP calls and approval through the authenticated HTTP server."""

import json
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from threading import Event, Thread

from background_tasks import OPERATOR, OTHER, EngineFixture
from mcp_client import Remote


GOAL = 'Look up the archive entry for café using the connected catalog.'
QUERY = {'query': 'café'}
ANSWER = 'The archive has the entry.'


def action(call_id, path, payload=''):
    args = json.dumps(dict(path=path, input=payload))
    call = dict(type='function', id=call_id, function=dict(name='mcp', arguments=args))
    return dict(message=dict(tool_calls=[call]), finish_reason='tool_calls')


class PausableRemote(Remote):
    def respond(self, method, rpc):
        if method != self.server.pause_method:
            return super().respond(method, rpc)
        self.server.pause_method = None
        self.server.started.set()
        try:
            if self.server.release.wait(12):
                super().respond(method, rpc)
        except (BrokenPipeError, ConnectionResetError):
            pass  # Stop closed the connection before the bridge replied.
        finally:
            self.server.finished.set()


class NativeMcp(EngineFixture):
    def launch(self):
        # A session DELETE can arrive while a POST response is still held.
        self.remote = ThreadingHTTPServer(('127.0.0.1', 0), PausableRemote)
        self.remote.pause_method = None
        self.remote.calls = []
        self.remote.closed = []
        self.remote.mode = 'json'
        self.addCleanup(self.remote.server_close)
        self.addCleanup(self.remote.shutdown)
        Thread(target=self.remote.serve_forever, kwargs=dict(poll_interval=.05), daemon=True).start()
        self.url = f'http://127.0.0.1:{self.remote.server_port}/mcp'
        server = dict(tenant='default', name='docs', tools=['find'], token='fixture-token', url=self.url)
        self.env['RATCHET_MCP_SERVERS'] = json.dumps([server])
        # Exercise model-based native selection without forcing toolProtocol.
        self.db.settings = dict(provider='local', model='qwen3.5:fixture', steps='4', tools='mcp', token='')
        self.answer(action('discover', 'docs'))
        self.addCleanup(self.check_logs)
        super().launch()

    def check_logs(self):
        self.assert_private((self.root / 'engine.log').read_text())

    def assert_private(self, *values):
        payload = json.dumps(values)
        for private in ('fixture-token', 'fixture-session', self.url, 'private remote error'):
            self.assertNotIn(private, payload)

    def tearDown(self):
        super().tearDown()
        self.assert_private(self.db.records, self.db.requests)

    def wait_for_approval(self, chat):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if chat.done():
                self.fail(f'Chat finished before approval: {chat.result()}')
            approval = self.api('approval')
            if approval:
                return approval
            time.sleep(.05)
        self.fail('Timed out waiting for MCP approval')

    def start_review(self, pool, success):
        self.answer(action('invoke', 'docs/find', json.dumps(QUERY)))
        self.answer(dict(message=dict(content=ANSWER), finish_reason='stop'))
        chat = pool.submit(self.api, 'chat', id='notes', input=GOAL, access='full',
                           reject=not success, timeout=18)
        approval = self.wait_for_approval(chat)
        self.assert_private(approval)
        self.assertEqual((approval['tool'], approval['path']), ('mcp', 'docs/find'))
        self.assertEqual(json.loads(approval['input']), QUERY)
        return chat, approval

    def run_review(self, approve):
        success = approve and self.remote.mode == 'json'
        with ThreadPoolExecutor(max_workers=1) as pool:
            chat, approval = self.start_review(pool, success)
            self.assertIsNone(self.api('approval', OTHER))
            self.assertEqual(self.api('approval', OPERATOR, reject=True), 'Insufficient permissions')
            for ticket, reason in ((OTHER, 'Request already closed'), (OPERATOR, 'Insufficient permissions')):
                for op in ('approve', 'deny'):
                    self.assertEqual(self.api(op, ticket, id=approval['id'], reject=True), reason)
            self.assertEqual(self.api('approval'), approval)
            self.assertEqual([r['method'] for r, _ in self.remote.calls],
                             ['initialize', 'notifications/initialized', 'tools/list', 'tools/list'])
            self.assertEqual(len(self.db.requests), 2)
            self.api('approve' if approve else 'deny', id=approval['id'])
            result = chat.result(timeout=10)
        self.assertIsNone(self.api('approval'))
        self.assert_private(result)
        calls = [r['params'] for r, _ in self.remote.calls if r['method'] == 'tools/call']
        self.assertEqual(calls, [dict(name='find', arguments=QUERY)] if approve else [])
        if success:
            self.assertEqual(result, ANSWER)
            self.assertEqual(self.replies(), [ANSWER])
        else:
            # A third model turn could turn a rejection or an unknown outcome
            # into an apparent success or another request for approval.
            self.assertIn('outcome is unknown' if approve else 'Action rejected', result)
            self.assertEqual(len(self.db.requests), 2)
            self.assertEqual(self.replies(), [])

    def test_native_discovery_review_and_result(self):
        self.run_review(True)
        initial, discovery, completion = self.db.requests
        self.assertIn('docs', initial['messages'][0]['content'])
        tools = [t['function'] for t in initial['tools'] if t['function']['name'] == 'mcp']
        self.assertEqual(len(tools), 1)
        params = tools[0]['parameters']
        self.assertCountEqual(params['required'], ['path', 'input'])
        self.assertFalse(params['additionalProperties'])
        self.assertFalse(initial['parallel_tool_calls'])
        catalog = discovery['messages'][-1]
        self.assertEqual((catalog['role'], catalog['tool_call_id']), ('tool', 'discover'))
        self.assertIn('untrusted', catalog['content'])
        self.assertIn('"find"', catalog['content'])
        self.assertIn('inputSchema', catalog['content'])
        self.assertNotIn('blocked', catalog['content'])
        result = completion['messages'][-1]
        self.assertEqual((result['role'], result['tool_call_id']), ('tool', 'invoke'))
        self.assertIn('Found it', result['content'])

    def test_direct_catalog_is_local_and_large_model_discovery_stays_complete(self):
        self.assertIn('inputSchema', self.api('chat', input='/mcp docs', timeout=15))
        self.assertFalse(self.db.requests)
        self.remote.mode = 'large'
        self.answer(dict(message=dict(content=ANSWER), finish_reason='stop'))
        self.assertEqual(self.api('chat', input=GOAL, timeout=15), ANSWER)
        first, second = self.db.requests
        self.assertNotIn('inputSchema', str(first['messages']))
        self.assertIn('end of schema', second['messages'][-1]['content'])
        self.assertNotIn('[truncated]', second['messages'][-1]['content'])

    def test_denial_ends_turn(self):
        self.run_review(False)

    def test_unknown_outcome_ends_turn_without_retry(self):
        self.remote.mode = 'rpc-error'
        self.run_review(True)

    def test_stop_while_awaiting_approval_invalidates_the_decision(self):
        with ThreadPoolExecutor(max_workers=1) as pool:
            chat, approval = self.start_review(pool, success=False)
            discovery = list(self.remote.calls)
            self.assertTrue(self.api('stop'))
            self.assertEqual(chat.result(timeout=3), 'Stopped')
        self.assertIsNone(self.api('approval'))
        self.assertEqual(self.api('approve', id=approval['id'], reject=True), 'Request already closed')
        self.assertEqual(self.remote.calls, discovery)
        self.assertNotIn('tools/call', [r['method'] for r, _ in discovery])
        self.assertEqual(len(self.db.requests), 2)
        self.assertEqual(self.replies(), [])

    def stop_approved_session(self, method):
        with ThreadPoolExecutor(max_workers=1) as pool:
            chat, approval = self.start_review(pool, success=False)
            # Only stall the new session opened with the reviewed arguments.
            self.assertEqual(len(self.remote.closed), 1)
            self.remote.started, self.remote.release, self.remote.finished = Event(), Event(), Event()
            self.remote.pause_method = method
            try:
                self.api('approve', id=approval['id'])
                self.assertTrue(self.remote.started.wait(8))
                self.assertTrue(self.api('stop'))
                error = chat.result(timeout=3)
                self.assertFalse(self.api('state')['busy'])
                self.assertIsNone(self.api('approval'))
                rows = self.api('messages', id='notes')
                self.assertFalse(self.remote.finished.is_set())
            finally:
                self.remote.release.set()
            self.assertTrue(self.remote.finished.wait(3))

        self.assert_private(error)
        calls = [r['params'] for r, _ in self.remote.calls if r['method'] == 'tools/call']
        if method == 'tools/list':
            self.assertEqual(error, 'Stopped')
            self.assertEqual(calls, [])
        else:
            self.assertIn('outcome is unknown', error)
            self.assertEqual(calls, [dict(name='find', arguments=QUERY)])
        self.assertEqual(len(self.remote.closed), 2)
        self.assertEqual((rows[-1]['role'], rows[-1]['content']), ('error', error))
        self.assertEqual(self.api('messages', id='notes'), rows)
        self.assertNotIn('Found it', str(rows))
        self.assertEqual(self.replies(), [])
        self.assertEqual(len(self.db.requests), 2)

    def test_stop_during_approved_rediscovery_prevents_dispatch(self):
        self.stop_approved_session('tools/list')

    def test_stop_during_approved_call_keeps_outcome_unknown(self):
        self.stop_approved_session('tools/call')

    def test_read_only_request_cannot_force_discovery(self):
        error = self.api('chat', input=GOAL, access='read', reject=True, timeout=15)
        self.assert_private(error)
        self.assertEqual(len(self.db.requests), 1)
        offered = self.db.requests[0].get('tools', [])
        self.assertNotIn('mcp', [t['function']['name'] for t in offered])
        self.assertFalse(self.remote.calls)
        self.assertIsNone(self.api('approval'))


if __name__ == '__main__':
    unittest.main()
