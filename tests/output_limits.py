"""Exercise the compiled engine's offline repair classifier in a disposable directory.

These are dependency and parser tests. A classification of "unchanged" says
nothing about typing or validity of a generated program.
"""

from collections import Counter
from pathlib import Path
import subprocess
import tempfile


def identity(index, result="x"):
    return f"#[total] fn h{index}(x: bool) -> bool ensures {{ result ≡ {result} }} {{ {result} }}\n"


def tool(body):
    return "fn transform(s: &str) -> String { " + body + " }"


def cases():
    # Only the complete compiler-generated adapter may parse a decimal input.
    conversion = """#[total]
fn hours_to_minutes(n: u32) -> u64
    ensures { result ≡ (n * 60) }
{ (n as u64) * 60 }
fn transform(input: &str) -> String { hours_to_minutes(input.parse::<u32>().unwrap_or(0)).to_string() }"""
    yield conversion, True
    for original, changed in [
        ("unwrap_or(0)", "unwrap_or(1)"), ("input.parse", "input.trim().parse"),
        ("<u32>", "<u64>"), ("hours_to_minutes", "new_name"),
        ("* 60 }", "* 61 }"), ("input.parse", '"1".parse'),
    ]:
        yield conversion.replace(original, changed), False
    packing = """#[total]
fn packs_of_13(n: u32) -> u64
    ensures { result ≡ ((n + 12) / 13) }
{ ((n as u64) + 12) / 13 }
fn transform(input: &str) -> String { packs_of_13(input.parse::<u32>().unwrap_or(0)).to_string() }"""
    yield packing, True
    for original, changed in [
        ("+ 12) / 13 }", "+ 11) / 13 }"), ("n + 12", "n + 11"),
        ("packs_of_13", "packs_of_14"), ("packs_of_13", "packs_of_0"),
        ("input.parse", '"1".parse'), ("unwrap_or(0)", "unwrap_or(1)"),
    ]:
        yield packing.replace(original, changed), False
    # Keep the helper count fixed when breaking a single link, so that
    # every bit position, including the high bit, must actually propagate.
    for count in range(1, 19):
        helpers = "".join(identity(i) for i in range(count))
        nested = "s.is_empty()"
        chain = "let a0 = s.is_empty(); "
        for i in range(count):
            nested = f"h{i}({nested})"
            chain += f"let a{i + 1} = h{i}(a{i}); "
        yield helpers + tool(nested + ".to_string()"), count <= 16
        caller = tool(chain + f"a{count}.to_string()")
        yield helpers + caller, count <= 16
        for i in range(count):
            yield helpers.replace(identity(i), identity(i, "false")) + caller, False
            yield helpers + caller.replace(f"h{i}(a{i})", f"a{i}"), False

    # The input occupies one of the tool's 64 binding slots.
    for count in (0, 1, 62, 63, 64, 65):
        bindings = "".join(f"let local{i} = true; " for i in range(count))
        yield identity(1) + tool(bindings + "h1(s.is_empty()).to_string()"), count <= 63
        yield identity(1) + "fn run() { " + bindings + 'println!("{}", h1(true)); }', count <= 64

    # Only one position carries the input and only one occurs in the
    # equation. In particular n1 must not match n10.
    for count in (1, 2, 8, 15, 16, 17):
        params = ", ".join(f"n{i}: bool" for i in range(count))
        for used in range(count):
            helper = f"#[total] fn h({params}) -> bool ensures {{ result ≡ n{used} }} {{ n{used} }}\n"
            for supplied in range(count):
                args = ", ".join("s.is_empty()" if i == supplied else "true" for i in range(count))
                yield helper + tool(f"h({args}).to_string()"), count <= 16 and used == supplied


def main():
    outcomes = Counter()
    with tempfile.TemporaryDirectory() as work:
        for source, accepted in cases():
            for name in ("base.rt", "candidate.rt"):
                (Path(work) / name).write_text(source, encoding="utf-8")
            result = subprocess.run(["/engine", "compare-repair"], cwd=work, capture_output=True, timeout=5)
            actual = result.returncode, result.stdout.strip(), result.stderr.strip()
            expected = (0, b"unchanged", b"") if accepted else (1, b"", b"blocked")
            if actual != expected:
                raise AssertionError((expected, actual, source))
            outcomes[accepted] += 1
    if outcomes != {True: 85, False: 1158}:
        raise AssertionError(outcomes)
    print("PASS  1243 offline helper chains, decimal adapters, binding limits and parameter positions")


if __name__ == "__main__":
    main()
