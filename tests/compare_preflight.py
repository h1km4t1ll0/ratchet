"""Run two reviewed Python helpers in isolation against fixed Python examples."""

import ast
import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile
from typing import Any, Dict

PIN = json.loads((pathlib.Path(__file__).parent / "live/reference.json").read_text(encoding="utf-8"))


def helper(module, name, digest):
    # Load only the named standalone function, without importing the agent,
    # reading its settings or starting any services. Ignore working tree edits.
    path = f"{PIN['package']}/tools/{module}.py"
    code = subprocess.check_output(
        ["git", "--no-replace-objects", "-C", sys.argv[1], "cat-file", "blob", f"{PIN['revision']}:{path}"]
    )
    if hashlib.sha256(code).hexdigest() != digest:
        raise ValueError(f"Unexpected source for {path}")
    tree = ast.parse(code)
    (fn,) = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == name]
    scope = {"pathlib": pathlib, "json": json, "Any": Any, "Dict": Dict}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), path, "exec"), scope)
    return scope[name]


preflight = helper("skill_preflight", "_run_python_syntax_check",
                   "cdb6321c17a534cdf30b0f0e9fea95697ef43f3c1cb9a8fa9a2d5d34173ed14c")
matches = helper("verify", "_expected_matches",
                 "aefcd4ef9d9a0e33ff1ea4a6eb268461940a65372664e1dbd8a0b1ecb160aa26")


def observe(path, expression):
    path.write_text(f"""import sys
def empty(n):
    result = {expression}
    assert result == (n == 0)
    return result

print(str(empty(int(sys.argv[1]))).lower())
""", encoding="utf-8")
    check = preflight(path)
    if check["returncode"] != 0:
        if "SyntaxError" not in check["stderr"]:
            raise RuntimeError(check["stderr"])
        return {"preflight": False, "inputs": []}
    results = []
    for value in (0, 1, 7):
        run = subprocess.run([sys.executable, "-I", str(path), str(value)],
                             capture_output=True, text=True, timeout=5)
        if run.returncode and "AssertionError" not in run.stderr:
            raise RuntimeError(run.stderr)
        results.append(run.returncode == 0 and matches(run.stdout, str(value == 0).lower(), "exact"))
    return {"preflight": True, "inputs": results}


with tempfile.TemporaryDirectory() as work:
    example = pathlib.Path(work) / "empty.py"
    cases = {"initial": "n == 0", "syntax": "n ==", "inverted": "n != 0",
             "edge": "n == 0 or n == 7", "repaired": "n == 0"}
    print(json.dumps({key: observe(example, expr) for key, expr in cases.items()}))
