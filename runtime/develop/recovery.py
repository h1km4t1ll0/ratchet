"""Reconstruct an approved mission from host records, never from a saved Git repository."""

from dataclasses import dataclass
import hashlib
import json

from artifacts import DRAFT, directory, read_private, save_private
from session import mission_receipt


def _encode(data):
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()


def _record(metadata, mission, response, diff):
    # Detect mixed runs and incomplete copies. The local user owns the records.
    inputs = [hashlib.sha256(data).hexdigest() for data in (mission, response, diff)]
    digest = hashlib.sha256(_encode([metadata, inputs])).hexdigest()
    return _encode(dict(metadata, checksum=digest))


class Evidence:
    """Keep the original bytes until the verifier finishes, independent of the checkout."""

    def __init__(self, run, receipt, answer, calls):
        self.run = run
        self.receipt = receipt
        self.answer = answer
        self.calls = calls
        self._files = {}
        if receipt is not None:
            self._save("mission.json", json.dumps(receipt, ensure_ascii=False).encode())
        self._save("response.json", json.dumps({"calls": calls, "answer": answer}).encode())

    def _save(self, name, data):
        save_private(self.run / name, data)
        self._files[name] = data

    def checkpoint(self, candidate, goal, diff):
        """Publish the manifest last. A partial write cannot authorize a recheck."""
        raw = diff.encode()
        self._save("change.diff", raw)
        metadata = dict(version=1, draft=self.run.name, base=candidate.base, files=candidate.files,
                        goal=goal, runId=self.receipt["task"]["runId"])
        self.check()
        self._save("recheck.json", _record(metadata, self._files["mission.json"],
                                           self._files["response.json"], raw))

    def match_diff(self, diff, saved):
        raw = diff.encode()
        if self.receipt is None:
            self._save("change.diff", raw)
            return
        expected = saved.diff if saved else self._files["change.diff"]
        if raw != expected:
            raise ValueError("The reconstructed diff differs from the original mission.")
        if saved:
            self._save("change.diff", raw)
        self.check()

    def check(self):
        with directory(self.run.absolute()) as folder:
            for name, data in self._files.items():
                if read_private(folder, name, len(data)) != data:
                    raise ValueError("Review material changed during verification.")

    def retry_target(self, root, candidate, saved):
        # A long verification can outlive the original run directory. Never
        # suggest a command for deleted, damaged or replaced evidence.
        try:
            candidate.check_base()
            if saved is not None:
                return saved.draft if load_at(self.run.parent, saved.draft) == saved else None
            if "recheck.json" in self._files and DRAFT.fullmatch(self.run.name):
                self.check()
                return self.run.name
        except (ValueError, OSError):
            pass
        return None


@dataclass(frozen=True)
class SavedMission:
    draft: str
    base: str
    files: list[str]
    goal: str
    run_id: str
    mission: bytes
    response: bytes
    diff: bytes

    def restore(self, prompt):
        response = json.loads(self.response)
        if (not isinstance(response, dict) or set(response) != {"answer", "calls"}
                or type(response["calls"]) is not int or not 5 <= response["calls"] <= 16):
            raise ValueError("Invalid saved provider usage.")
        receipt = mission_receipt(self.mission, prompt, response["calls"])
        if receipt["task"]["runId"] != self.run_id or receipt["reports"][-1] != response["answer"]:
            raise ValueError("The saved response does not match the reviewed mission.")
        return receipt


def load(root, draft):
    return load_at(root.absolute() / "build/develop", draft)


def load_at(parent, draft):
    """Read one exact draft under the directory selected by the trusted host."""
    if not isinstance(draft, str) or not DRAFT.fullmatch(draft):
        raise ValueError("Choose a draft directory name, such as draft-example.")
    try:
        with directory(parent.absolute() / draft) as folder:
            raw = read_private(folder, "recheck.json", 64 * 1024)
            mission = read_private(folder, "mission.json", 2 * 1024 * 1024)
            response = read_private(folder, "response.json", 512 * 1024)
            diff = read_private(folder, "change.diff", 2 * 1024 * 1024)
        record = json.loads(raw)
        if (isinstance(record, dict) and set(record) == {
                "version", "draft", "base", "files", "goal", "runId", "checksum"}
                and type(record["version"]) is int and record["version"] == 1
                and record["draft"] == draft and isinstance(record["goal"], str)):
            del record["checksum"]
            if raw == _record(record, mission, response, diff):
                return SavedMission(draft, record["base"], record["files"], record["goal"],
                                    record["runId"], mission, response, diff)
    except (OSError, ValueError, RecursionError):
        pass
    raise ValueError("Missing or inconsistent recheck records. Use the original approved mission directory.")
