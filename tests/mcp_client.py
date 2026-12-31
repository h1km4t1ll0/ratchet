"""Run the compiled Hex client against an isolated Streamable HTTP peer."""

import json
import os
import subprocess
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

from saved_programs import Records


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
            if 'cursor' not in req.get('params', {}) or mode == 'loop':
                result['nextCursor'] = 'another'
        elif method == 'tools/call':
            result = dict(content=[dict(type='text', text='Found it')], isError=False)
            if mode == 'error':
                result = dict(content=[dict(type='text', text='private remote error')], isError=True)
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
        if method == 'tools/call' and mode == 'rpc-error':
            rpc = dict(jsonrpc='2.0', id=req['id'], error=dict(code=-32602, message='private remote error'))
        self.respond(method, rpc)

    def respond(self, method, rpc):
        mode = self.server.mode
        body = json.dumps(rpc, ensure_ascii=False)
        chunked = mode == 'chunked' or (mode == 'truncated' and method == 'tools/list')
        events = chunked or mode in ('sse', 'double-event')
        if events:
            event = 'event: message\r\ndata: ' + body.replace(', ', ',\r\ndata: ', 1) + '\r\n\r\n'
            body = ': keepalive\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\r\n\r\n'
            body += event * (2 if mode == 'double-event' and method == 'tools/list' else 1)
        payload = body.encode()
        if chunked:
            self.protocol_version = 'HTTP/1.1'
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream' if events else 'application/json')
        if method == 'initialize' and mode != 'stateless':
            self.send_header('Mcp-Session-Id', 'fixture-session')
        elif method == 'tools/list' and mode == 'changed-session':
            self.send_header('Mcp-Session-Id', 'replacement')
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
        for private in ('fixture-token', 'fixture-session', self.server['url'], 'private remote error'):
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
        for mode in ('json', 'sse', 'chunked'):
            self.remote.mode = mode
            found = json.loads(self.api('chat', input='/mcp docs'))
            self.assertEqual([item['name'] for item in found], ['find'])
            self.assertEqual(found[0]['inputSchema']['required'], ['query'])
            if mode == 'chunked':
                self.assertEqual(found[0]['description'], 'Look up a café')
        self.assertEqual([req['method'] for req, _ in self.remote.calls],
                         ['initialize', 'notifications/initialized', 'tools/list', 'tools/list'] * 3)
        self.assertEqual([req.get('id') for req, _ in self.remote.calls], [1, None, 2, 3] * 3)
        for req, raw in self.remote.calls:
            headers = {key.lower(): value for key, value in raw.items()}
            self.assertEqual(headers['authorization'], 'Bearer fixture-token')
            self.assertIn('text/event-stream', headers['accept'])
            self.assertEqual(req['jsonrpc'], '2.0')
            if req['method'] != 'initialize':
                self.assertEqual(headers['mcp-session-id'], 'fixture-session')
                self.assertEqual(headers['mcp-protocol-version'], '2025-11-25')
            if req['method'] == 'notifications/initialized':
                self.assertNotIn('id', req)
            if req.get('id') == 3:
                self.assertEqual(req['params'], dict(cursor='another'))
        self.assertEqual(len(self.remote.closed), 3)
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
                     'bad-hidden-schema', 'duplicate-name', 'double-event', 'truncated', 'changed-session'):
            with self.subTest(mode=mode):
                self.remote.mode = mode
                self.remote.calls = []
                error = self.api('chat', input='/mcp docs', fail=True)
                self.assertNotIn('fixture-session', error)
                self.assertNotIn('fixture-token', error)
                self.assertNotIn(self.server['url'], error)
                self.assertEqual(self.remote.calls[-1][0]['method'], 'tools/list')
                self.assertNotIn('tools/call', [r['method'] for r, _ in self.remote.calls])

    def invoke(self, allow, failed=False, dispatched=None):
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
                self.assertNotIn(b'private remote error', stdout + stderr)
                if allow and not failed:
                    self.assertEqual(json.loads(stdout), 'Found it')
            finally:
                if proc.poll() is None:
                    proc.kill()
        calls = [r for r, _ in self.remote.calls if r['method'] == 'tools/call']
        self.assertEqual(len(calls), int(allow if dispatched is None else dispatched))
        if calls:
            self.assertEqual(calls[0]['id'], 4)
            self.assertEqual(calls[0]['params'], dict(name='find', arguments=json.loads(args)))
        self.assertIsNone(self.api('approval'))

    def test_approval_is_one_shot_even_in_full_mode(self):
        self.invoke(False)
        self.invoke(True)

    def test_failed_call_is_not_replayed(self):
        for mode in ('error', 'rpc-error'):
            with self.subTest(mode=mode):
                self.remote.mode = mode
                self.remote.calls = []
                self.invoke(True, failed=True)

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
