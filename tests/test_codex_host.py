"""Exercise the Codex bridge with synthetic app-server messages only."""

import importlib.util
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch


path = Path(__file__).resolve().parents[1] / 'runtime/codex/bridge.py'
spec = importlib.util.spec_from_file_location('codex_bridge', path)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

THREAD = '01900000-0000-7000-8000-000000000001'
TURN = '01900000-0000-7000-8000-000000000002'
ANSWER = 'Reviewed café notes. 雪'


def started():
    thread = dict(id=THREAD, sessionId=THREAD, ephemeral=True, environments=[], modelProvider='openai',
                  cliVersion='fixture', createdAt=1, updatedAt=1, cwd='/empty', preview='', projectId=None,
                  source='appServer', status=dict(type='idle'), turns=[])
    return dict(thread=thread, modelProvider='openai', model='fixture', cwd='/empty', approvalPolicy='never',
                approvalsReviewer='user', sandbox=dict(type='readOnly', networkAccess=False),
                isolatedDynamicTools=True, instructionSources=[], runtimeWorkspaceRoots=[])


def event(method, **params):
    return dict(method=method, params={'threadId': THREAD, 'turnId': TURN, **params})


def message(text=ANSWER, phase='final_answer', **params):
    item = dict(type='agentMessage', id=phase, phase=phase, text=text)
    return event('item/completed', item=item, completedAtMs=123, contentTokenCount=7, **params)


def finished(status='completed', *, thread=THREAD, turn=TURN, items=None):
    result = dict(id=turn, status=status, items=items or [], itemsView='full' if items else 'notLoaded')
    if status == 'failed':
        result['error'] = dict(message='Provider failed')
    return dict(method='turn/completed', params=dict(threadId=thread, turn=result))


def usage(total, **params):
    def counts(n):
        return dict(totalTokens=n, inputTokens=n - 1, outputTokens=1, cachedInputTokens=0,
                    reasoningOutputTokens=0)

    return event('thread/tokenUsage/updated', tokenUsage=dict(last=counts(4), total=counts(total)), **params)


class CodexHost(unittest.TestCase):
    def test_require_confirmed_isolation(self):
        self.assertEqual(bridge.validate(started()), THREAD)
        cases = {
            'missing acknowledgement': lambda r: r.pop('isolatedDynamicTools'),
            'disabled isolation': lambda r: r.update(isolatedDynamicTools=False),
            'numeric acknowledgement': lambda r: r.update(isolatedDynamicTools=1),
            'different provider': lambda r: r.update(modelProvider='other'),
            'persistent thread': lambda r: r['thread'].update(ephemeral=False),
            'approvals': lambda r: r.update(approvalPolicy='on-request'),
            'writable': lambda r: r['sandbox'].update(type='workspaceWrite'),
            'network': lambda r: r['sandbox'].update(networkAccess=True),
            'instructions': lambda r: r.update(instructionSources=['/empty/AGENTS.md']),
            'environment': lambda r: r['thread'].update(environments=[
                dict(environmentId='local', cwd='/empty', runtimeWorkspaceRoots=[])]),
        }
        for name, change in cases.items():
            with self.subTest(name=name):
                result = started()
                change(result)
                with self.assertRaises(ValueError):
                    bridge.validate(result)

    def test_final_answer_and_latest_cumulative_usage(self):
        events = [
            message('Checking', 'commentary'), usage(11), message('Draft', 'partial_answer'),
            message(), usage(29), finished(),
        ]
        self.assertEqual(bridge.completion(iter(events), THREAD, TURN), dict(ok=True, answer=ANSWER, tokens=29))

    def test_terminal_items_can_supply_the_answer_but_not_total_usage(self):
        final = message()
        terminal = finished(items=[final['params']['item']])
        for events in ([terminal], [final, terminal], [final, finished()]):
            with self.subTest(events=events):
                self.assertEqual(bridge.completion(iter(events), THREAD, TURN), dict(ok=True, answer=ANSWER))

    def test_ignore_unrelated_threads_and_turns(self):
        events = [
            finished('failed', thread='other'), finished('interrupted', turn='other'),
            message(), message('Other thread', threadId='other'), message('Other turn', turnId='other'),
            usage(100, threadId='other'), usage(200, turnId='other'), finished(),
        ]
        self.assertEqual(bridge.completion(iter(events), THREAD, TURN), dict(ok=True, answer=ANSWER))

    def test_incomplete_or_failed_turn_never_returns_an_answer(self):
        error = event('error', error=dict(message='Provider failed'), willRetry=False)
        hidden = message()
        hidden['params']['item']['moderation'] = dict(display=dict(mode='hide'))
        cases = {
            'EOF': [message()],
            'failed': [message(), finished('failed')],
            'interrupted': [message(), finished('interrupted')],
            'error': [message(), error, finished()],
            'no answer': [finished()],
            'hidden': [hidden, finished()],
            'commentary': [message('Checking', 'commentary'), finished()],
            'partial': [message('Draft', 'partial_answer'), finished()],
            'delta only': [event('item/agentMessage/delta', itemId='answer', delta=ANSWER), finished()],
        }
        for name, events in cases.items():
            with self.subTest(name=name), self.assertRaises(ValueError):
                bridge.completion(iter(events), THREAD, TURN)

    def test_reject_host_requests_even_if_a_final_answer_follows(self):
        for request in (
            event('item/tool/call', callId='tool', tool='fixture', arguments={}),
            event('item/commandExecution/requestApproval', itemId='command', startedAtMs=1),
        ):
            request['id'] = 7
            with self.subTest(method=request['method']), self.assertRaises(ValueError):
                bridge.completion(iter([request, message(), finished()]), THREAD, TURN)


class ProcessCleanup(unittest.IsolatedAsyncioTestCase):
    async def test_cancel_while_waiting_for_exit_reaps_before_propagating(self):
        await self.cancel_close(timed_out=False)

    async def test_cancel_during_timeout_cleanup_still_reaps(self):
        await self.cancel_close(timed_out=True)

    async def cancel_close(self, *, timed_out):
        proc = Mock(returncode=None)
        waiting = asyncio.Event()

        async def wait():
            if timed_out and not proc.kill.called:
                raise asyncio.TimeoutError()
            if not waiting.is_set():
                waiting.set()
                await asyncio.Future()
            self.assertTrue(proc.kill.called)
            proc.returncode = -9
            return proc.returncode

        proc.wait = wait
        closing = asyncio.create_task(bridge.close(proc))
        await asyncio.wait_for(waiting.wait(), timeout=2)
        closing.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await closing
        proc.stdin.close.assert_called_once_with()
        proc.kill.assert_called_once_with()
        self.assertEqual(proc.returncode, -9)

    async def test_exit_timeout_kills_and_reaps(self):
        proc = Mock(returncode=None)
        proc.wait = AsyncMock(side_effect=[asyncio.TimeoutError(), -9])
        await bridge.close(proc)
        proc.kill.assert_called_once_with()
        self.assertEqual(proc.wait.await_count, 2)


class HostTransport(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.binary = Path(tmp.name) / 'fake-codex'
        self.capture = Path(tmp.name) / 'requests'
        self.binary.write_text('''#!/usr/bin/env python3
import json, sys
from pathlib import Path
root = Path(__file__).parent
for line in sys.stdin:
    request = json.loads(line)
    with (root / 'requests').open('a') as log:
        log.write(line)
    method = request['method']
    if method == 'initialized':
        continue
    result = {}
    if method == 'account/read':
        result = dict(account=dict(type="chatgpt"))
    if method == 'thread/start':
        result = json.loads((root / 'thread').read_text())
    if method == 'turn/start':
        result = dict(turn=dict(id=''' + repr(TURN) + '''))
    print(json.dumps(dict(id=request['id'], result=result)), flush=True)
    if method == 'turn/start':
        print((root / 'events').read_text(), end='', flush=True)
''')
        self.binary.chmod(0o700)
        self.thread = Path(tmp.name) / 'thread'
        self.thread.write_text(json.dumps(started()))
        self.events = Path(tmp.name) / 'events'
        self.events.write_text(''.join(json.dumps(e) + '\n' for e in [usage(23), message(), finished()]))
        self.messages = [dict(role='user', content='Summarize café notes.')]

    def frames(self):
        return [json.loads(line) for line in self.capture.read_text().splitlines()]

    async def test_no_inference_on_check_or_unconfirmed_isolation(self):
        self.assertEqual(await bridge.session(self.binary), 'fixture')
        self.thread.write_text(json.dumps(dict(started(), isolatedDynamicTools=False)))
        with self.assertRaises(ValueError):
            await bridge.session(self.binary, self.messages)
        self.assertNotIn('turn/start', [f['method'] for f in self.frames()])
        self.assertNotIn('Summarize', self.capture.read_text())

    async def test_only_the_turn_gets_the_transcript(self):
        result = await bridge.session(self.binary, self.messages)
        self.assertEqual(result, dict(ok=True, answer=ANSWER, tokens=23))
        frames = self.frames()
        self.assertEqual([f['method'] for f in frames],
                         ['initialize', 'initialized', 'account/read', 'thread/start', 'turn/start'])
        startup, turn = [f['params'] for f in frames[-2:]]
        self.assertIs(startup['isolatedDynamicTools'], True)
        self.assertEqual(startup['dynamicTools'], [])
        self.assertEqual(startup['environments'], [])
        self.assertEqual(turn['environments'], [])
        self.assertEqual(json.loads(turn['input'][0]['text']), self.messages)
        self.assertNotIn('Summarize', str(frames[:-1]))

    async def test_stop_interrupts_the_right_turn(self):
        self.events.write_text('')
        ready = asyncio.Event()
        rpc = bridge.rpc

        async def monitor(*args):
            result = await rpc(*args)
            if args[2] == 'turn/start':
                ready.set()
            return result

        with patch.object(bridge, 'rpc', monitor):
            task = asyncio.create_task(bridge.session(self.binary, self.messages))
            await asyncio.wait_for(ready.wait(), timeout=6)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        last = self.frames()[-1]
        self.assertEqual(last['method'], 'turn/interrupt')
        self.assertEqual(last['params'], dict(threadId=THREAD, turnId=TURN))


class Pairing(unittest.IsolatedAsyncioTestCase):
    """Drive both sides of the adapter's stdio loop without launching a process."""

    async def asyncSetUp(self):
        self.stdout = asyncio.StreamReader()
        self.stdin = self
        self.replies = asyncio.Queue()
        self.started = asyncio.Queue()
        self.cancelled = asyncio.Queue()
        self.results = {}
        self.cleanup = asyncio.Event()
        self.cleanup.set()
        mock = patch.multiple(bridge, session=self.session, print=lambda *a, **k: None, create=True)
        mock.start()
        self.addCleanup(mock.stop)
        self.adapter = asyncio.create_task(bridge.pair(self, 'unused'))

    async def asyncTearDown(self):
        self.cleanup.set()
        if not self.adapter.done():
            self.stdout.feed_eof()
            with self.assertRaises(EOFError):
                await asyncio.wait_for(self.adapter, timeout=3)

    def write(self, data):
        self.replies.put_nowait(json.loads(data))

    async def drain(self):
        pass

    async def session(self, binary, messages):
        name = messages[0]['content']
        self.results[name] = asyncio.get_running_loop().create_future()
        self.started.put_nowait(name)
        try:
            return await self.results[name]
        except asyncio.CancelledError:
            self.cancelled.put_nowait(name)
            await self.cleanup.wait()
            raise

    def feed(self, **frame):
        self.stdout.feed_data((json.dumps(frame) + '\n').encode())

    async def exchange(self, **frame):
        self.feed(**frame)
        return await asyncio.wait_for(self.replies.get(), timeout=2)

    async def negotiate(self):
        reply = await self.exchange(ping=True, active='', slots=2, pair='current')
        self.assertEqual(reply, dict(ok=True, slots=2, pair='current'))
        self.assertTrue(self.started.empty())

    async def start(self, slot, name):
        reply = await self.exchange(pair='current', slot=slot, id=name, messages=[dict(content=name)])
        self.assertEqual(reply, dict(ok=True, pair='current', slot=slot))
        self.assertEqual(await asyncio.wait_for(self.started.get(), timeout=2), name)

    async def poll(self, slot, name):
        reply = await self.exchange(ping=True, pair='current', slot=slot, active=name)
        self.assertEqual((reply.pop('pair'), reply.pop('slot')), ('current', slot))
        return reply

    async def result(self, slot, name):
        for _ in range(10):
            reply = await self.poll(slot, name)
            if 'id' in reply:
                return reply
        self.fail('Turn did not finish')

    async def test_old_engine_stays_single_slot(self):
        self.assertEqual(await self.exchange(ping=True, active=''), dict(ok=True))
        await self.exchange(id='first', pair='old', messages=[dict(content='first')])
        self.assertEqual(await asyncio.wait_for(self.started.get(), timeout=2), 'first')
        self.results['first'].set_result(dict(ok=True, answer=ANSWER))
        for _ in range(10):
            reply = await self.exchange(ping=True, active='first')
            if 'id' in reply:
                break
        self.assertEqual(reply, dict(ok=True, id='first', answer=ANSWER))
        self.feed(slot=1, id='second', messages=[dict(content='second')])
        with self.assertRaises(ValueError):
            await asyncio.wait_for(self.adapter, timeout=2)
        self.assertTrue(self.started.empty())

    async def test_concurrent_turns_complete_in_reverse_order(self):
        await self.negotiate()
        await self.start(0, 'alpha')
        await self.start(1, 'beta')
        self.results['beta'].set_result(dict(ok=True, answer=ANSWER, tokens=17))
        self.assertEqual(await self.poll(0, 'alpha'), dict(ok=True))
        self.assertEqual(await self.result(1, 'beta'), dict(ok=True, id='beta', answer=ANSWER, tokens=17))
        self.assertEqual(await self.poll(1, 'beta'), dict(ok=True))
        self.results['alpha'].set_exception(ValueError('private error'))
        self.assertEqual(await self.result(0, 'alpha'), dict(ok=False, id='alpha'))
        self.assertTrue(self.started.empty())

    async def test_cancel_one_slot_without_waiting_for_its_process_to_exit(self):
        await self.negotiate()
        await self.start(0, 'alpha')
        await self.start(1, 'beta')
        self.cleanup.clear()
        self.assertEqual(await self.poll(0, ''), dict(ok=True))
        self.assertEqual(await asyncio.wait_for(self.cancelled.get(), timeout=2), 'alpha')
        await self.exchange(pair='current', slot=0, id='gamma', messages=[dict(content='gamma')])
        self.results['beta'].set_result(dict(ok=True, answer='second'))
        self.assertEqual(await self.result(1, 'beta'), dict(ok=True, answer='second', id='beta'))
        self.assertTrue(self.cancelled.empty())
        self.assertTrue(self.started.empty(), 'A third process started during cleanup')
        self.cleanup.set()
        for _ in range(10):
            await self.poll(0, 'gamma')
            if not self.started.empty():
                break
        self.assertEqual(self.started.get_nowait(), 'gamma')
        self.stdout.feed_eof()
        with self.assertRaises(EOFError):
            await asyncio.wait_for(self.adapter, timeout=2)
        self.assertEqual(self.cancelled.get_nowait(), 'gamma')

    async def test_reject_stale_pair_before_starting_a_turn(self):
        await self.negotiate()
        self.feed(pair='old', slot=1, id='stale', messages=[dict(content='stale')])
        with self.assertRaises(ValueError):
            await asyncio.wait_for(self.adapter, timeout=2)
        self.assertTrue(self.started.empty())

    async def test_disconnect_cancels_both_slots(self):
        await self.negotiate()
        await self.start(0, 'alpha')
        await self.start(1, 'beta')
        self.stdout.feed_eof()
        with self.assertRaises(EOFError):
            await asyncio.wait_for(self.adapter, timeout=2)
        self.assertCountEqual([self.cancelled.get_nowait(), self.cancelled.get_nowait()], ['alpha', 'beta'])
        self.assertTrue(self.started.empty())

    async def test_duplicate_id_cannot_be_replayed_on_another_slot(self):
        await self.negotiate()
        await self.start(0, 'alpha')
        self.results['alpha'].set_result(dict(ok=True, answer=ANSWER))
        await self.result(0, 'alpha')
        self.feed(pair='current', slot=1, id='alpha', messages=[dict(content='replay')])
        with self.assertRaises(ValueError):
            await asyncio.wait_for(self.adapter, timeout=2)
        self.assertTrue(self.started.empty())


class DockerMemory(unittest.TestCase):
    def test_only_a_positive_total_below_three_gib_triggers_a_warning(self):
        boundary = 3 * 1024**3
        for value, expected in [(b'2520000000\n', True), (str(boundary - 1).encode(), True),
                                (str(boundary).encode(), False), (b'0', False), (b'-1', False),
                                (b'1\n2', False), (b'unavailable', False), (b'', False)]:
            with self.subTest(value=value), patch.object(bridge.subprocess, 'check_output', return_value=value) as read:
                self.assertIs(bridge.low_docker_memory(), expected)
                self.assertEqual(read.call_args.args[0], ['docker', 'info', '--format', '{{.MemTotal}}'])
                self.assertLessEqual(read.call_args.kwargs['timeout'], 3)
        for error in [OSError(), bridge.subprocess.TimeoutExpired('docker', 3),
                      bridge.subprocess.CalledProcessError(1, 'docker')]:
            with patch.object(bridge.subprocess, 'check_output', side_effect=error):
                self.assertFalse(bridge.low_docker_memory())


if __name__ == '__main__':
    unittest.main()
