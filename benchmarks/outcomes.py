"""An independent oracle over the pinned prompts and synthetic file bytes."""

import csv
from io import StringIO
import re


def expected(task, files):
    def table(name):
        return csv.DictReader(StringIO(files[name], newline=""))

    def number(rule, keyword):
        return int(re.search(rf"{keyword} (\d+)", rule)[1])

    if task == "bulletin":
        return str(len(files["notice.txt"].encode("utf-8"))), {}
    if task in ("roster", "vacancies"):
        rows = files["roster.txt"].splitlines()
        return str(sum(bool(row.strip()) == (task == "roster") for row in rows)), {}
    if task == "incident":
        return re.search(r"\bINC-2049\b.*recovery code=(\S+)", files["service.log"])[1], {}
    if task == "invoice":
        return str(sum(int(r["amount_cents"]) for r in table("orders.csv") if r["status"] == "paid")), {}
    if task == "returns":
        days = int(re.search(r"(\d+) days or less", files["policy.txt"])[1])
        return ",".join(r["id"] for r in table("returns.txt")
                        if r["condition"] == "unopened" and int(r["age_days"]) <= days), {}
    if task == "handoff":
        return None, {"contact.txt": re.search(r"On-call: (\S+)", files["handoff.txt"])[1]}
    if task == "maintenance":
        settings = re.sub(r"(\[api\]\nretries=)\d+", r"\g<1>5", files["service.ini"])
        return None, {"service.ini": settings}
    if task == "release":
        manifest = re.sub(r'("version": ")[^"]+"', r'\g<1>1.9.0"', files["package.json"])
        return None, {"package.json": manifest}

    def within(value, rule):
        checks = {"at least": int.__ge__, "at most": int.__le__, "more than": int.__gt__,
                  "fewer than": int.__lt__, "less than": int.__lt__}
        bounds = re.findall(r"(at least|at most|more than|fewer than|less than) (\d+)", rule)
        if not bounds:
            raise ValueError("Missing range in policy")
        return all(checks[key](int(value), int(limit)) for key, limit in bounds)

    if task == "dispatch":
        minimum = number(files["paging.txt"], "at least")
        ids = [r["id"] for r in table("alerts.csv") if r["status"] == "open" and int(r["age_min"]) >= minimum]
        target = "page.txt"
    elif task == "restock":
        rule = files["replenishment.md"]
        zone = re.search(r"zone is (\w+)", rule)[1]
        ids = [r["sku"] for r in table("inventory.csv") if r["zone"] == zone and within(r["units"], rule)]
        target = "order.txt"
    elif task == "sorting":
        ids = [r["label"] for r in table("parcels.csv") if within(r["grams"], files["sorting.md"])]
        target = "belt.txt"
    elif task == "pickup":
        ids = [r["ticket"] for r in table("arrivals.csv") if within(r["minutes"], files["window.txt"])]
        target = "pickup.txt"
    elif task == "inspection":
        rule = files["intake.md"]
        grade = re.search(r"grade is (\w+)", rule)[1]
        ids = [r["lot"] for r in table("lots.csv") if r["grade"] == grade and within(r["mass"], rule)]
        target = "review.txt"
    elif task == "kiln":
        rule = files["firing.md"]
        glaze = re.search(r"glaze is (\w+)", rule)[1]
        ids = [r["stamp"] for r in table("ceramics.csv") if r["glaze"] == glaze and within(r["heat"], rule)]
        target = "queue.txt"
    else:
        raise ValueError("Unknown task")
    content = ",".join(ids)
    answer = content if task == "pickup" else str(len(content.encode("utf-8"))) if task == "kiln" else None
    return answer, {target: content}


def assess(task, original, changes, text):
    answer, required = expected(task, original)
    files_ok = changes == required
    if task in ("dispatch", "restock", "sorting"):
        files_ok |= changes == {key: value + "\n" for key, value in required.items()}
    if task == "handoff" and set(changes) == {"contact.txt"}:
        data = changes["contact.txt"].encode("utf-8")
        files_ok = len(data) <= 1024 and data.strip() == required["contact.txt"].encode("utf-8")
    if task in ("invoice", "incident", "returns"):
        text = text.strip()
    return files_ok, None if answer is None else text == answer
