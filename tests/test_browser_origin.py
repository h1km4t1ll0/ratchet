"""Offline checks for the one-site Chromium pairing boundary."""

from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/computer"))
from browser_origin import parse_origin, resolve_pin


def records(*addresses):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in addresses]


class BrowserOrigin(unittest.TestCase):
    def setUp(self):
        lookup = patch("socket.getaddrinfo", return_value=[])
        curl = patch("subprocess.run")
        self.lookup = lookup.start()
        self.curl = curl.start()
        self.addCleanup(lookup.stop)
        self.addCleanup(curl.stop)

    def test_parse_does_not_contact_site(self):
        for host in ("example.org", "sales-2.fixture.test", "fixture.invalid", "xn--bcher-kva.org"):
            origin = "https://" + host
            self.assertEqual(parse_origin(origin + "/", checkpoint=True), origin)
            self.assertEqual(parse_origin(origin), origin)
        self.lookup.assert_not_called()
        self.curl.assert_not_called()

    def test_reject_ambiguous_origins_before_dns(self):
        for arg in (
            None, "", "http://example.org", "HTTPS://example.org", "https://Example.org",
            " https://example.org", "https://example.org\n", "https://ex\tample.org",
            "https://example.org:443", "https://example.org:8443", "https://a:b@example.org",
            "https://@example.org", "https://example.org?", "https://example.org/#",
            "https://example.org/a", "https://example.org//", "https://example.org\\@other.org",
            "https://example%2eorg", "https://example.org.", "https://.example.org",
            "https://a..org", "https://-a.org", "https://a-.org", "https://xn--a.org",
            "https://a_b.org", "https://ümlaut.org", "https://example.123", "https://localhost",
            "https://host.local", "https://host.internal", "https://[::1]", "https://1.2.3",
            "https://01.2.3.4", "https://0x7f.0.0.1", "https://2130706433", "https://127.1",
            "https://" + "a" * 64 + ".org", "https://" + ("a" * 63 + ".") * 4 + "org",
        ):
            for checkpoint in (False, True):
                with self.subTest(arg=arg, checkpoint=checkpoint), self.assertRaises(ValueError):
                    resolve_pin(arg, checkpoint)
        self.lookup.assert_not_called()
        self.curl.assert_not_called()

    def test_checkpoint_requires_a_dns_name_with_alphabetic_tld(self):
        for origin in ("https://1.1.1.1", "https://site.xn--p1ai"):
            self.assertEqual(parse_origin(origin), origin)
            with self.assertRaises(ValueError):
                resolve_pin(origin, checkpoint=True)
        self.assertEqual(resolve_pin("https://1.1.1.1"), "1.1.1.1")
        self.lookup.assert_not_called()
        self.curl.assert_not_called()

    def test_pin_one_of_the_public_answers(self):
        self.lookup.return_value = records("1.1.1.1", "8.8.8.8")
        self.assertEqual(resolve_pin("https://fixture.test", checkpoint=True), "1.1.1.1")
        self.lookup.assert_called_once_with("fixture.test.", 443, socket.AF_INET)
        self.curl.assert_not_called()

    def test_any_special_or_malformed_address_blocks_the_whole_answer(self):
        for ip in (
            "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254",
            "172.16.0.1", "192.0.0.9", "192.0.2.1", "192.31.196.1", "192.52.193.1",
            "192.88.99.1", "192.168.1.1", "192.175.48.1", "198.18.0.1", "198.19.255.255",
            "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.0.0.1", "255.255.255.255",
            "::1", "::ffff:8.8.8.8", "invalid",
        ):
            self.lookup.return_value = records("1.1.1.1", ip)
            for checkpoint in (False, True):
                with self.subTest(ip=ip, checkpoint=checkpoint), self.assertRaises(ValueError):
                    resolve_pin("https://fixture.test", checkpoint)
            with self.subTest(literal=ip), self.assertRaises(ValueError):
                resolve_pin("https://" + ip)
        self.curl.assert_not_called()

    def test_unavailable_dns(self):
        with self.assertRaises(ValueError):
            resolve_pin("https://fixture.test")
        self.lookup.side_effect = socket.gaierror()
        with self.assertRaises(ValueError):
            resolve_pin("https://fixture.test", checkpoint=True)
        self.curl.assert_not_called()

    def test_only_ordinary_named_pairing_can_use_verified_synthetic_dns(self):
        self.lookup.return_value = records("198.18.0.1", "198.19.0.1")
        with self.assertRaises(ValueError):
            resolve_pin("https://fixture.test", checkpoint=True)
        self.curl.assert_not_called()
        self.curl.return_value.returncode = 0
        self.assertEqual(resolve_pin("https://fixture.test"), "198.18.0.1")
        args = self.curl.call_args[0][0]
        self.assertEqual(args[:2], ["curl", "-q"])
        self.assertEqual(args[args.index("--resolve") + 1], "fixture.test:443:198.18.0.1")
        self.assertEqual(args[args.index("--noproxy") + 1], "*")
        self.assertEqual(args[-1], "https://fixture.test")
        self.assertNotIn("--insecure", args)
        self.curl.return_value.returncode = 60
        with self.assertRaises(ValueError):
            resolve_pin("https://fixture.test")
        self.curl.side_effect = FileNotFoundError()
        with self.assertRaises(ValueError):
            resolve_pin("https://fixture.test")


if __name__ == "__main__":
    unittest.main()
