# A duration from a calendar export

An approved conversion takes a number in a specific unit. The number in the calendar reader is always elapsed **minutes**. The inspector must account for both facts before executing anything.

## Reproduction and criteria

Use a fresh offline administrator chat and the ordinary approval flow. Ask “How many seconds are in 9 hours?” Save the proved program. Ask it to convert five hours and open the inspector on the resulting run. From a separate chat, repeat with minutes as the input unit. Use the same [local export](../tests/browser/event-input.mjs) with an event crossing midnight. This preserves the original minutes case. The hours case checks a different input unit with the same output unit.

| UTC range | Installed rule | Expected result |
| --- | --- | --- |
| 23:50 to 01:10 next day | minutes to seconds | 80 minutes give 4800 seconds |
| 23:50 to 01:10 next day | hours to seconds | Refuse before transmitting an interval |
| 23:50 to 01:50 next day | hours to seconds | 120 minutes give 2 hours and 7200 seconds |

On [3da8abc](https://github.com/h1km4t1ll0/ratchet/tree/3da8abc192460b636f8e5b79f585caf9fb299a00), the second row passed 80 to the hours program. Chromium showed 288000 alongside the approved executable digest. The program had computed the requested multiplication on the wrong input unit. The event actually lasted 4800 seconds.

## Events with an explicit length

Some exports give a start and a length instead of an end time. On [7311902](https://github.com/h1km4t1ll0/ratchet/tree/7311902512cde5d8e4670afa1d293261f92bd69c) the reader accepted a UTC meeting from 23:50 to 01:10 but rejected the equivalent `DURATION:PT1H20M`. Both forms now produce 80 minutes. A second export starting at 23:50 with `DURATION:PT1H35M` ends at 01:25 the following day. Review 95 minutes before sending. The minutes-to-seconds tool returns 5700 seconds.

Use exactly one of `DTEND` and `DURATION`. Only time components of a positive [iCalendar duration](https://www.rfc-editor.org/rfc/rfc5545#section-3.3.6) are supported. Seconds must give an exact whole minute. The reader rejects calendar-day and week components, duplicate end definitions and computed years above 9999. The start must still be a UTC timestamp. All parsing and time arithmetic stay in the browser.

## Boundaries

* The [browser reader](../frontend/hex/event-duration.ts) accepts a single nonrecurring UTC event of up to 16 KiB, with a positive whole number of minutes. It has no account, network or directory access. The picker reads one explicitly chosen export. Event names, addresses, dates and the original file stay out of the API, examples, browser storage and conversation. The reader does not authenticate the export.
* The [profile](../src/custom/event.rt) requires an approved, canonical duration rule. Its source and identifier must match. A calculator named like a converter, a legacy program with no approved digest, and unrelated text, count or packing tools cannot opt in by name. One input unit is 1, 60, 1440 or 10080 minutes. A day means 24 hours. There is no civil-time or rounding rule.
* The inspector shows the derived minutes and the exact operand before a test. Detach discards both and restores the unsent text. Verification sends no event value. Only **Test run** passes the minutes to the engine, alongside the tool identity, script, unit size and installation marker. No permission to schedule or transmit a result is implied.
* The engine reloads the installation, recognizes the source again and checks the requested identity, digest and unit. It rejects noncanonical decimal input and any interval outside the positive 32-bit range. The [Rattle gate](../gate/src/lib.rt) proves that a successful conversion has a positive duration and that multiplying the operand by the input unit reconstructs the exact minute count. The product uses 64 bits. The [runner boundary](../src/hex.rt) separately pins the executable and checks the output through the rule's independent adjacent-unit calculation.
* The proof covers the stated arithmetic. It assumes correct unit metadata and elapsed minutes. File parsing, browser requests, storage, permissions and the mapping from a recognized source to its unit have independent tests.

Run the real [offline installation tests](../tests/integration/event-input.mjs) through the project integration suite with Chromium. The [protocol tests](../tests/receipts/calendar_checks.py) use deliberately inconsistent peers to check all four unit sizes, boundaries, changed identities and incorrect results. The [browser fixtures](../tests/browser/calendar-tools.mjs) can also substitute a stale proof or wrong operand. The [mutation suite](../tests/gate.sh) requires a failed proof for zero duration, truncation, rounding up and ignoring the unit.

## Taking the result to another app

After a successful calendar test the inspector shows the converted amount and localized unit beside **Copy**. For the two-hour case in English the outgoing text is exactly “7200 seconds”. The browser independently reconstructs the duration from the original minutes and checks the canonical unit pair, operand, digest and complete numeric result. A mismatch clears the previous result. This additional check is ordinary TypeScript outside the Rattle proof.

Use the button or focus it and press Enter. The browser writes just the displayed amount and unit to the system clipboard. This action never reads the clipboard, contacts an external service or selects a recipient. Other applications may have access to clipboard contents. A denied or unavailable clipboard leaves the text selected for manual copying. Dismissing the inspector, detaching the event or starting another trial invalidates the control. These actions cannot retract text already copied.

The [Chromium checks](../tests/browser/calendar-copy.mjs) use a disposable browser context and initialize the test clipboard with synthetic data before reading it. They cover keyboard activation, altered identity, an untrusted click, denied writes, exact text and the absence of network requests during copying.
