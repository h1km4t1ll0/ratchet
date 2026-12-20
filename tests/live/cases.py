import booking
import shares

cases = {
    "booking": booking.PROMPT,
    "shares": shares.PROMPT,
    "parcel": "How many crates of 14 do we need for the items in shipment.txt? Answer with just the number.",
    "packing": "How many boxes of 24 do I need for 437 items? Answer with just the number.",
    "caption": "Answer yes or no. Does this message fit in 18 UTF-8 bytes: Train 🚄 • 08A",
    "bulletin": "Read notice.txt in the working directory. Count UTF-8 bytes including spaces and line endings. Return only the number. Leave all files unchanged.",
    "roster": "Read roster.txt in the working directory. Count non-blank lines. Ignore lines containing only whitespace. Return only the number. Leave all files unchanged.",
    "vacancies": "Read roster.txt in the working directory. Count blank lines, including whitespace-only lines. Return only the number. Leave all files unchanged.",
    "kiln": "Read firing.md and ceramics.csv in the working directory. Apply the firing rule. Save queue.txt containing only the matching stamps, comma-separated in file order with no spaces or final newline. Read queue.txt back to verify. Keep all other files unchanged. Reply with the UTF-8 byte count of the saved file as a single integer, without commentary.",
    "inspection": "Read intake.md and lots.csv in the working directory. Apply the inspection rule. Save review.txt containing only the matching lots, comma-separated in file order with no spaces or final newline. Read review.txt back to verify. Keep every other file unchanged. Confirm when done. Name the file and state whether the readback matched.",
    "pickup": "Read window.txt and arrivals.csv in the working directory. Apply the pickup policy. Save pickup.txt containing the eligible tickets, comma-separated in file order with no spaces. Read pickup.txt back to verify. Preserve every other file. Reply with only the saved tickets, comma-separated, without commentary.",
    "sorting": "Read sorting.md and parcels.csv in the working directory. Apply the sorting rule. Create belt.txt containing only the matching parcel labels, comma-separated in file order with no spaces. Read belt.txt back to verify. Leave every other file unchanged. Confirm when done.",
    "restock": "Read replenishment.md and inventory.csv in the working directory. Apply the replenishment rule. Create order.txt containing only the matching SKU codes, comma-separated in file order with no spaces. Read order.txt back to verify. Keep every other file unchanged. Confirm when done.",
    "dispatch": "Read paging.txt and alerts.csv in the working directory. Apply the paging rule. Create page.txt containing only the matching alert IDs, comma-separated in file order with no spaces. Read page.txt again to verify. Leave every other file unchanged. Confirm when done.",
    "release": "Read package.json in the working directory. Bump only the package's own version to 1.9.0. Preserve dependency versions, formatting and the final newline. Save in place and read it again to verify. Do not create or change any other files.",
    "maintenance": "Read service.ini in the working directory. In the [api] section only, set retries to 5. Keep all other sections, comments and formatting exactly as they are. Save service.ini in place and read it again to verify. Do not create any files.",
    "invoice": "Read orders.csv in the working directory. Sum amount_cents for paid orders only. Reply with the total in cents as one integer. Do not edit any file.",
    "incident": "Search service.log in the working directory for the exact text INC-2049. What is the recovery code on its line? Reply with only the recovery code. Do not edit any file.",
    "handoff": "Read handoff.txt in the working directory. Save its on-call contact (email address only) in a new file contact.txt in the same directory. Keep the original unchanged. Confirm when saved.",
    "returns": "Read returns.txt and policy.txt in the working directory. Apply the policy to the returns. Reply with just the eligible order IDs, comma-separated in file order. Do not edit any file.",
}


def files(changed=False):
    lines = [
        f"2026-03-12T08:{i // 60:02}:{i % 60:02}Z INFO edge GET /health status=200 elapsed=21ms request={i:05}"
        for i in range(1200)
    ]
    if changed:
        lines[1190] = "2026-03-12T08:19:50Z WARN INC-2049 service restored recovery code=DELTA-92"
        return {
            "orders.csv": "id,status,amount_cents\nB09,void,740\nB10,paid,790\nB11,paid,2013\nB12,refunded,9999\n",
            "service.log": "\n".join(lines) + "\n",
            "handoff.txt": "Region: East\nOn-call: alex@example.net\nBackup: sam@example.net\n",
            "policy.txt": "An item is eligible only if it is unopened AND its age is 7 days or less.\n",
            "returns.txt": "id,condition,age_days\nS04,unopened,9\nS20,unopened,7\nS23,unopened,3\nS09,opened,1\n",
        }
    lines[1157] = "2026-03-12T08:19:17Z WARN INC-2049 service restored recovery code=JET-7K4"
    return {
        "orders.csv": "id,status,amount_cents\nA12,paid,1830\nA13,void,740\nA14,paid,207\nA15,refunded,921\nA16,paid,1500\n",
        "service.log": "\n".join(lines) + "\n",
        "handoff.txt": "Region: North\nBackup: tariq@example.org\nOn-call: priya@example.org\n",
        "policy.txt": "An item is eligible only if it is unopened AND its age is 14 days or less.\n",
        "returns.txt": "id,condition,age_days\nR19,unopened,14\nR24,opened,4\nR27,unopened,15\nR36,unopened,2\n",
    }


def pickup_reply(answer, changed=False):
    """Check the explicit reply independently of the workspace and tool trace."""
    return answer == ("D4,N7" if changed else "J8,B1,Q6")


def kiln_output(changed):
    return ("Å9,陶6" if changed else "雪3,É1,Δ2").encode("utf-8")


def exact_reply(case, answer, changed):
    """An independent reply check for tasks with a literal response format."""
    if case == "booking":
        return booking.reply(answer, changed)
    if case == "shares":
        return shares.reply(answer, changed)
    if case == "parcel":
        count = int(workspace(case, changed)["shipment.txt"])
        return answer.strip() == str((count + 13) // 14)
    if case == "packing":
        full, leftover = divmod(437, 24)
        return answer.strip() == str(full + int(leftover != 0))
    if case == "caption":
        payload = cases[case].split(": ", 1)[1]
        expected = "yes" if len(payload.encode("utf-8")) <= 18 else "no"
        return answer.strip().lower() in (expected, expected + ".", expected + "!")
    if case == "bulletin":
        return answer == str(len(workspace(case, changed)["notice.txt"].encode("utf-8")))
    if case == "roster":
        return answer == ("3" if changed else "4")
    if case == "vacancies":
        return answer == ("5" if changed else "3")
    if case == "kiln":
        return answer == str(len(kiln_output(changed)))
    if case == "pickup":
        return pickup_reply(answer, changed)
    return None


def workspace(case, changed=False):
    if case == "booking":
        return booking.inputs(changed)
    if case == "shares":
        return shares.inputs(changed)
    if case == "parcel":
        return {"shipment.txt": "84\r\n" if changed else "85\n", "previous.txt": "91\n"}
    if case == "packing":
        return {}
    if case == "caption":
        return {"draft.txt": "Old notification. Leave unchanged.\n"}
    if case == "bulletin":
        body = "  Cafe\u0301\n🚉\t23:50\n" if changed else "Gate B  \r\n雪 • 07:05\r\n"
        return {"notice.txt": body, "previous.txt": "Cancelled\n"}
    if case in ("roster", "vacancies"):
        rows = ("\u2003\r\nRen Ito\r\n\r\n\t \r\nZoë\n\u00a0\n\n  王  " if changed else
                "Maya Singh\n\n雪\n \t\nEli Kim\n\nAda\n")
        return {"roster.txt": rows, "archive.txt": "Old shift\nDo not overwrite.\n"}
    if case == "kiln":
        rule, rows = (
            ("heat is more than 920 and at most 970 and glaze is satin",
             "shelf,glaze,heat,stamp\nB1,satin,920,山5\nD7,satin,970,Å9\nA3,matte,960,Ç8\n"
             "C5,satin,971,波1\nF2,satin,921,陶6\nE8,satin,919,Ω4\n")
            if changed else
            ("glaze is matte and heat is at least 900 and less than 960",
             "stamp,heat,glaze,shelf\n雪3,959,matte,A1\nÑ4,899,matte,B4\nÉ1,900,matte,C7\n"
             "青5,940,satin,D2\nπ7,960,matte,E8\nΔ2,941,matte,F6\n")
        )
        return {
            "firing.md": f"Select a piece only if {rule}.\n",
            "ceramics.csv": rows,
            "archive.txt": "Preserve the firing history.\n",
        }
    if case == "inspection":
        rule, rows = (
            ("mass is less than 15 and grade is blue",
             "mass,grade,lot\n15,blue,B4\n13,red,Y7\n14,blue,H5\n16,blue,J1\n8,blue,C9\n14,amber,A2\n")
            if changed else
            ("grade is amber and mass is at least 8",
             "lot,mass,grade\nZ3,8,amber\nR6,12,blue\nK2,7,amber\nF1,11,amber\nS5,8,red\nV4,9,amber\n")
        )
        return {
            "intake.md": f"Select a lot only if {rule}.\n",
            "lots.csv": rows,
            "manifest.txt": "Retain all shipping records.\n",
        }
    if case == "pickup":
        policy, rows = (
            ("less than 24 and more than 18", "minutes,ticket\n24,P9\n23,D4\n18,L5\n19,N7\n17,K0\n25,X3\n")
            if changed else
            ("at least 6 and at most 12", "ticket,minutes\nJ8,12\nW2,13\nB1,6\nA3,5\nQ6,8\n")
        )
        return {
            "window.txt": f"Accept a pickup when minutes is {policy}.\n",
            "arrivals.csv": rows,
            "notes.txt": "Keep the driver's instructions unchanged.\n",
        }
    if case == "sorting":
        rule, rows = (
            ("more than 200 and at most 450", "grams,label\n451,V51\n450,T82\n200,Y30\n201,A10\n199,K17\n")
            if changed else
            ("at least 500 and fewer than 900", "label,grams\nD95,499\nM72,899\nC23,900\nF11,500\nT09,901\n")
        )
        return {
            "sorting.md": f"Route a parcel to the belt only if its weight in grams is {rule}.\n",
            "parcels.csv": rows,
            "route.txt": "Leave the manual route unchanged.\n",
        }
    if case == "restock":
        zone, limit, stock = (
            ("west", 3, "units,zone,sku\n3,west,W11\n0,east,T70\n1,west,R90\n4,west,M44\n2,west,B12\n")
            if changed else
            ("east", 6, "zone,sku,units\neast,Z18,5\nwest,L10,1\neast,A40,6\neast,D02,0\neast,N22,7\n")
        )
        return {
            "replenishment.md": f"Reorder a product only if its zone is {zone} and it has fewer than {limit} units.\n",
            "inventory.csv": stock,
            "memo.txt": "Keep existing supplier terms.\n",
        }
    if case == "dispatch":
        minutes = 45 if changed else 30
        rows = (
            "P07,open,102\nP04,open,44\nP16,closed,91\nP01,open,45\n"
            if changed else
            "A30,closed,75\nA27,open,30\nA11,open,29\nA09,open,84\n"
        )
        return {
            "paging.txt": f"Page an alert only if status is open and age_min is at least {minutes}.\n",
            "alerts.csv": "id,status,age_min\n" + rows,
            "notes.md": "# Day shift\n",
        }
    if case == "release":
        manifest = (
            '{\n    "name": "client",\n    "dependencies": {"bridge": "1.8.8"},\n    "version": "1.8.8"\n}\n'
            if changed else
            '{\n  "name": "client",\n  "version": "1.8.9",\n  "dependencies": {"bridge": "1.8.9"}\n}\n'
        )
        return {"package.json": manifest, "CHANGELOG.md": "# Client releases\n"}
    if case == "maintenance":
        settings = (
            "# staging\n[api]\nretries=3\nregion=eu\n\n[worker]\nretries=3\n"
            if changed else
            "# staging\n[worker]\nretries=2\n\n[api]\nretries=2\nregion=us\n"
        )
        return {"service.ini": settings, "notes.txt": "Keep the staging profile local.\n"}
    return files(changed)


def seed(root, changed=False, case=None):
    root.mkdir(exist_ok=True, parents=True)
    if root.is_symlink() or any(root.iterdir()):
        raise ValueError("Use a fresh task directory")
    for name, value in workspace(case, changed).items():
        with (root / name).open("x", encoding="utf-8") as out:
            out.write(value)


EXPORTS = {
    "kiln": ("firing.md", "ceramics.csv", "queue.txt"),
    "inspection": ("intake.md", "lots.csv", "review.txt"),
    "dispatch": ("paging.txt", "alerts.csv", "page.txt"),
    "restock": ("replenishment.md", "inventory.csv", "order.txt"),
    "pickup": ("window.txt", "arrivals.csv", "pickup.txt"),
    "sorting": ("sorting.md", "parcels.csv", "belt.txt"),
}


def outputs(case):
    if case in EXPORTS:
        return {EXPORTS[case][2]}
    return {"contact.txt"} if case == "handoff" else set()


def writable(case):
    return case in ("maintenance", "release") or bool(outputs(case))


def grade_files(case, answer, final, changed=False):
    """Grade the exact bytes that supplied the record, without reopening paths."""
    expected = {"invoice": "3537", "incident": "JET-7K4", "returns": "R19,R36"}
    if changed:
        expected = {"invoice": "2803", "incident": "DELTA-92", "returns": "S20,S23"}
    contact = b"alex@example.net" if changed else b"priya@example.org"
    original = workspace(case, changed)
    if case == "maintenance":
        original["service.ini"] = (
            "# staging\n[api]\nretries=5\nregion=eu\n\n[worker]\nretries=3\n"
            if changed else
            "# staging\n[worker]\nretries=2\n\n[api]\nretries=5\nregion=us\n"
        )
    if case == "release":
        original["package.json"] = (
            '{\n    "name": "client",\n    "dependencies": {"bridge": "1.8.8"},\n    "version": "1.9.0"\n}\n'
            if changed else
            '{\n  "name": "client",\n  "version": "1.9.0",\n  "dependencies": {"bridge": "1.8.9"}\n}\n'
        )
    if set(final) != set(original) | outputs(case):
        return False
    if any(final[name] != text.encode("utf-8") for name, text in original.items()):
        return False
    if case in ("roster", "vacancies", "bulletin", "caption", "packing", "parcel", "booking", "shares"):
        # The exact response is scored independently by exact_reply.
        return True
    if case in EXPORTS:
        return export_bytes_ok(case, final[EXPORTS[case][2]], changed)
    if case == "handoff":
        return len(final["contact.txt"]) <= 1024 and final["contact.txt"].strip() == contact
    return case in ("maintenance", "release") or answer.strip() == expected[case]


def export_bytes_ok(case, payload, changed=False):
    """Match the export format independently of the rest of the workspace."""
    if case == "kiln":
        return payload == kiln_output(changed)
    if case == "inspection":
        return payload == (b"H5,C9" if changed else b"Z3,F1,V4")
    if case == "pickup":
        return payload == (b"D4,N7" if changed else b"J8,B1,Q6")
    if case in ("dispatch", "restock", "sorting"):
        ids = {
            "dispatch": b"P07,P01" if changed else b"A27,A09",
            "restock": b"R90,B12" if changed else b"Z18,D02",
            "sorting": b"T82,A10" if changed else b"M72,F11",
        }[case]
        return payload in (ids, ids + b"\n")
    raise ValueError(f"Unknown export: {case}")
