"""Negative wire tests for the compiled engine. These tests never issue a proof.

Both peers are synthetic and run on loopback in an offline container. The
runner peer sends malformed frames or a mismatched identity. No program runs.
Positive proofs and real runner executions belong to tests/integration.mjs.
"""
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import StreamRequestHandler, TCPServer
import subprocess
from threading import Thread


class TestSettings(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/v1/chat/completions":
            turn = len(self.server.calls)
            self.server.calls.append(request["messages"])
            answer = json.dumps(self.server.drafts[turn])
            body = json.dumps({"choices": [{"message": {"content": answer}}]}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        operation = request["op"]
        if hasattr(self.server, "plan"):
            # A schedule approval checks for a stranded receipt before
            # contacting the runner. Only its read-only lookup is allowed.
            pending = operation == "run-pending" and request.get("k") == "preview" and request.get("v") == ""
            if operation not in ("get", "list", "load-settings") and not pending:
                self.server.changes.append((operation, request.get("k")))
        if operation not in ("get", "load-settings") and not hasattr(self.server, "plan"):
            self.send_error(400)
            return
        body = b'{"value":""}'
        if hasattr(self.server, "recovery") and operation == "append" and request.get("k") == "sessions/review":
            self.server.recovery.append(json.loads(request["v"]))
            self.server.plan += request["v"]
        if hasattr(self.server, "plan") and request.get("k") == "sessions/review":
            body = json.dumps({"value": self.server.plan}).encode()
        if hasattr(self.server, "installed") and request.get("k") == "custom/units":
            body = json.dumps({"value": self.server.installed}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class InvalidReply(StreamRequestHandler):
    def handle(self):
        request = json.loads(self.rfile.readline(65536))
        self.server.mode = request["mode"]
        self.server.reviewed = request.get("reviewed")
        if hasattr(self.server, "replies"):
            self.server.requests.append(request)
            if self.server.replies:
                reply = self.server.replies.pop(0)
                if callable(reply):
                    reply(self)
                else:
                    self.wfile.write(reply)
            return
        self.wfile.write(self.server.reply)


def frame(**fields):
    return json.dumps(fields).encode() + b"\n"


def cases():
    digest = "f" * 64
    verdict = frame(verdict="passed", sha256=digest)
    yield "closed before verdict", "verify", b""
    yield "malformed verdict", "verify", b"{bad json}\n"
    yield "missing digest", "verify", frame(verdict="passed")
    yield "missing verdict", "verify", frame(sha256=digest)
    yield "truncated diagnostic", "verify", frame(build="rattle build: theorem")[:-1]
    yield "mixed diagnostic", "verify", frame(build="rattle build: theorem", verdict="passed")
    yield "empty diagnostic", "verify", frame(build=" \t")
    yield "extra verdict field", "verify", frame(verdict="passed", sha256=digest, error="failure")
    yield "truncated verdict", "verify", verdict[:-1]
    yield "short digest", "verify", frame(verdict="passed", sha256=digest[1:])
    yield "non-hex digest", "verify", frame(verdict="passed", sha256="z" + digest[1:])
    yield "negative verdict", "verify", frame(verdict="failed", sha256=digest)
    output = verdict + frame(line="incomplete output")
    yield "malformed output", "run", output + b"{bad json}\n"
    yield "mixed error", "run", output + frame(error="failure", done=True)
    yield "truncated error", "run", output + frame(error="failure")[:-1]
    yield "empty error", "run", output + frame(error=" ")
    yield "execution failure", "run", output + frame(error="program exited")
    for value in (False, None, 1, "true", [], {}):
        yield f"invalid completion {value!r}", "run", output + frame(done=value)
    yield "mixed completion", "run", output + frame(done=True, line="not a terminal frame")
    yield "truncated completion", "run", output + frame(done=True)[:-1]
    yield "mixed output", "run", verdict + frame(line="partial", verdict="failed") + frame(done=True)
    yield "wrong line type", "run", verdict + frame(line=False) + frame(done=True)
    yield "missing completion", "run", output
    yield "output resembling completion", "run", output + frame(line='{"done":true}')


def exercise_previews(settings, peer, env):
    reviewed = "3" * 64
    different = "4" * 64
    tool = dict(token="preview", title="report_length", kind="tool",
                script='fn transform(input: &str) -> String { input.to_string() }',
                proof=reviewed, example="sample", sample="sample")
    job = dict(token="preview", title="Daily", offset="0", prompt="report", cron="0 8 * * *",
               script='fn run() { println!("sample"); }', proof=reviewed, sample="sample")
    request = dict(id="review", token="preview", decision="save", input="sample", proof=different)
    # Both the caller and the current runner claim the new digest. Only
    # the server's pending plan identifies the reviewed executable.
    for label, card, op in [
        ("tool trial", tool, "tryTool"),
        ("tool install", tool, "decidePlan"),
        ("schedule approval", job, "decidePlan"),
    ]:
        settings.plan = json.dumps(dict(role="plan", content=json.dumps(card))) + "\n"
        settings.changes = []
        peer.mode = None
        peer.reviewed = None
        peer.reply = frame(verdict="passed", sha256=different) + frame(line="sample") + frame(done=True)
        payload = dict(request, op=op, title=card["title"], script=card["script"], cron="0 9 * * *")
        result = subprocess.run(["/engine", "api", json.dumps(payload)], env=env, capture_output=True, timeout=10)
        if (peer.mode != "run" or peer.reviewed != reviewed or settings.changes
                or result.returncode != 1 or result.stdout
                or not result.stderr.startswith(b"The verified program changed since preview.")):
            raise AssertionError((label, peer.mode, peer.reviewed, settings.changes, result.stderr[:128]))
        # Old drafts can carry an authentic digest and a forged UI status.
        # Reject the source before contacting the runner or updating storage.
        disconnected = '#[total] fn unused() -> bool ensures { result ≡ true } { true }\n' + card["script"]
        stale = dict(card, script=disconnected, outputCheck="report" if card is job else "input")
        settings.plan = json.dumps(dict(role="plan", content=json.dumps(stale))) + "\n"
        peer.mode = None
        payload["script"] = disconnected
        result = subprocess.run(["/engine", "api", json.dumps(payload)], env=env, capture_output=True, timeout=10)
        if (peer.mode is not None or settings.changes or result.returncode != 1 or result.stdout
                or not result.stderr.startswith(b"Hex could not link the declared helper to the output.")):
            raise AssertionError((label, peer.mode, settings.changes, result.stderr[:128]))
    print("PASS  refused disconnected stored plans before runner contact or persistence")
    print("PASS  refused changed program identities for tool trials, installations and unchanged schedules")


def exercise_probes(settings, peer, env):
    # Synthetic frames test the host protocol only. Make the first sample
    # match the stored plan, then change only a synthetic follow-up run.
    reviewed = "a" * 64
    source = ('#[total] fn zero(n: usize) -> bool ensures { result ≡ eqb n 0 } { n == 0 }\n'
              'fn transform(s: &str) -> String { zero(s.len()).to_string() }')
    card = dict(kind="tool", title="is_empty", token="preview", script=source, sample="false",
                example="example", proof=reviewed, outputCheck="input")
    settings.plan = json.dumps(dict(role="plan", content=json.dumps(card))) + "\n"
    payload = json.dumps(dict(op="decidePlan", id="review", token="preview", decision="save"))

    def sample(result, digest=reviewed):
        return frame(verdict="passed", sha256=digest) + frame(line=result) + frame(done=True)

    for label, replies, expected in [
        ("probe digest", [sample("false"), sample("true", "b" * 64)], b"The verified program changed"),
        ("repeat digest", [sample("false"), sample("true"), sample("true", "c" * 64)], b"The verified program changed"),
        ("unstable", [sample("false"), sample("true"), sample("false")], b"Hex could not confirm"),
        ("constant", [sample("false")] * 9, b"Hex could not confirm"),
    ]:
        settings.changes = []
        peer.requests = []
        peer.replies = list(replies)
        result = subprocess.run(["/engine", "api", payload], env=env, capture_output=True, timeout=15)
        if (result.returncode != 1 or result.stdout or not result.stderr.startswith(expected)
                or settings.changes or len(peer.requests) != len(replies)
                or any(r["mode"] != "run" or r.get("reviewed") != reviewed for r in peer.requests)
                or len({r["source"] for r in peer.requests}) != 1):
            raise AssertionError((label, len(peer.requests), settings.changes, result.stderr[:128]))
    print("PASS  refused changed, unstable and constant results while rechecking stored tools")


def exercise_rebuilds(settings, peer, env):
    # A synthetic local provider and a rejecting runner let us count
    # actual build submissions without making a successful verdict.
    local = dict(env, RATCHET_MODEL="fixture",
                 RATCHET_URL=f"http://127.0.0.1:{settings.server_port}/v1/chat/completions")
    diagnostic = "rattle build: theorem (exit status 1) error: expected `String`, found `usize`"
    for job in (True, False):
        head = "fn run() { " if job else "fn transform(s: &str) -> String { "
        fields = dict(title="Daily", cron="0 9 * * *") if job else dict(name="measure_size", example="abc")
        prompt = dict(input="Check text", intent="schedule", offset="0") if job else dict(input="/tool Analyze text")
        payload = json.dumps(dict(op="chat", id="draft", **prompt))
        first = dict(fields, script=head + "missing() }")
        second = dict(fields, script=head + "unknown() }")
        for label, drafts, builds, error in [
            ("identical", [first, dict(first, extra="ignored"), first], 1, diagnostic),
            ("return", [first, second, first], 2, diagnostic),
            ("interrupted", [first, {}, first], 1, diagnostic),
            ("timeout", [first] * 3, 3, "rattle build: theorem time limit"),
            ("aborted", [first] * 3, 3, "rattle build: theorem (exit status 137) error: interrupted"),
            ("verdict", [first] * 3, 3, "rattle build: verdict (exit status 1) error: interrupted"),
        ]:
            settings.calls = []
            settings.drafts = drafts
            settings.changes = []
            peer.requests = []
            peer.replies = [frame(build=error)] * 3
            result = subprocess.run(["/engine", "api", payload], env=local, capture_output=True, timeout=15)
            if (result.returncode != 1 or result.stdout or error.encode() not in result.stderr
                    or len(settings.calls) != 3 or len(peer.requests) != builds
                    or any(key.startswith(("custom/", "jobs/")) for _, key in settings.changes)):
                raise AssertionError((label, job, len(settings.calls), len(peer.requests), result.stderr[:180]))
            if label == "identical" and "repeated build was skipped" not in settings.calls[-1][-1]["content"]:
                raise AssertionError("Missing duplicate diagnostic")
        # A failed runner connection is not a request to rewrite the script.
        verdict = frame(verdict="passed", sha256="d" * 64)
        for reply, error in [
            (b"", b"Rattle runner stopped before the verdict."),
            (b"{broken\n", b"Invalid Rattle verdict."),
            (frame(build=diagnostic, verdict="passed"), b"Invalid Rattle verdict."),
            (verdict, b"The Rattle runner stopped execution."),
            (verdict + b"{broken\n", b"Invalid Rattle runner frame."),
        ]:
            settings.calls, settings.drafts, settings.changes = [], [first] * 3, []
            peer.requests, peer.replies = [], [reply] * 3
            result = subprocess.run(["/engine", "api", payload], env=local, capture_output=True, timeout=15)
            if (result.returncode != 1 or result.stdout or error not in result.stderr
                    or len(settings.calls) != 1 or len(peer.requests) != 1
                    or any(key.startswith(("custom/", "jobs/")) for _, key in settings.changes)):
                raise AssertionError((job, error, len(settings.calls), len(peer.requests), result.stderr[:180]))
    print("PASS  broken runner exchanges stop tool and schedule drafts without further model calls")
    print("PASS  tool and schedule requests skip duplicate rejected builds but never cache a timeout")


def exercise_scope(settings, peer, env):
    # No build or persistent tool should be needed to reject a closed
    # operation for an unrelated request, even on a correction turn.
    local = dict(env, RATCHET_MODEL="fixture",
                 RATCHET_URL=f"http://127.0.0.1:{settings.server_port}/v1/chat/completions")
    counter = "fn transform(input: &str) -> String { input.lines().count().to_string() }"
    lower = "fn transform(input: &str) -> String { input.to_lowercase() }"
    draft = dict(name="normalizer", example="ABC", script=counter)
    request = "/tool Convert the text to lowercase."
    for label, prompt, drafts, error in [
        ("repeat", request, [draft, draft], b"does not match the requested operation"),
        ("name", request, [draft, dict(draft, script=lower, name="other")], b"changed the tool name"),
        ("sample", request, [draft, dict(draft, script=lower, example="a")], b"changed the tool name"),
        ("opposite", "/tool Count blank lines.", [draft], b"does not match the selected unit"),
        ("included", "/tool Count bytes including tabs and line breaks.", [draft], b"does not match the selected unit"),
        ("line break", "/tool Count line endings and spaces.", [dict(name="lines", example="A", measure="bytes")],
         b"incomplete or ambiguous"),
        ("empty", "/tool Count only empty lines.", [dict(name="lines", example="A", measure="blank")],
         b"incomplete or ambiguous"),
        ("modifier", "/tool Count nonblank lines starting with Z.", [dict(name="lines", example="A", measure="nonblank")],
         b"incomplete or ambiguous"),
    ]:
        settings.calls = []
        settings.changes = []
        settings.drafts = drafts + [draft] * 3
        peer.requests = []
        peer.replies = []
        payload = json.dumps(dict(op="chat", id="scoped", input=prompt))
        result = subprocess.run(["/engine", "api", payload], env=local, capture_output=True, timeout=15)
        if (result.returncode != 1 or result.stdout or error not in result.stderr or peer.requests
                or len(settings.calls) != len(drafts)
                or any(key.startswith(("custom/", "jobs/")) for _, key in settings.changes)):
            raise AssertionError((label, len(settings.calls), len(peer.requests), result.stderr[:180]))
    print("PASS  refused wrong scope and changed corrections before submission to the runner")


def exercise_scope_pins(settings, peer, env):
    # A renamed counter reaches the behavioral check. A receipt change at
    # either probe must stop the draft, with no attempt to repair identity.
    local = dict(env, RATCHET_MODEL="fixture",
                 RATCHET_URL=f"http://127.0.0.1:{settings.server_port}/v1/chat/completions")
    draft = dict(name="lines_seen", example="Z", script="fn transform(t: &str) -> String { t.lines().count().to_string() }")
    payload = json.dumps(dict(op="chat", id="renamed", input="/tool Count lines starting with Z."))
    digest = "d" * 64
    for changed in (1, 2):
        settings.calls = []
        settings.changes = []
        settings.drafts = [draft] * 3
        peer.requests = []
        peer.replies = [
            frame(verdict="passed", sha256="e" * 64 if index == changed else digest)
            + frame(line="1") + frame(done=True) for index in range(changed + 1)
        ]
        result = subprocess.run(["/engine", "api", payload], env=local, capture_output=True, timeout=15)
        if (result.returncode != 1 or result.stdout or not result.stderr.startswith(b"The verified program changed")
                or len(settings.calls) != 1 or len(peer.requests) != changed + 1
                or any(req.get("reviewed") != digest for req in peer.requests[1:])
                or len({req["source"] for req in peer.requests}) != 1
                or any(key.startswith(("custom/", "jobs/")) for _, key in settings.changes)):
            raise AssertionError((changed, len(settings.calls), len(peer.requests), result.stderr[:180]))
    print("PASS  both counter scope probes require the original executable identity")


def exercise_counts(settings, peer, env):
    digest = "d" * 64
    source = "fn transform(input: &str) -> String { input.len().to_string() }"
    card = dict(kind="tool", title="size", token="preview", script=source, sample="3",
                example="abc", proof=digest, outputCheck="input")
    payload = json.dumps(dict(op="decidePlan", id="review", token="preview", decision="save", measurement="words"))
    for label, changes, outputs in [
        ("canonical", dict(sample="03"), ["03"]),
        ("sample", dict(sample="2"), ["2"]),
        ("stale unit", dict(measurement="words"), []),
        ("stale predicate", dict(measurement="nonblank"), []),
        ("empty input", {}, ["3", "1"]),
        # The empty input already changed the answer and reproduced it.
        # A bad count on the remaining required input must still block saving.
        ("multilingual", {}, ["3", "0", "0", "0"]),
    ]:
        pending = json.dumps(dict(card, **changes))
        settings.plan = json.dumps(dict(role="plan", content=pending)) + "\n"
        settings.changes = []
        peer.requests = []
        peer.replies = [frame(verdict="passed", sha256=digest) + frame(line=x) + frame(done=True) for x in outputs]
        result = subprocess.run(["/engine", "api", payload], env=env, capture_output=True, timeout=15)
        if (result.returncode != 1 or result.stdout or b"does not match the selected unit" not in result.stderr
                or settings.changes or len(peer.requests) != len(outputs)
                or any(r.get("reviewed") != digest for r in peer.requests)):
            raise AssertionError((label, len(peer.requests), settings.changes, result.stderr[:180]))
    inspect = json.dumps(dict(op="previewTool", id="units", script=source, input="example"))
    for data in ("words", "lines\n", "other\n" + source, "words\n" + source, "bytes\n" + "x" * 16385):
        settings.installed = "ratchet:count:v1:" + data
        settings.changes = []
        peer.requests = []
        result = subprocess.run(["/engine", "api", inspect], env=env, capture_output=True, timeout=15)
        if (result.returncode != 1 or result.stdout or not result.stderr or settings.changes or peer.requests
                or b"Tool changed" in result.stderr):
            raise AssertionError((data[:20], result.stderr[:180]))
    print("PASS  refused stale count units, noncanonical numbers and wrong synthetic outputs before persistence")


def exercise_recovery(settings, peer, env):
    # Synthetic transcripts only exercise refusals. The positive before
    # and after cases use actual Rattle programs in tests/measure.mjs.
    old, new = "a" * 64, "b" * 64
    script = 'fn transform(s: &str) -> String { s.len().min(255).to_string() }'
    contract = ('#[total] fn zero(n: usize) -> bool ensures { result ≡ eqb n 0 } { n == 0 }\n'
                'fn transform(s: &str) -> String { zero(s.len()).to_string() }')
    card = dict(kind="tool", proof=old, sample="3", example="abc", title="size",
                token="previous", script=script, measurement="bytes", outputCheck="input")
    payload = json.dumps(dict(op="tryTool", id="review", token="previous", input="private-trial" * 23,
                              script="untrusted", measurement="words", proof="f" * 64))

    def answer(value, proof=old):
        return frame(verdict="passed", sha256=proof) + frame(line=str(value)) + frame(done=True)

    lengths = [len(text.encode()) for text in [
        "A short example", "  red\tblue  ", "  red\r\nblue\n", "\u2003élève\tß\n猫\u2003",
        "\u2003café\t 猫\n \r\n\u2003" * 256, "\xa0привет 🌐\r\n\n\xa0" * 320,
    ]]
    one_loss = [answer(n) for n in lengths[:-1] + [255] for _ in range(2)]
    two_losses = [answer(min(n, 255)) for n in lengths for _ in range(2)]
    preview = [answer(n, new) for n in [3, 0, 0, len("  é\n猫\t🌐 é\r\n".encode())]]
    for label, change, replies in [
        ("one loss", {}, one_loss),
        ("unstable", {}, [answer(0), answer(1)]),
        ("old identity", {}, [answer(1, new)]),
        ("interruption", {}, [b""]),
        ("contract", dict(script=contract), []),
        ("repeat repair", dict(recovery={}), []),
        ("no new proof", {}, two_losses + [b""]),
        ("same proof", {}, two_losses + [answer(3)]),
        ("sample changed", {}, two_losses + [answer(5, new)]),
        ("candidate changed", {}, two_losses + preview + [answer(lengths[0])]),
        ("candidate regression", {}, two_losses + preview + [answer(0, new)]),
    ]:
        settings.plan = json.dumps(dict(role="plan", content=json.dumps(dict(card, **change)))) + "\n"
        settings.calls, settings.changes, settings.recovery = [], [], []
        peer.requests, peer.replies = [], [answer(255), *replies]
        result = subprocess.run(["/engine", "api", payload], env=env, capture_output=True, timeout=30)
        if (result.returncode != 1 or result.stdout or b"does not match the selected unit" not in result.stderr
                or settings.calls or len(peer.requests) != len(replies) + 1
                or settings.changes != [("append", "sessions/review")]
                or settings.recovery[0].get("decision") != "previous"
                or settings.recovery[0].get("role") != "error" or "private-trial" in settings.plan):
            raise AssertionError((label, len(peer.requests), settings.changes, result.stderr[:180]))
        for i, request in enumerate(peer.requests):
            expected = old if i <= len(two_losses) else None if i == len(two_losses) + 1 else new
            if request.get("reviewed") != expected or "untrusted" in request["source"]:
                raise AssertionError((label, i, request.get("reviewed")))
    # Stop on the last replay or the sample that must follow it on save.
    canonical = "fn transform(input: &str) -> String { input.len().to_string() }"
    evidence = dict(suite="transform-v1", prior=old, proof=new, operation="bytes", before="111100", after="111111")
    scores = dict(prior=old, before=4, after=6, cases=6)
    ordinary = dict(card, script=canonical, proof=new, token="replacement")
    fixed = dict(ordinary, recovery=scores, recoveryEvidence=evidence)
    replay = [answer(n, new) for n in lengths for _ in range(2)]
    check = dict(op="decidePlan", id="review", token="replacement", decision="recheck", proof=new)
    save = dict(op="decidePlan", id="review", token="replacement", decision="save")
    for label, stored, request, replies in [
        ("ordinary", ordinary, dict(check, recovery=scores, recoveryEvidence=evidence), []),
        ("missing proof", fixed, dict(save, decision="recheck"), []),
        ("stale", fixed, dict(check, proof=old), []),
        ("legacy recheck", dict(ordinary, recovery=scores), check, []),
        ("wrong source", dict(fixed, script=script), check, []),
        ("wrong suite", dict(fixed, recoveryEvidence=dict(evidence, suite="other")), check, []),
        ("wrong operation", dict(fixed, recoveryEvidence=dict(evidence, operation="words")), save, []),
        ("wrong identity", dict(fixed, recoveryEvidence=dict(evidence, proof=old)), check, []),
        ("wrong prior", dict(fixed, recoveryEvidence=dict(evidence, prior=new)), save, []),
        ("wrong total", dict(fixed, recovery=dict(scores, before=3)), check, []),
        ("wrong mask", dict(fixed, recoveryEvidence=dict(evidence, after="111101")), save, []),
        ("invalid mask", dict(fixed, recoveryEvidence=dict(evidence, before="11110?")), check, []),
        ("changed binary", fixed, check, replay[:-1] + [answer(lengths[-1], old)]),
        ("unstable", fixed, check, replay[:-1] + [answer(0, new)]),
        ("regression", fixed, check, replay[:-2] + [answer(0, new)]),
        ("save regression", fixed, save, replay[:-2] + [answer(0, new)]),
        ("save sample", fixed, dict(save, proof=old), replay + [answer(0, new)]),
    ]:
        settings.plan = json.dumps(dict(role="plan", content=json.dumps(stored))) + "\n"
        settings.calls, settings.changes, peer.requests, peer.replies = [], [], [], list(replies)
        result = subprocess.run(["/engine", "api", json.dumps(request)], env=env, capture_output=True, timeout=30)
        if (result.returncode != 1 or result.stdout or not result.stderr or settings.changes or settings.calls
                or len(peer.requests) != len(replies)
                or any(r["mode"] != "run" or r.get("reviewed") != new or canonical not in r["source"]
                       for r in peer.requests)):
            raise AssertionError((label, len(peer.requests), settings.changes, result.stderr[:180]))
    print("PASS  refused stale or forged evidence and failed pinned replays without writes")
    del settings.recovery
    print("PASS  only stable, repeated failures can reach a fresh review with two pinned executables")


def exercise_text_binding(settings, peer, env):
    digest = "d" * 64
    script = "fn transform(input: &str) -> String { input.to_uppercase() }"
    counter = "fn transform(input: &str) -> String { input.len().to_string() }"
    for label, record, source in [
        ("legacy unit", "ratchet:tool:v2:" + digest + ":upper\n", script),
        ("old count", "ratchet:count:v1:upper\n", script),
        ("missing identity", "ratchet:text:v1::upper\n", script),
        ("changed operation", "ratchet:text:v1:" + digest + ":trim\n", script),
        ("count as text", "ratchet:text:v1:" + digest + ":upper\n", counter),
        ("unknown operation", "ratchet:text:v1:" + digest + ":unknown\n", script),
    ]:
        settings.installed = record + source
        settings.calls, settings.changes, peer.requests, peer.replies = [], [], [], []
        payload = json.dumps(dict(op="previewTool", id="units", script=source, input="example"))
        result = subprocess.run(["/engine", "api", payload], env=env, capture_output=True, timeout=15)
        if (result.returncode != 1 or result.stdout or not result.stderr or settings.changes
                or settings.calls or peer.requests):
            raise AssertionError((label, len(peer.requests), settings.changes, result.stderr[:180]))
    for op, input_text, invalid in [
        ("upper", "straße", "STRAßE"),
        ("trim", " \tA  B\t ", "A B"),
        ("spaces", "\u2003A\t\nB \r\n C ", "A  B C"),
    ]:
        tool = 'fn transform(s: &str) -> String { s.to_string() }'
        settings.installed = f"ratchet:text:v1:{digest}:{op}\n{tool}"
        settings.calls, settings.changes, peer.requests = [], [], []
        peer.replies = [frame(verdict="passed", sha256=digest) + frame(line=invalid) + frame(done=True)]
        payload = json.dumps(dict(op="previewTool", id="units", script=tool, input=input_text, textRule="forged"))
        result = subprocess.run(["/engine", "api", payload], env=env, capture_output=True, timeout=15)
        if (result.returncode != 1 or result.stdout or b"selected text operation" not in result.stderr
                or settings.changes or settings.calls or len(peer.requests) != 1
                or peer.requests[0].get("reviewed") != digest):
            raise AssertionError((op, len(peer.requests), settings.changes, result.stderr[:180]))
    print("PASS  stored text checks reject wrong answers, invalid identities and incompatible tool formats")


def main():
    failures = []
    with HTTPServer(("127.0.0.1", 0), TestSettings) as settings, TCPServer(("127.0.0.1", 0), InvalidReply) as peer:
        for server in (settings, peer):
            Thread(target=server.serve_forever, daemon=True).start()
        env = dict(os.environ, RATCHET_DB_URL=f"http://127.0.0.1:{settings.server_port}/rpc",
                   RATCHET_RUNNER=f"127.0.0.1:{peer.server_address[1]}")
        for label, mode, reply in cases():
            peer.reply = reply
            peer.mode = None
            op = "verifyScript" if mode == "verify" else "previewScript"
            request = json.dumps({"op": op, "script": "fn run() {}"})
            result = subprocess.run(["/engine", "api", request], env=env, capture_output=True, timeout=10)
            expected = b"Invalid Rattle verdict." if mode == "verify" else b"Invalid Rattle runner frame."
            if label == "closed before verdict":
                expected = b"Rattle runner stopped before the verdict."
            if label == "execution failure":
                expected = b"Rattle execution failed: program exited"
            if label in ("missing completion", "output resembling completion"):
                expected = b"The Rattle runner stopped execution."
            if peer.mode != mode or result.returncode != 1 or result.stdout or result.stderr.strip() != expected:
                failures.append((label, peer.mode, result.returncode, result.stderr[:120]))
        exercise_previews(settings, peer, env)
        exercise_probes(settings, peer, env)
        exercise_rebuilds(settings, peer, env)
        exercise_scope(settings, peer, env)
        exercise_scope_pins(settings, peer, env)
        exercise_counts(settings, peer, env)
        exercise_recovery(settings, peer, env)
        exercise_text_binding(settings, peer, env)
        for server in (settings, peer):
            server.shutdown()
    if failures:
        raise AssertionError(failures)
    print(f"PASS  rejected {len(list(cases()))} malformed or failed runner exchanges")


if __name__ == "__main__":
    main()
