"""Private inbox replies. Synthetic POST responses mirror deploy/postgres/inbox.psql."""

import json
from unittest import TestCase
from unittest.mock import Mock, call, patch

from runtime.telegram.transport import Disconnected, Ratchet, Telegram, Unavailable


OWNER = dict(tenant="studio", username="tester")
ME = dict(OWNER, authenticated=True, role="operator", radarEnabled=True, inboxAvailable=True)
CARD = dict(id="68004322-cd7b-420e-b3d1-5264fda89717", item="6cd2319b-cd7b-410f-af4c-5264fda89718",
            vote=0, seen=True, created=100, title="Match 103", query="car", site="cars.motors.ru",
            url="https://cars.motors.ru/listing/103", replies=[dict(input="Thanks.", answer="Saved.", created=101)])
NEW = dict(input="less like this", answer="I’ll rank similar matches lower.", created=102)
SAVED = dict(CARD, replies=CARD["replies"] + [NEW], vote=-1)
REV = "9a17879a-cd7b-410f-af4c-5264fda89718"
NEXT = "37f67679-cd7b-410f-af4c-5264fda89718"
NONCE = "eafcb566-cd7b-410f-af4c-5264fda89718"


def box(*rows, revision=REV):
    return dict(passive=False, revision=revision, messages=list(rows))


def receipt(**changes):
    return box(dict(SAVED, **changes), revision=NEXT)


def response(data, status=200):
    result = Mock(status=status)
    result.read.return_value = json.dumps({"data": data}).encode()
    return result


class ReplyApiTests(TestCase):
    def setUp(self):
        connection = patch("runtime.telegram.transport.http.client.HTTPConnection")
        self.local = connection.start().return_value
        self.addCleanup(connection.stop)
        self.account = Ratchet(7341, **OWNER)
        self.check = Mock()
        login = response(True)
        login.getheader.return_value = "ratchet_session=" + "a" * 64 + "; HttpOnly"
        self.queue(login, ME)
        self.account.login("fixture")
        self.local.reset_mock()

    def queue(self, *steps):
        self.local.reset_mock()
        self.check.reset_mock()
        self.local.getresponse.side_effect = [response(s) if isinstance(s, dict) else s for s in steps]

    def bodies(self):
        return [json.loads(c.args[2]) for c in self.local.request.call_args_list]

    def reply(self, text=NEW["input"], nonce=NONCE):
        return self.account.reply(CARD["id"], text, nonce, self.check)

    def test_selected_card_only_fresh_revision_and_no_model_or_history_in_request(self):
        other = dict(CARD, id=NEXT, replies=[])
        self.queue(ME, box(other, CARD), box(other, SAVED, revision=NEXT), ME, receipt())
        self.assertEqual(self.reply(), NEW["answer"])
        self.assertEqual(self.check.call_args_list, [call(CARD), call(SAVED)])
        read = dict(op="inbox", action="read", expected=OWNER)
        write = dict(op="inbox", action="reply", expected=OWNER, revision=REV, id=CARD["id"],
                     input=NEW["input"], nonce=NONCE)
        self.assertEqual(self.bodies(), [dict(op="me"), read, write, dict(op="me"), read])

    def test_first_reply_marks_the_delivery_seen_and_ignores_changing_profile_context(self):
        before = dict(CARD, replies=[], seen=False, context=["cars"])
        answer = "You said “private”. I searched for “car” and found a match on cars.motors.ru."
        turn = dict(input="why", answer=answer, created=101)
        saved = dict(before, replies=[turn], seen=True)
        self.queue(ME, box(before), box(saved, revision=NEXT), ME, box(dict(saved, context=[]), revision=NEXT))
        self.assertEqual(self.reply("why"), answer)
        self.assertNotIn("private", str(self.bodies()))

    def test_sql_limits_count_unicode_characters_and_allow_tenth_turn(self):
        history = [dict(input="A\tquestion", answer="First\nsecond", created=n) for n in range(101, 110)]
        text = "🚗" * 500
        answer = "y" * 2000
        saved = receipt(replies=history + [dict(input=text, answer=answer, created=110)], vote=0)
        self.queue(ME, box(dict(CARD, replies=history)), saved, ME, saved)
        self.assertEqual(self.reply(text), answer)
        self.assertEqual(self.bodies()[2]["input"], text)

    def test_absent_or_full_thread_never_posts(self):
        for snapshot in (box(), box(dict(CARD, replies=CARD["replies"] * 10))):
            self.queue(ME, snapshot)
            self.assertIsNone(self.reply())
            self.assertEqual(len(self.bodies()), 2)

    def test_invalid_thread_disconnects_before_write(self):
        prior = CARD["replies"][0]
        for snapshot in [box(CARD, CARD), box(CARD, revision="stale"), box(CARD, revision=None),
                         box(dict(CARD, item="wrong")), box(dict(CARD, replies=None)), box(dict(CARD, replies=[prior] * 11)),
                         *(box(dict(CARD, replies=[turn])) for turn in (
                             1, {}, dict(prior, nonce=NONCE), dict(prior, input="x" * 501),
                             dict(prior, answer="x" * 2001), dict(prior, created=True),
                             dict(prior, created=0), dict(prior, input=" "), dict(prior, answer="\x00")))]:
            self.queue(ME, snapshot)
            with self.assertRaises(Disconnected):
                self.reply()
            self.assertEqual(len(self.bodies()), 2)

    def test_changed_owner_or_revocation_stops_before_read_or_disclosure(self):
        for change in (dict(tenant="other"), dict(username="name"), dict(authenticated=False),
                       dict(role="viewer"), dict(radarEnabled=False), dict(inboxAvailable=False)):
            for prefix in ([], [ME, box(CARD), receipt()]):
                self.queue(*prefix, dict(ME, **change))
                with self.assertRaises(Disconnected):
                    self.reply()
                self.assertEqual(len(self.bodies()), len(prefix) + 1)

    def test_delivery_guard_can_abort_at_write_and_after_verification(self):
        for prefix, effects in (([ME, box(CARD)], [Disconnected()]),
                                ([ME, box(CARD), receipt(), ME, receipt()], [None, Disconnected()])):
            self.queue(*prefix)
            self.check.side_effect = effects
            with self.assertRaises(Disconnected):
                self.reply()
            self.assertEqual(len(self.bodies()), len(prefix))

    def test_ambiguous_write_never_retries_or_reuses_a_previous_answer(self):
        history = CARD["replies"]
        for ambiguous in (TimeoutError("secret"), response("secret", status=400), response("secret", status=500),
                          box(SAVED), box(revision=NEXT), receipt(seen=False), receipt(replies=history),
                          receipt(item=NEXT), receipt(title="Replacement"), receipt(replies=[NEW, NEW]),
                          receipt(replies=history + [dict(NEW, created=99)]),
                          receipt(replies=history + [NEW, NEW]),
                          receipt(replies=history + [dict(NEW, input="another turn")])):
            self.queue(ME, box(CARD), ambiguous)
            with self.assertRaises(Unavailable) as error:
                self.reply()
            self.assertNotIn("secret", str(error.exception))
            self.assertEqual(len(self.bodies()), 3)

    def test_ambiguous_json_does_not_confirm_or_repeat_a_write(self):
        duplicate = response(receipt())
        duplicate.read.return_value = b'{"data":null,' + duplicate.read.return_value[1:]
        self.queue(ME, box(CARD), duplicate)
        with self.assertRaises(Unavailable):
            self.reply()
        self.assertEqual(len(self.bodies()), 3)

    def test_malformed_receipt_or_reread_disconnects_without_exposing_body(self):
        for prefix in ([ME, box(CARD)], [ME, box(CARD), receipt(), ME]):
            for bad in (response("secret", status=401), dict(receipt(), error="secret"),
                        receipt(replies=[dict(NEW, answer=["secret"])])):
                self.queue(*prefix, bad)
                with self.assertRaises(Disconnected) as error:
                    self.reply()
                self.assertNotIn("secret", str(error.exception))
                self.assertEqual(len(self.bodies()), len(prefix) + 1)

    def test_result_must_survive_fresh_read(self):
        for stale in (box(SAVED), box(revision=NEXT), receipt(seen=False), receipt(replies=CARD["replies"]),
                      receipt(replies=CARD["replies"] + [dict(NEW, answer="other answer")]), TimeoutError()):
            self.queue(ME, box(CARD), receipt(), ME, stale)
            with self.assertRaises(Unavailable):
                self.reply()
            self.assertEqual(len(self.bodies()), 5)

    def test_invalid_user_input_never_reaches_transport(self):
        for args in (("", NONCE), ("x" * 501, NONCE), ("ok\x00", NONCE), ("ok", "not a uuid"),
                     ("/retry", NONCE), ("why\nplease", NONCE), (" leading", NONCE)):
            with self.assertRaises(ValueError):
                self.reply(*args)
        self.local.request.assert_not_called()

    def test_contradictory_rating_is_never_confirmed_even_if_read_back(self):
        for change in (dict(vote=0), dict(vote=1), dict(replies=CARD["replies"] + [dict(NEW, answer="Saved.")])):
            self.queue(ME, box(CARD), receipt(**change), ME, receipt(**change))
            with self.assertRaises(Unavailable):
                self.reply()
            self.assertEqual(len([b for b in self.bodies() if b.get("action") == "reply"]), 1)

    @patch("runtime.telegram.transport.http.client.HTTPSConnection")
    def test_contradictory_telegram_update_envelope(self, connection):
        client = Telegram("123456789:" + "test" * 8)
        bad = response(None)
        bad.read.return_value = b'{"ok":true,"result":[],"error_code":401}'
        connection.return_value.getresponse.return_value = bad
        with self.assertRaises(Unavailable):
            client.call("getUpdates")

    def test_vote_still_persists_when_ranking_is_disabled(self):
        off = dict(NEW, answer="Rating saved. You’ve turned off ranking by ratings.")
        saved = receipt(replies=CARD["replies"] + [off])
        self.queue(ME, box(CARD), saved, ME, saved)
        self.assertEqual(self.reply(), off["answer"])
