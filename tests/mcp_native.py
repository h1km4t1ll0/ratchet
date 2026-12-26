"""Drive the compiled agent loop with structured chat-completions calls."""

import json
import subprocess
import time
import unittest

from mcp_client import McpFixture
from saved_programs import Records


GOAL = 'Look up the archive entry for café using the connected catalog.'
QUERY = {'query': 'café'}


def action(call_id, path, payload=''):
    args = json.dumps(dict(path=path, input=payload))
    call = dict(type='function', id=call_id, function=dict(name='mcp', arguments=args))
    return dict(message=dict(tool_calls=[call]), finish_reason='tool_calls')


class NativePeer(Records):
    def do_POST(self):
        if self.path != '/v1/chat/completions':
            return super().do_POST()
        self.server.requests.append(json.loads(self.rfile.read(int(self.headers['content-length']))))
        if not self.server.choices:
            self.send_error(500)
            return
        self.respond(dict(choices=[self.server.choices.pop(0)]))


class NativeMcp(McpFixture):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.db.RequestHandlerClass = NativePeer

    def setUp(self):
        super().setUp()
        # Exercise model-based native selection without forcing toolProtocol.
        self.db.settings = json.dumps(dict(json.loads(self.db.settings), model='qwen3.5:fixture'))
        self.db.choices = [
            action('discover', 'docs'),
            action('invoke', 'docs/find', json.dumps(QUERY)),
            dict(message=dict(content='The archive has the entry.'), finish_reason='stop'),
        ]

    def run_review(self, approve):
        cmd = self.request('chat', input=GOAL, access='full')
        with subprocess.Popen(cmd, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
            try:
                approval = None
                deadline = time.monotonic() + 8
                while time.monotonic() < deadline and proc.poll() is None:
                    approval = self.api('approval')
                    if approval:
                        break
                    time.sleep(.05)
                self.assertIsNotNone(approval, proc.stderr.read(240) if proc.poll() is not None else 'timeout')
                self.assertEqual((approval['tool'], approval['path']), ('mcp', 'docs/find'))
                self.assertEqual(json.loads(approval['input']), QUERY)
                self.assertEqual([r['method'] for r, _ in self.remote.calls],
                                 ['initialize', 'notifications/initialized', 'tools/list', 'tools/list'])
                self.assertEqual(len(self.db.requests), 2)
                self.api('approve' if approve else 'deny', id=approval['id'])
                stdout, stderr = proc.communicate(timeout=10)
            finally:
                if proc.poll() is None:
                    proc.kill()
        self.assertIsNone(self.api('approval'))
        self.assertNotIn(b'private remote error', stdout + stderr)
        calls = [r['params'] for r, _ in self.remote.calls if r['method'] == 'tools/call']
        self.assertEqual(calls, [dict(name='find', arguments=QUERY)] if approve else [])
        if approve and self.remote.mode == 'json':
            self.assertEqual(proc.returncode, 0, stderr[:200])
            self.assertEqual(json.loads(stdout), 'The archive has the entry.')
        else:
            # A third model turn could turn a rejection or an unknown outcome
            # into an apparent success or another request for approval.
            self.assertEqual(proc.returncode, 1)
            self.assertEqual(len(self.db.requests), 2)
            self.assertFalse(stdout)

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
        self.assertIn('inputSchema', self.api('chat', input='/mcp docs'))
        self.remote.mode = 'large'
        self.db.choices[1:] = [self.db.choices[-1]]
        self.api('chat', input=GOAL)
        first, second = self.db.requests
        self.assertNotIn('inputSchema', str(first['messages']))
        self.assertIn('end of schema', second['messages'][-1]['content'])
        self.assertNotIn('[truncated]', second['messages'][-1]['content'])

    def test_denial_ends_turn(self):
        self.run_review(False)

    def test_unknown_outcome_ends_turn_without_retry(self):
        self.remote.mode = 'rpc-error'
        self.run_review(True)

    def test_read_only_request_cannot_force_discovery(self):
        self.api('chat', input=GOAL, access='read', fail=True)
        self.assertEqual(len(self.db.requests), 1)
        offered = self.db.requests[0].get('tools', [])
        self.assertNotIn('mcp', [t['function']['name'] for t in offered])
        self.assertFalse(self.remote.calls)
        self.assertIsNone(self.api('approval'))


if __name__ == '__main__':
    unittest.main()
