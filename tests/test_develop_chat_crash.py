"""Kill only the paired bridge. Use real children and Git with a scripted model and verifier."""

import json
from pathlib import Path
import select
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/develop"))
import chat_host
from checkout import _git


# Install these substitutes only in the temporary host. No provider or proof service is contacted.
FIXTURES = """
class HexSession:
    calls = 5

    def __init__(self, *args):
        (ROOT / 'model-used').touch(exist_ok=False)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def mission(self, prompt):
        task = dict(id='mission', runId='ab' * 16, prompt=prompt, status='completed',
                    phases=4, completed=4, callLimit=16, callsUsed=5, workerCalls=[1] * 5,
                    parallelism=2, reviewState='approved', reviewNote='private', repairs=0)
        proposal = dict(title='Change sample', summary='For review.',
                        edits=[dict(path='src/review.rt', old='one', input='two')])
        return dict(task=task, reports=['private'] * 3 + [json.dumps(proposal)],
                    sourceCheck=dict(repaired=False, edits=[dict(path='src/review.rt', start=0, end=3, line=1)]))

def verify(root, checkout, run, mode, on_stage):
    import time
    on_stage('proof')
    (run / 'waiting').touch()
    until = time.monotonic() + 15
    while not (run / 'finish').exists():
        if time.monotonic() >= until:
            raise RuntimeError('Test timed out')
        time.sleep(0.02)
    if (run / 'finish').read_text() == 'fail':
        raise RuntimeError('Fixture proof failed')
    on_stage('tests')
"""

BRIDGE = """
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path.cwd() / 'runtime/develop'))
from chat_host import Host
host = Host(Path.cwd(), 'tenant', ['src/review.rt'])
host.bind('a' * 32)
def request(op, **data):
    return host._request(dict(op=op, id='chat', **data), 9_000_000_000_000)
info = request('developInfo')
if info['current']:
    state = request('developRecheck', run=info['current']['run'], confirmed=True)
else:
    state = request('developStart', base=info['base'], files=info['files'], token=info['token'],
                    input='Replace one with two', confirmed=True)
print(json.dumps([host.job.run.name, state['run']]), flush=True)
action = input()
if action == 'stop-after-exit':
    host.job.child.wait(timeout=10)
    state = request('developStop', run=state['run'])
    print(json.dumps(state), flush=True)
    input()
if action == 'lose-witness':
    host.job.child.kill()
    host.job.child.wait()
    sys.exit(0)
if action == 'stop':
    request('developStop', run=state['run'])
host.close()
print(json.dumps(request('developStatus', run=state['run'])))
"""


class Crash(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = self.root = Path(temp.name).resolve()
        self.parent = root / "build/chat-develop/tenant"
        runtime = root / "runtime/develop"
        runtime.mkdir(parents=True)
        for source in chat_host.HERE.glob("*.py"):
            if source.stem.isidentifier():
                shutil.copyfile(source, runtime / source.name)
        with (runtime / "develop.py").open("a") as out:
            out.write("\n" + FIXTURES)
        (root / "src").mkdir()
        (root / "src/review.rt").write_text("one\n")
        _git(root, "init", "--template=", "-q")
        _git(root, "add", "src")
        _git(root, "commit", "-qm", "Fixture")

    def launch(self):
        proc = subprocess.Popen([sys.executable, "-IB", "-c", BRIDGE], cwd=self.root, text=True,
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.addCleanup(proc.__exit__, None, None, None)
        self.addCleanup(proc.kill)
        self.assertTrue(select.select([proc.stdout], [], [], 10)[0])
        draft, self.token = json.loads(proc.stdout.readline())
        self.run = self.parent / draft
        self.addCleanup((self.run / "finish").touch)
        self.until(lambda: (self.run / "waiting").exists())
        return proc

    def until(self, probe):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            value = probe()
            if value:
                return value
            time.sleep(0.05)
        self.fail("Timed out waiting for the private worker")

    def info(self, chat="chat", tenant="tenant"):
        host = chat_host.Host(self.root, tenant, ["src/review.rt"])
        host.bind("c" * 32)
        with patch.object(chat_host, "Popen", side_effect=AssertionError("Unexpected launch")):
            return host._info(chat)

    def crash(self):
        proc = self.launch()
        proc.kill()
        self.assertLess(proc.wait(timeout=5), 0)

    def finish(self, result="pass"):
        (self.run / "finish").write_text(result)
        return self.until(lambda: self.info()["current"])

    def test_return_after_bridge_death_requires_observed_exit_and_original_chat(self):
        self.crash()
        self.assertIsNone(self.info()["current"])
        state = self.finish()
        self.assertEqual((state["stage"], state["restoredFrom"]), ("ready", self.token))
        self.assertNotEqual(state["run"], self.token)
        self.assertEqual(state["pr"], (self.run / "PR.md").read_text())
        self.assertIn("+two", state["diff"])
        self.assertNotIn("private", json.dumps(state))
        self.assertIsNone(self.info("another")["current"])
        self.assertIsNone(self.info(tenant="other")["current"])

    def test_failed_proof_then_explicit_recheck_survives_two_bridge_crashes(self):
        self.crash()
        failure = self.finish("fail")
        self.assertTrue(failure["canRecheck"])
        self.assertEqual(failure["reason"], "proof")
        self.assertFalse({"diff", "pr", "revision"} & failure.keys())
        self.crash()
        ready = self.finish()
        self.assertTrue(ready["recheck"])
        self.assertEqual(ready["stage"], "ready")
        self.assertIn("no new model calls", ready["pr"])
        self.assertEqual(ready["restoredFrom"], self.token)

    def test_reconnected_host_cannot_race_a_live_worker(self):
        self.crash()
        self.assertTrue(self.info("another")["busy"])
        self.assertFalse(self.info(tenant="other")["busy"])
        host = chat_host.Host(self.root, "tenant", ["src/review.rt"])
        info = host._info("another")
        request = dict(op="developStart", id="another", confirmed=True, token=info["token"],
                       input="Start again", files=info["files"], base=info["base"])
        with patch.object(chat_host, "Popen", side_effect=AssertionError("Parallel launch")):
            with self.assertRaises((chat_host.Refused, BlockingIOError)):
                host._request(request, 9_000_000_000_000)
        self.assertEqual(self.finish()["stage"], "ready")

    def test_user_stop_is_final_and_normal_disconnect_still_allows_retry(self):
        proc = self.launch()
        result, _ = proc.communicate("stop\n", timeout=10)
        self.assertEqual(json.loads(result)["reason"], "cancelled")
        self.assertIsNone(self.info()["current"])
        (self.root / "model-used").rename(self.root / "first-attempt")
        proc = self.launch()
        proc.communicate("close\n", timeout=10)
        state = self.info()["current"]
        self.assertTrue(state["verificationInterrupted"])
        self.assertTrue(state["canRecheck"])
        self.assertNotIn("pr", state)

    def test_stop_after_supervisor_failure_cannot_restore_a_retry(self):
        proc = self.launch()
        (self.run / "finish").write_text("fail")
        proc.stdin.write("stop-after-exit\n")
        proc.stdin.flush()
        self.assertTrue(select.select([proc.stdout], [], [], 12)[0])
        state = json.loads(proc.stdout.readline())
        proc.kill()
        proc.wait(timeout=5)
        self.assertEqual(state["reason"], "cancelled")
        self.assertFalse({"diff", "pr", "canRecheck"} & state.keys())
        self.assertIsNone(self.info()["current"])

    def test_loss_of_both_observers_cannot_release_an_unwitnessed_commit(self):
        proc = self.launch()
        proc.communicate("lose-witness\n", timeout=10)
        self.assertEqual(proc.returncode, 0)
        self.assertTrue(self.info()["busy"])
        (self.run / "finish").write_text("pass")
        self.until(lambda: not self.info()["busy"])
        self.assertTrue((self.run / "PR.md").is_file())
        self.assertIsNone(self.info()["current"])

    def test_replaced_ticket_cannot_redirect_a_successful_worker(self):
        self.crash()
        path = self.parent / "last-mission.json"
        changed = dict(json.loads(path.read_bytes()), chat="someone")
        path.write_text(json.dumps(changed))
        (self.run / "finish").write_text("pass")
        self.until(lambda: not self.info()["busy"])
        self.assertTrue((self.run / "PR.md").is_file())
        self.assertEqual(json.loads(path.read_bytes()), changed)
        self.assertIsNone(self.info("someone")["current"])
        self.assertIsNone(self.info()["current"])

    def test_connected_bridge_can_confirm_the_same_result_once_more(self):
        proc = self.launch()
        recovered = self.finish()
        result, _ = proc.communicate("close\n", timeout=10)
        live = json.loads(result)
        self.assertEqual(live["stage"], "ready")
        self.assertEqual(live["run"], self.token)
        self.assertEqual(live["pr"], recovered["pr"])
        self.assertEqual(live["diff"], recovered["diff"])
        self.assertEqual(live["revision"], recovered["revision"])
        self.assertEqual(live["task"], recovered["task"])


if __name__ == "__main__":
    unittest.main()
