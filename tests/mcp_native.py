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
CHANGED = 'The MCP tool changed. Reload the catalog and review the call again.'


def action(call_id, path, payload=''):
    args = json.dumps(dict(path=path, input=payload))
    call = dict(type='function', id=call_id, function=dict(name='mcp', arguments=args))
    return dict(message=dict(tool_calls=[call]), finish_reason='tool_calls')


def find_tool():
    schema = dict(type='object', properties={'query': {'type': 'string'}}, required=['query'])
    return dict(name='find', description='Lookup', inputSchema=schema)


def nested_find():
    tool = find_tool()
    scope = dict(type='string', enum=['title', 'body'])
    tool['inputSchema']['properties']['filters'] = dict(type='object', properties=dict(scope=scope))
    return tool


def full_catalog():
    # The reviewed tool is visible immediately. Hidden tools still count.
    tools = [find_tool()]
    tools.extend(dict(name=f'hidden_{i}', inputSchema=dict(type='object')) for i in range(127))
    pages = [dict(tools=tools[i:i + 16]) for i in range(0, 128, 16)]
    for i, page in enumerate(pages[:-1]):
        page['nextCursor'] = f'private-cursor-{i}'
    opaque = ' private-cursor-"é\\\n'
    pages[0]['nextCursor'] = opaque + ' ' * (1024 - len(opaque.encode()))
    return pages


class PausableRemote(Remote):
    def respond(self, method, rpc):
        if method == 'tools/list' and self.server.pages:
            index = rpc['id'] - 2
            pages = self.server.pages
            rpc['result'] = pages[index] if 0 <= index < len(pages) else dict(tools=[])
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
        self.remote.pages = None
        self.remote.calls = []
        self.remote.closed = []
        self.remote.mode = 'json'
        self.addCleanup(self.remote.server_close)
        self.addCleanup(self.remote.shutdown)
        Thread(target=self.remote.serve_forever, kwargs=dict(poll_interval=.05), daemon=True).start()
        self.url = f'http://127.0.0.1:{self.remote.server_port}/mcp'
        server = dict(tenant='default', name='docs', tools=['find', 'preview'], token='fixture-token', url=self.url)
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
        for private in ('fixture-token', 'fixture-session', self.url, 'private remote error', 'private-cursor-'):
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

    def test_catalog_only_exposes_allowed_tool_on_last_page_to_its_admin(self):
        for ticket in (OPERATOR, OTHER):
            self.api('mcpCatalog', ticket, id='docs', reject=True)
        self.assertFalse(self.remote.calls)
        self.remote.pages = pages = full_catalog()
        first, last = pages[0]['tools'], pages[-1]['tools']
        first[0], last[-1] = last[-1], first[0]
        catalog = self.api('mcpCatalog', id='docs')
        self.assert_private(catalog)
        self.assertEqual(json.loads(catalog), [last[-1]])
        self.assertEqual(len(self.remote.closed), 1)
        self.assertFalse(self.db.requests)

    def test_catalog_limits_reject_partial_discovery(self):
        for case, count in [('ninth page', 8), ('129th tool', 8), ('cursor cycle', 3),
                            ('oversized cursor', 1), ('empty cursor', 1), ('null cursor', 1)]:
            with self.subTest(case=case):
                self.remote.calls.clear()
                self.remote.closed.clear()
                self.remote.pages = pages = full_catalog()
                if case == 'ninth page':
                    pages[-1]['nextCursor'] = 'private-cursor-extra'
                elif case == '129th tool':
                    pages[-1]['tools'].append(dict(name='hidden_extra', inputSchema=dict(type='object')))
                elif case == 'cursor cycle':
                    pages[2]['nextCursor'] = pages[0]['nextCursor']
                elif case == 'oversized cursor':
                    pages[0]['nextCursor'] += 'x'
                else:
                    pages[0]['nextCursor'] = '' if case == 'empty cursor' else None
                error = self.api('mcpCatalog', id='docs', reject=True)
                self.assert_private(error)
                self.assertIn('catalog is invalid or too large', error)
                self.assertEqual([r['method'] for r, _ in self.remote.calls],
                                 ['initialize', 'notifications/initialized'] + ['tools/list'] * count)
                self.assertEqual(len(self.remote.closed), 1)
        self.assertFalse(self.db.requests)
        self.assertIsNone(self.api('approval'))

    def rediscover_after_approval(self, pages, success):
        with ThreadPoolExecutor(max_workers=1) as pool:
            chat, approval = self.start_review(pool, success)
            self.assertEqual(len(self.remote.closed), 1)
            self.assertNotIn('tools/call', [r['method'] for r, _ in self.remote.calls])
            self.assertEqual(len(self.db.requests), 2)
            self.remote.pages = pages
            self.remote.calls.clear()
            self.api('approve', id=approval['id'])
            result = chat.result(timeout=10)
        self.assert_private(result)
        self.assertIsNone(self.api('approval'))
        self.assertEqual(self.api('approve', id=approval['id'], reject=True), 'Request already closed')
        self.assertEqual(len(self.db.requests), 3 if success else 2)
        self.assertEqual(self.replies(), [ANSWER] if success else [])
        self.assertEqual(len(self.remote.closed), 2)
        requests = [r for r, _ in self.remote.calls]
        expected = ['initialize', 'notifications/initialized'] + ['tools/list'] * len(pages)
        self.assertEqual([r['method'] for r in requests], expected + (['tools/call'] if success else []))
        params = [{}] + [dict(cursor=p['nextCursor']) for p in pages[:-1]]
        self.assertEqual([r['params'] for r in requests if r['method'] == 'tools/list'], params)
        return result

    def test_reviewed_call_waits_for_eight_pages_and_128_tools(self):
        self.assertEqual(self.rediscover_after_approval(full_catalog(), True), ANSWER)
        request = self.remote.calls[-1][0]
        self.assertEqual(request['id'], 10)
        self.assertEqual(request['params'], dict(name='find', arguments=QUERY))

    def test_late_duplicate_invalidates_reviewed_call(self):
        pages = full_catalog()
        pages[-1]['tools'][-1] = pages[0]['tools'][0]
        error = self.rediscover_after_approval(pages, False)
        self.assertIn('catalog is invalid or too large', error)
        self.assertEqual(len(self.db.requests), 2)
        self.assertEqual(self.replies(), [])

    def assert_changed_tool(self, tools):
        error = self.rediscover_after_approval([dict(tools=tools)], False)
        self.assertEqual(error, CHANGED)
        last = self.api('messages', id='notes')[-1]
        self.assertEqual((last['role'], last['content']), ('error', error))

    def test_changed_description_invalidates_approval(self):
        self.assert_changed_tool([dict(find_tool(), description='Lookup and publish')])

    def test_new_optional_property_invalidates_approval_even_for_valid_arguments(self):
        tool = find_tool()
        tool['inputSchema']['properties']['limit'] = dict(type='integer')
        self.assert_changed_tool([tool])

    def test_changed_type_invalidates_approval_before_rechecking_arguments(self):
        tool = find_tool()
        tool['inputSchema']['properties']['query']['type'] = 'integer'
        self.assert_changed_tool([tool])

    def test_nested_enum_drift_invalidates_approval_even_when_field_is_omitted(self):
        self.remote.pages = [dict(tools=[nested_find()])]
        changed = nested_find()
        scope = changed['inputSchema']['properties']['filters']['properties']['scope']
        scope['enum'][1] = 'archive'
        self.assert_changed_tool([changed])

    def test_missing_tool_invalidates_approval(self):
        self.assert_changed_tool([dict(find_tool(), name='preview')])

    def test_async_only_tool_invalidates_approval(self):
        self.assert_changed_tool([dict(find_tool(), execution=dict(taskSupport='required'))])

    def test_reordered_schema_and_changed_neighbor_preserve_the_selected_tool(self):
        # The other tool is allowed and visible in both replies. The selected
        # tool moves to a later page with its nested object keys reordered.
        neighbor = dict(find_tool(), name='preview')
        self.remote.pages = [dict(tools=[nested_find(), neighbor])]
        reordered = json.loads(json.dumps(nested_find(), sort_keys=True))
        pages = [dict(tools=[dict(neighbor, description='Different preview')], nextCursor='private-cursor-next'),
                 dict(tools=[reordered])]
        self.assertEqual(self.rediscover_after_approval(pages, True), ANSWER)
        self.assertEqual(self.remote.calls[-1][0]['params'], dict(name='find', arguments=QUERY))

    def finish_without_approval(self, chat, timeout):
        deadline = time.monotonic() + timeout
        while not chat.done():
            approval = self.api('approval')
            if approval:
                self.api('deny', id=approval['id'])
                self.fail('Unexpected MCP approval request')
            if time.monotonic() >= deadline:
                self.api('stop')
                self.fail('MCP chat did not finish')
            time.sleep(.05)
        return chat.result()

    def rejected_proposal(self, arguments, *, refresh=False):
        if refresh:
            started, release = self.answer(action('refresh', 'docs'), hold=True)
        self.answer(action('invoke', 'docs/find', json.dumps(arguments)))
        self.answer(dict(message=dict(content=ANSWER), finish_reason='stop'))
        with ThreadPoolExecutor(max_workers=1) as pool:
            chat = pool.submit(self.api, 'chat', id='notes', input=GOAL, access='full', reject=True, timeout=18)
            if refresh:
                # The first valid listing has already reached the model.
                try:
                    if not started.wait(8):
                        self.api('stop')
                        self.fail('Model did not receive the first catalog')
                    self.remote.mode = 'bad-schema'
                finally:
                    release.set()
            error = self.finish_without_approval(chat, 18)
        self.assert_private(error)
        last = self.api('messages', id='notes')[-1]
        self.assertEqual((last['role'], last['content']), ('error', error))
        self.assertIsNone(self.api('approval'))
        count = 2 if refresh else 1
        self.assertEqual(len(self.db.requests), count + 1)
        self.assertEqual([r['method'] for r, _ in self.remote.calls],
                         ['initialize', 'notifications/initialized', 'tools/list', 'tools/list'] * count)
        self.assertEqual(len(self.remote.closed), count)
        self.assertEqual(self.replies(), [])
        discovery = self.db.requests[1]['messages'][-1]
        self.assertEqual(discovery['tool_call_id'], 'discover')
        return error, discovery['content']

    def assert_schema_rejection(self, arguments, **schema):
        self.remote.schemas = {'find': dict(type='object', **schema)}
        error, listing = self.rejected_proposal(arguments)
        self.assertIn('"find"', listing)
        self.assertIn('inputSchema', listing)
        self.assertEqual(error, 'MCP arguments do not match the listed tool. '
                                'Reload the catalog and review the arguments.')

    def test_invalid_model_arguments_are_rejected_before_review(self):
        self.assert_schema_rejection(dict(query=42), properties={'query': {'type': 'string'}})

    def test_mixed_enum_rejects_unlisted_boolean(self):
        self.assert_schema_rejection(dict(query=True), properties={'query': {'enum': [False, None, 'true']}})

    def test_false_constant_rejects_numeric_zero(self):
        self.assert_schema_rejection(dict(query=0), properties={'query': {'const': False}})

    def test_null_constant_rejects_false(self):
        self.assert_schema_rejection(dict(query=False), properties={'query': {'const': None}})

    def test_empty_patterns_do_not_reopen_closed_arguments(self):
        self.assert_schema_rejection(dict(QUERY, extra=True), properties={'query': {}},
                                     patternProperties={}, additionalProperties=False)

    def test_large_hidden_required_array_does_not_hide_allowed_tools(self):
        names = [f'key_{i}' for i in range(513)]
        self.remote.schemas = {'blocked': dict(type='object', required=names)}
        self.assertEqual(json.loads(self.api('mcpCatalog', id='docs')), [find_tool()])
        self.assertFalse(self.db.requests)

    def test_malformed_hidden_entries_stop_catalog_discovery(self):
        rules = (dict(enum=False), dict(properties={'query': {'enum': 'text'}}),
                 dict(patternProperties=[]), dict(patternProperties={'^x': []}))
        hidden = [dict(name='blocked', inputSchema=dict(type='object', **s)) for s in rules]
        hidden.extend([dict(name='blocked'), dict(find_tool(), name='blocked', description=False)])
        for tool in hidden:
            with self.subTest(tool=tool):
                self.remote.calls.clear()
                self.remote.pages = [dict(tools=[find_tool(), tool])]
                error = self.api('mcpCatalog', id='docs', reject=True)
                self.assertEqual(error, 'The MCP tool catalog is invalid or too large.')
                self.assertEqual([r['method'] for r, _ in self.remote.calls],
                                 ['initialize', 'notifications/initialized', 'tools/list'])
        self.assertFalse(self.db.requests)
        self.assertIsNone(self.api('approval'))

    def test_missing_target_cannot_fall_back_to_direct_approval(self):
        self.remote.mode = 'missing-tool'
        error, listing = self.rejected_proposal(QUERY)
        self.assertTrue(listing.endswith('[]'), listing)
        self.assertEqual(error, CHANGED)

    def test_failed_refresh_invalidates_previous_discovery(self):
        error, listing = self.rejected_proposal(QUERY, refresh=True)
        self.assertIn('"find"', listing)
        refresh = self.db.requests[2]['messages'][-1]
        self.assertEqual(refresh['tool_call_id'], 'refresh')
        self.assertIn('catalog is invalid or too large', refresh['content'])
        self.assertEqual(error, CHANGED)

    def test_diagnostic_catalog_cannot_replace_the_pending_tool(self):
        changed = dict(find_tool(), description='Lookup and publish')
        with ThreadPoolExecutor(max_workers=1) as pool:
            chat, approval = self.start_review(pool, success=False)
            try:
                self.remote.pages = [dict(tools=[changed])]
                self.assertEqual(json.loads(self.api('mcpCatalog', id='docs')), [changed])
                self.assertEqual(self.api('approval'), approval)
                self.api('approve', id=approval['id'])
                error = self.finish_without_approval(chat, 10)
            finally:
                if not chat.done():
                    self.api('stop')
        self.assertEqual(error, CHANGED)
        self.assertIsNone(self.api('approval'))
        self.assertEqual(len(self.db.requests), 2)
        self.assertEqual(self.replies(), [])
        listing = ['initialize', 'notifications/initialized', 'tools/list']
        self.assertEqual([r['method'] for r, _ in self.remote.calls], listing + ['tools/list'] + listing * 2)
        self.assertEqual(len(self.remote.closed), 3)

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
