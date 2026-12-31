"""One-run reply consent, with all terminal input and services in memory."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from unittest import TestCase
from unittest.mock import patch

from runtime.telegram import __main__ as cli


ARGS = ["--tenant", "studio", "--username", "tester", "--telegram-user", "1256"]


class ReplyConsentTests(TestCase):
    def test_explicit_delivery_and_full_flag_names_required(self):
        for flags in (["--allow-replies"], ["--allow-del", "--allow-replies"],
                      ["--allow-delivery", "--allow-rep"], ["--allow-delivery", "--allow-replies=false"]):
            with self.subTest(flags=flags), redirect_stderr(StringIO()), self.assertRaises(SystemExit) as error:
                cli.options(ARGS + flags)
            self.assertEqual(error.exception.code, 2)

    def test_help_describes_optional_reply_scope(self):
        with redirect_stdout(StringIO()) as output, self.assertRaises(SystemExit) as exit_code:
            cli.options(["--help"])
        self.assertEqual(exit_code.exception.code, 0)
        help_text = " ".join(output.getvalue().split())
        self.assertIn("[--allow-replies]", help_text)
        self.assertIn("From Hex", help_text)
        self.assertIn("this run", help_text)
        for command in ("/pause", "/resume", "/status", "/stop"):
            self.assertIn(command, help_text)

    def start(self, enabled):
        args = cli.options(ARGS + ["--allow-delivery"] + (["--allow-replies"] if enabled else []))
        self.assertIs(args.allow_replies, enabled)
        prompts = []

        def prompt(_):
            prompts.append(output.getvalue())
            return "fixture"

        with (redirect_stdout(StringIO()) as output,
              patch("sys.stdin.isatty", return_value=True),
              patch("sys.stdout.isatty", return_value=True),
              patch.object(cli, "secret", side_effect=prompt),
              patch.object(cli, "Ratchet") as account,
              patch.object(cli, "Telegram") as telegram,
              patch.object(cli, "Bridge") as bridge):
            telegram.return_value.call.return_value = dict(is_bot=True, id=4321, username="fixturebot")
            bridge.return_value.stopped = True
            cli.run(args)
        bridge.assert_called_once_with(account.return_value, telegram.return_value, 4321, 1256,
                                       allow_replies=enabled)
        account.return_value.logout.assert_called_once_with()
        return prompts[0], output.getvalue()

    def test_disclose_before_first_prompt_and_reset_on_next_run(self):
        consent, _ = self.start(True)
        for phrase in ("stored locally", "ratings", "car search budget", "brief status",
                       "From Hex", "no model"):
            self.assertIn(phrase, consent)
        _, default = self.start(False)
        self.assertIn("Buttons submit ratings", default)
        self.assertNotIn("replies", default.lower())
        self.assertNotIn("car search budget", default)
