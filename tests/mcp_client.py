"""Run the compiled Hex client against an isolated Streamable HTTP peer."""

import json
import os
import subprocess
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

from saved_programs import Records


def tool_result(mode):
    result = dict(content=[dict(type='text', text='Found it')], isError=False)
    if mode == 'error':
        return dict(content=[dict(type='text', text='private remote error')], isError=True)
    if mode == 'text-blocks':
        return dict(content=[dict(type='text', text=text) for text in ('', 'First', '', '雪')])
    if mode == 'missing-content':
        return dict(structuredContent=dict(id=42))
    if mode == 'missing-text':
        return dict(content=[dict(type='text')], structuredContent=dict(id=42))
    # A valid fallback cannot rescue invalid primary content.
    if mode in ('both', 'structured', 'blank-text', 'mixed-media', 'nul-text', 'oversized-text'):
        result['structuredContent'] = dict(id=9007199254740993)
    if mode == 'structured':
        result['content'] = []
    elif mode == 'blank-text':
        result['content'][0]['text'] = ' \n\t'
    elif mode == 'bad-structured':
        result['structuredContent'] = []
    elif mode == 'mixed-media':
        result['content'].append(dict(type='image', mimeType='image/png', data='AA=='))
    elif mode == 'nul-text':
        result['content'][0]['text'] = 'prefix\0suffix'
    elif mode == 'oversized-text':
        result['content'][0]['text'] = '\u3000' * 10923  # Whitespace, 32 KiB + 1 in UTF-8.
    elif mode == 'oversized-structured':
        return dict(content=[], structuredContent=dict(note='x' * 32768))
    return result


class Remote(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_DELETE(self):
        self.server.closed.append({key.lower(): val for key, val in self.headers.items()})
        self.send_response(204)
        self.end_headers()

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers['content-length'])))
        method = req['method']
        self.server.calls.append((req, dict(self.headers)))
        mode = self.server.mode
        reject = getattr(self.server, 'reject', None)
        if reject and method == reject[0]:
            body = b'private remote error'
            self.send_response(reject[1], 'private remote status')
            self.send_header('WWW-Authenticate', 'Bearer realm="private remote challenge"')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if method == 'notifications/initialized':
            self.send_response(200 if mode == 'bad-notification' else 202)
            self.end_headers()
            return
        if method == 'initialize':
            result = dict(protocolVersion=req['params']['protocolVersion'], capabilities={'tools': {}},
                          serverInfo=dict(name='fixture', version='1.0'))
            if mode == 'unsupported':
                result['protocolVersion'] = '1900-01-01'
            elif mode == 'prior-version':
                result['protocolVersion'] = '2025-06-18'
            elif mode == 'no-tools':
                result['capabilities'] = {}
        elif method == 'tools/list':
            schema = dict(type='object', properties={'query': {'type': 'string'}}, required=['query'])
            tool = dict(name='find', description='Lookup', inputSchema=schema)
            result = dict(tools=[dict(tool, name='blocked')])
            if mode == 'mixed':
                result['tools'][0]['execution'] = dict(taskSupport='required')
            if 'cursor' in req.get('params', {}):
                result = dict(tools=[tool])
                if mode == 'bad-schema':
                    schema['type'] = 'array'
                elif mode == 'bad-required':
                    schema['required'] = [False]
                elif mode == 'duplicate-name':
                    result['tools'].append(dict(tool, name='blocked'))
                elif mode == 'missing-tool':
                    result['tools'] = []
                elif mode == 'async-only':
                    tool['execution'] = dict(taskSupport='required')
                elif mode == 'large':
                    schema['description'] = 'x' * 9000 + 'end of schema'
                elif mode == 'chunked':
                    tool['description'] = 'Look up a café'
            elif mode == 'large-hidden':
                schema['description'] = 'x' * (72 * 1024)
            elif mode == 'bad-hidden-schema':
                schema['properties'] = []
            overrides = getattr(self.server, 'schemas', {})
            for listed in result['tools']:
                if listed['name'] in overrides:
                    listed['inputSchema'] = overrides[listed['name']]
            if 'cursor' not in req.get('params', {}) or mode == 'loop':
                result['nextCursor'] = 'another'
        elif method == 'tools/call':
            result = tool_result(mode)
        else:
            self.send_error(400)
            return
        rpc = dict(jsonrpc='2.0', id=req['id'], result=result)
        if method == 'tools/list':
            if mode == 'wrong-id':
                rpc['id'] += 1
            elif mode == 'string-id':
                rpc['id'] = str(req['id'])
            elif mode == 'wrong-rpc':
                rpc['jsonrpc'] = '1.0'
            elif mode == 'sse-method':
                # Matching ID and result, but a response cannot also be a request.
                rpc['method'] = 'ping'
        if method == 'tools/call' and mode == 'rpc-error':
            rpc = dict(jsonrpc='2.0', id=req['id'], error=dict(code=-32602, message='private remote error'))
        self.respond(method, rpc)

    def respond(self, method, rpc):
        mode = self.server.mode
        body = json.dumps(rpc, ensure_ascii=False)
        chunked = mode == 'chunked' or (mode == 'truncated' and method == 'tools/list')
        events = chunked or mode in ('sse', 'double-event') or mode.startswith('sse-')
        if events:
            event = 'event: message\r\ndata: ' + body.replace(', ', ',\r\ndata: ', 1) + '\r\n\r\n'
            body = ': keepalive\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\r\n\r\n'
            body += event
            if mode == 'sse-bom':
                body = '\ufeff' + body
            elif mode == 'sse-prime':
                body = 'id: stream-1\ndata:\n\n' + body
            elif mode == 'sse-cr':
                body = body.replace('\r\n', '\r')
            elif mode == 'sse-mixed':
                body = body.replace('message\r\n', 'message\r').replace('\r\n\r\n', '\n\r')
            elif method == 'tools/list':
                if mode == 'double-event':
                    body += event
                elif mode == 'sse-partial':
                    body += event[:-2]  # No blank line terminates the second response.
                elif mode == 'sse-request':
                    body += 'data: {"jsonrpc":"2.0","id":9,"method":"ping"}\n\n'
        payload = body.encode()
        if chunked:
            self.protocol_version = 'HTTP/1.1'
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream' if events else 'application/json')
        if method == 'initialize' and mode != 'stateless':
            self.send_header('Mcp-Session-Id', 'fixture-session')
        elif (method, mode) in (('tools/list', 'changed-session'), ('tools/call', 'changed-after-call')):
            self.send_header('Mcp-Session-Id', 'replacement-session')
        if chunked:
            self.send_header('Transfer-Encoding', 'chunked')
        else:
            self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        if not chunked:
            self.wfile.write(payload)
            return
        # Split an SSE field across chunks and the UTF-8 code point across two chunks.
        split = payload.index('é'.encode()) + 1 if 'é'.encode() in payload else 30
        for part in (payload[:5], payload[5:split], payload[split:]):
            self.wfile.write(f'{len(part):x}\r\n'.encode() + part + b'\r\n')
        if mode != 'truncated':
            self.wfile.write(b'0\r\n\r\n')


class McpFixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = HTTPServer(('127.0.0.1', 0), Records)
        cls.remote = HTTPServer(('127.0.0.1', 0), Remote)
        for peer in (cls.db, cls.remote):
            cls.addClassCleanup(peer.server_close)
            cls.addClassCleanup(peer.shutdown)
            Thread(target=peer.serve_forever, daemon=True).start()

    def setUp(self):
        self.db.records = {}
        self.db.requests = []
        self.remote.calls = []
        self.remote.closed = []
        self.remote.mode = 'json'
        self.remote.reject = None
        self.remote.schemas = {}
        self.db.settings = json.dumps(dict(provider='local', model='fixture', steps='4', tools='mcp', token=''))
        self.server = dict(tenant='default', name='docs', tools=['find'], token='fixture-token',
                           url=f'http://127.0.0.1:{self.remote.server_port}/mcp')
        self.env = dict(os.environ, RATCHET_MCP_SERVERS=json.dumps([self.server]),
                        RATCHET_DB_URL=f'http://127.0.0.1:{self.db.server_port}/rpc',
                        RATCHET_URL=f'http://127.0.0.1:{self.db.server_port}/v1/chat/completions')

    def request(self, op, **args):
        return ['/engine', 'api', json.dumps(dict(op=op, **args))]

    def api(self, op, fail=False, **args):
        res = subprocess.run(self.request(op, **args), env=self.env, capture_output=True, timeout=15)
        self.assertEqual(res.returncode, 1 if fail else 0, (op, res.stderr[:200]))
        return res.stderr.decode() if fail else json.loads(res.stdout)

    def tearDown(self):
        payload = json.dumps([self.db.records, self.db.requests])
        self.assert_private(payload)

    def assert_private(self, payload):
        for private in ('fixture-token', 'fixture-session', 'replacement-session', self.server['url'], 'private remote'):
            self.assertNotIn(private, payload)


class McpChat(McpFixture):
    def test_admin_can_inspect_only_a_configured_catalog_without_posting_in_chat(self):
        self.api('mcpCatalog', id='absent', fail=True)
        self.api('mcpCatalog', id='docs', path='find', fail=True)
        self.api('mcpCatalog', id='docs', input='{}', fail=True)
        self.assertFalse(self.remote.calls)
        before = list(self.db.records)
        self.remote.mode = 'sse'
        tools = json.loads(self.api('mcpCatalog', id='docs'))
        self.assertEqual([item['name'] for item in tools], ['find'])
        self.assertEqual([req['method'] for req, _ in self.remote.calls],
                         ['initialize', 'notifications/initialized', 'tools/list', 'tools/list'])
        self.assertEqual(list(self.db.records), before)
        self.db.settings = ''
        self.api('mcpCatalog', id='docs', fail=True)
        self.assertEqual(len(self.remote.calls), 4)

    def test_discovery_is_explicit_filtered_and_tenant_scoped(self):
        names = self.api('chat', input='/mcp')
        self.assertIn('docs', names)
        self.assertFalse(self.remote.calls)
        modes = ('json', 'sse', 'chunked', 'sse-bom', 'sse-prime', 'sse-cr', 'sse-mixed')
        for mode in modes:
            self.remote.mode = mode
            found = json.loads(self.api('chat', input='/mcp docs'))
            self.assertEqual([item['name'] for item in found], ['find'])
            self.assertEqual(found[0]['inputSchema']['required'], ['query'])
            if mode == 'chunked':
                self.assertEqual(found[0]['description'], 'Look up a café')
        self.assertEqual([req['method'] for req, _ in self.remote.calls],
                         ['initialize', 'notifications/initialized', 'tools/list', 'tools/list'] * len(modes))
        self.assertEqual([req.get('id') for req, _ in self.remote.calls], [1, None, 2, 3] * len(modes))
        for req, raw in self.remote.calls:
            headers = {key.lower(): value for key, value in raw.items()}
            self.assertEqual(headers['authorization'], 'Bearer fixture-token')
            self.assertIn('text/event-stream', headers['accept'])
            self.assertEqual(req['jsonrpc'], '2.0')
            if req['method'] == 'initialize':
                self.assertNotIn('mcp-session-id', headers)
            else:
                self.assertEqual(headers['mcp-session-id'], 'fixture-session')
                self.assertEqual(headers['mcp-protocol-version'], '2025-11-25')
            if req['method'] == 'notifications/initialized':
                self.assertNotIn('id', req)
            if req.get('id') == 3:
                self.assertEqual(req['params'], dict(cursor='another'))
        self.assertEqual(len(self.remote.closed), len(modes))
        for headers in self.remote.closed:
            self.assertEqual(headers['mcp-session-id'], 'fixture-session')
            self.assertEqual(headers['mcp-protocol-version'], '2025-11-25')
        self.assertFalse(self.db.requests)

    def test_hidden_schema_does_not_consume_the_catalog_limit(self):
        self.remote.mode = 'large-hidden'
        found = json.loads(self.api('chat', input='/mcp docs'))
        schema = dict(type='object', properties={'query': {'type': 'string'}}, required=['query'])
        self.assertEqual(found, [dict(name='find', description='Lookup', inputSchema=schema)])
        self.assertEqual([req['params'] for req, _ in self.remote.calls if req['method'] == 'tools/list'],
                         [{}, dict(cursor='another')])
        self.remote.calls.clear()
        self.invoke(True)

    def test_oversized_allowed_catalog_is_rejected(self):
        self.remote.mode = 'large-hidden'
        self.env['RATCHET_MCP_SERVERS'] = json.dumps([dict(self.server, tools=['blocked', 'find'])])
        error = self.api('chat', input='/mcp docs', fail=True)
        self.assertIn('catalog is invalid or too large', error)
        self.remote.calls.clear()
        self.invoke(True, failed=True, dispatched=False)

    def test_negotiated_version_and_session_lifetime(self):
        self.remote.mode = 'stateless'
        self.api('chat', input='/mcp docs')
        for _, raw in self.remote.calls:
            self.assertNotIn('mcp-session-id', [key.lower() for key in raw])
        self.assertFalse(self.remote.closed)
        self.remote.calls = []
        self.remote.mode = 'prior-version'
        self.api('chat', input='/mcp docs')
        for _, raw in self.remote.calls[1:]:
            headers = {key.lower(): val for key, val in raw.items()}
            self.assertEqual(headers['mcp-protocol-version'], '2025-06-18')
        self.assertEqual(self.remote.closed[0]['mcp-protocol-version'], '2025-06-18')

    def test_http_diagnostics_stop_at_the_failing_phase(self):
        phases = ['initialize', 'notifications/initialized', 'tools/list']
        expired = 'The MCP session expired (HTTP 404).'
        rejected = 'The MCP bridge rejected the request.'
        cases = [
            ('json', 'initialize', 401, 'The MCP bridge requires authentication (HTTP 401).'),
            ('json', 'notifications/initialized', 403, 'The MCP bridge denied access (HTTP 403).'),
            ('json', 'tools/list', 429, 'The MCP bridge rate limit was reached (HTTP 429).'),
            ('json', 'initialize', 404, rejected),
            ('stateless', 'tools/list', 404, rejected),
            ('json', 'notifications/initialized', 404, expired),
            ('json', 'tools/list', 404, expired),
        ]
        for mode, phase, code, message in cases:
            with self.subTest(mode=mode, phase=phase, code=code):
                self.remote.mode = mode
                self.remote.reject = (phase, code)
                self.remote.calls.clear()
                self.remote.closed.clear()
                error = self.api('mcpCatalog', id='docs', fail=True)
                self.assertEqual(error.strip(), message)
                self.assert_private(error)
                self.assertEqual([r['method'] for r, _ in self.remote.calls], phases[:phases.index(phase) + 1])
                cleanup = [] if phase == 'initialize' or code == 404 else ['fixture-session']
                self.assertEqual([h.get('mcp-session-id') for h in self.remote.closed], cleanup)

    def test_negotiation_failure_stops_before_discovery(self):
        for mode in ('unsupported', 'no-tools', 'bad-notification'):
            with self.subTest(mode=mode):
                self.remote.mode = mode
                self.remote.calls = []
                self.api('chat', input='/mcp docs', fail=True)
                expected = ['initialize']
                if mode == 'bad-notification':
                    expected.append('notifications/initialized')
                self.assertEqual([r['method'] for r, _ in self.remote.calls], expected)

    def test_denials_precede_network_and_approval(self):
        for command in ('/mcp docs/blocked {}', '/mcp docs/find []', '/mcp docs/find {"x":1,"x":2}',
                        '/mcp other', '/mcp http://example.invalid:80/mcp'):
            self.api('chat', input=command, fail=True)
        self.api('chat', input='/mcp docs', access='read', fail=True)
        self.env['RATCHET_TENANT'] = 'east'
        self.api('chat', input='/mcp docs', fail=True)
        self.env['RATCHET_TENANT'] = 'default'
        self.env['RATCHET_MCP_SERVERS'] = json.dumps([self.server, self.server])
        self.api('chat', input='/mcp docs', fail=True)
        self.env['RATCHET_MCP_SERVERS'] = json.dumps([self.server])
        self.db.settings = ''
        self.api('chat', input='/mcp docs', fail=True)
        self.assertIsNone(self.api('approval'))
        self.assertFalse(self.remote.calls)

    def test_bad_reply_cannot_expose_an_untrusted_catalog(self):
        for mode in ('wrong-id', 'string-id', 'wrong-rpc', 'loop', 'bad-schema', 'bad-required',
                     'bad-hidden-schema', 'duplicate-name', 'double-event', 'sse-partial', 'sse-request', 'sse-method',
                     'truncated', 'changed-session'):
            with self.subTest(mode=mode):
                self.remote.mode = mode
                self.remote.calls = []
                self.remote.closed.clear()
                error = self.api('chat', input='/mcp docs', fail=True)
                self.assert_private(error)
                if mode == 'changed-session':
                    self.assertIn('The MCP bridge changed the session ID.', error)
                    self.assertEqual([h.get('mcp-session-id') for h in self.remote.closed], ['fixture-session'])
                self.assertEqual(self.remote.calls[-1][0]['method'], 'tools/list')
                self.assertNotIn('tools/call', [r['method'] for r, _ in self.remote.calls])

    def invoke(self, allow, failed=False, dispatched=None, expected='Found it'):
        args = '{"query":"hello", "ids":[1,true,null]}'
        cmd = self.request('chat', input='/mcp docs/find ' + args, access='full')
        with subprocess.Popen(cmd, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
            try:
                until = time.monotonic() + 6
                approval = None
                while time.monotonic() < until and proc.poll() is None:
                    approval = self.api('approval')
                    if approval:
                        break
                    time.sleep(.05)
                self.assertIsNotNone(approval)
                self.assertEqual(approval['tool'], 'mcp')
                self.assertEqual(approval['path'], 'docs/find')
                self.assertEqual(json.loads(approval['input']), json.loads(args))
                self.assertFalse(self.remote.calls)
                self.api('approve' if allow else 'deny', id=approval['id'])
                stdout, stderr = proc.communicate(timeout=10)
                self.assertEqual(proc.returncode, 0 if allow and not failed else 1, stderr[:160])
                self.assert_private((stdout + stderr).decode())
                if allow and not failed:
                    self.assertEqual(json.loads(stdout), expected)
            finally:
                if proc.poll() is None:
                    proc.kill()
        calls = [r for r, _ in self.remote.calls if r['method'] == 'tools/call']
        self.assertEqual(len(calls), int(allow if dispatched is None else dispatched))
        if calls:
            self.assertEqual(calls[0]['id'], 4)
            self.assertEqual(calls[0]['params'], dict(name='find', arguments=json.loads(args)))
        self.assertIsNone(self.api('approval'))
        return stderr.decode()

    def test_approval_is_one_shot_even_in_full_mode(self):
        self.invoke(False)
        self.invoke(True)

    def test_direct_call_checks_the_catalog_after_approval(self):
        invalid = 'The MCP tool catalog is invalid or too large.'
        mismatch = 'MCP arguments do not match the listed tool. Reload the catalog and review the arguments.'
        cases = [
            ('blocked', dict(properties={'query': {}}, required=['query', 'query']), invalid),
            ('blocked', dict(properties={'query': []}), invalid),
            ('find', dict(properties={'missing': {}}, required=['missing']), mismatch),
            ('find', dict(properties={'query': {'type': 'integer'}}), mismatch),
            ('find', dict(properties={'query': {}}, additionalProperties=False), mismatch),
            ('find', dict(properties={'query': False}), mismatch),
            ('find', dict(properties={'query': {'type': 'string', 'enum': ['Hello']}}), mismatch),
            ('find', dict(properties={'query': {'type': ['string', 'null']}}), None),
            ('find', {}, None),
        ]
        for name, schema, reason in cases:
            with self.subTest(name=name, schema=schema):
                self.remote.schemas = {name: dict(type='object', **schema)}
                self.remote.calls.clear()
                if reason:
                    error = self.invoke(True, failed=True, dispatched=False)
                    self.assertEqual(error.strip(), reason)
                    self.assertEqual(self.remote.calls[-1][0]['method'], 'tools/list')
                else:
                    self.invoke(True)

    def test_expired_session_after_dispatch_is_unknown_and_never_replayed(self):
        self.remote.reject = ('tools/call', 404)
        error = self.invoke(True, failed=True)
        self.assertIn('MCP tool outcome is unknown. Check the bridge before retrying.', error)
        self.assertNotIn('session expired', error)
        self.assertEqual([r['method'] for r, _ in self.remote.calls],
                         ['initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'tools/call'])
        self.assertFalse(self.remote.closed)

    def test_replacement_session_after_dispatch_is_never_used(self):
        self.remote.mode = 'changed-after-call'
        error = self.invoke(True, failed=True)
        self.assertIn('outcome is unknown', error)
        self.assertEqual(len(self.remote.calls), 5)
        self.assertEqual([h.get('mcp-session-id') for h in self.remote.closed], ['fixture-session'])

    def test_text_block_boundaries_are_preserved(self):
        self.remote.mode = 'text-blocks'
        self.invoke(True, expected='\nFirst\n\n雪')

    def test_text_takes_precedence_over_structured_fallback(self):
        for mode in ('both', 'structured', 'blank-text'):
            with self.subTest(mode=mode):
                self.remote.mode = mode
                self.remote.calls.clear()
                self.invoke(True, expected='Found it' if mode == 'both' else '{"id":9007199254740993}')

    def test_failed_call_is_not_replayed(self):
        cases = {
            'error': 'tool reported an error',
            'rpc-error': 'tool outcome is unknown',
            'bad-structured': 'Invalid MCP response',
            'missing-content': 'Invalid MCP response',
            'missing-text': 'Invalid MCP response',
            'mixed-media': 'unsupported content',
            'nul-text': 'empty, invalid or oversized text',
            'oversized-text': 'empty, invalid or oversized text',
            'oversized-structured': 'empty, invalid or oversized text',
        }
        for mode, reason in cases.items():
            with self.subTest(mode=mode):
                self.remote.mode = mode
                self.remote.calls = []
                self.assertIn(reason, self.invoke(True, failed=True))

    def test_approval_cannot_call_a_tool_removed_from_the_catalog(self):
        self.remote.mode = 'missing-tool'
        self.invoke(True, failed=True, dispatched=False)

    def test_async_only_tools_do_not_hide_supported_neighbors(self):
        self.remote.mode = 'mixed'
        self.assertEqual([x['name'] for x in json.loads(self.api('chat', input='/mcp docs'))], ['find'])
        self.remote.mode = 'async-only'
        self.assertEqual(json.loads(self.api('chat', input='/mcp docs')), [])
        self.remote.calls.clear()
        self.invoke(True, failed=True, dispatched=False)
        self.assertEqual(self.remote.calls[-1][0]['method'], 'tools/list')


if __name__ == '__main__':
    unittest.main()
