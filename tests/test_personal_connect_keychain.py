"""Synthetic CoreFoundation and Security functions only. Never open a real keychain."""

import ctypes
from unittest import TestCase
from unittest.mock import Mock, patch

from runtime.personal import connect_keychain as keychain
from runtime.personal.client import Problem


_KEY = "abcd" * 16
_DATA = b"synthetic\x00bundle"


class KeychainTests(TestCase):
    def setUp(self):
        self.cf, self.sec = Mock(), Mock()
        libs = {"CoreFoundation": self.cf, "Security": self.sec}
        self.loader = self.replace(ctypes, "CDLL", side_effect=lambda path: libs[path.split("/")[-1]])
        self.replace(keychain.sys, "platform", "darwin")
        self.symbols = {}
        self.live = {}
        self.replace(keychain, "_symbol", side_effect=self.symbol)
        self.bytes_at = self.replace(ctypes, "string_at", return_value=_DATA)
        self.cf.CFStringCreateWithCString.side_effect = lambda _, text, enc: self.allocate(text.decode())
        self.cf.CFDataCreate.side_effect = lambda _, data, length: self.allocate(data[:length])
        self.cf.CFDictionaryCreate.side_effect = self.dictionary
        self.cf.CFRelease.side_effect = self.live.pop
        self.cf.CFGetTypeID.return_value = self.cf.CFDataGetTypeID.return_value = 41
        self.cf.CFDataGetLength.return_value = len(_DATA)
        self.cf.CFDataGetBytePtr.return_value = 123
        self.sec.SecItemAdd.return_value = 0
        self.sec.SecItemCopyMatching.side_effect = self.copy_item
        self.sec.SecItemDelete.return_value = 0

    def replace(self, module, name, *args, **kwargs):
        replacement = patch.object(module, name, *args, **kwargs)
        self.addCleanup(replacement.stop)
        return replacement.start()

    def symbol(self, library, name, *args, **kwargs):
        self.assertIs(library, self.cf if name.startswith("kCF") else self.sec)
        return self.symbols.setdefault(name, len(self.symbols) + 1)

    def allocate(self, value):
        pointer = 100 + len(self.live)
        self.live[pointer] = value
        return pointer

    def dictionary(self, allocator, keys, values, count, key_callbacks, value_callbacks):
        refs = {pointer: name for name, pointer in self.symbols.items()}
        refs.update(self.live)
        self.query = {refs[keys[i]]: refs[values[i]] for i in range(count)}
        return self.allocate(self.query)

    def copy_item(self, query, result):
        ctypes.cast(result, ctypes.POINTER(ctypes.c_void_p))[0] = self.allocate("result")
        return 0

    def assert_query(self, **extra):
        expected = dict(kSecClass="kSecClassGenericPassword", kSecAttrService="Ratchet.personal.sync.v1",
                        kSecAttrAccount=_KEY, kSecAttrSynchronizable="kCFBooleanFalse")
        self.assertEqual(self.query, dict(expected, **extra))
        self.assertEqual(self.live, {})

    def test_exact_non_sync_queries_and_binary_payload(self):
        self.assertTrue(keychain.available())
        self.loader.assert_not_called()
        self.assertIsNone(keychain.put(_KEY, _DATA))
        self.assert_query(kSecValueData=_DATA)
        self.assertEqual(keychain.read(_KEY), _DATA)
        self.bytes_at.assert_called_once_with(123, len(_DATA))
        self.assert_query(kSecMatchLimit="kSecMatchLimitOne", kSecReturnData="kCFBooleanTrue")
        self.assertIsNone(keychain.delete(_KEY))
        self.assert_query()
        self.sec.SecItemAdd.assert_called_once()
        self.sec.SecItemCopyMatching.assert_called_once()
        self.sec.SecItemDelete.assert_called_once()

    def test_unsupported_system_or_invalid_arguments_never_load_frameworks(self):
        for key in ("", "a" * 63, _KEY.upper(), _KEY + "\n", "z" * 64, None, _KEY.encode()):
            for operation in (keychain.read, keychain.delete, lambda key: keychain.put(key, _DATA),
                              lambda key: keychain.update(key, _DATA)):
                with self.subTest(key=key), self.assertRaises(Problem):
                    operation(key)
        for data in (None, b"", b"x" * 16385, "test", bytearray(_DATA)):
            with self.assertRaises(Problem):
                keychain.put(_KEY, data)
            with self.assertRaises(Problem):
                keychain.update(_KEY, data)
        with patch.object(keychain.sys, "platform", "linux"):
            self.assertFalse(keychain.available())
            for operation in (keychain.read, keychain.delete, lambda key: keychain.put(key, _DATA),
                              lambda key: keychain.update(key, _DATA)):
                with self.assertRaises(Problem):
                    operation(_KEY)
        self.loader.assert_not_called()

    def test_duplicate_add_never_replaces_deletes_or_reads(self):
        self.sec.SecItemAdd.return_value = -25299
        with self.assertRaises(Problem):
            keychain.put(_KEY, _DATA)
        self.sec.SecItemAdd.assert_called_once()
        self.sec.SecItemUpdate.assert_not_called()
        self.sec.SecItemDelete.assert_not_called()
        self.sec.SecItemCopyMatching.assert_not_called()
        self.assertEqual(self.live, {})

    def test_update_changes_only_the_bound_item_data_and_never_creates_a_fallback(self):
        def replace(query, changes):
            self.assertEqual(self.live[query], dict(kSecClass="kSecClassGenericPassword",
                             kSecAttrService="Ratchet.personal.sync.v1", kSecAttrAccount=_KEY,
                             kSecAttrSynchronizable="kCFBooleanFalse"))
            self.assertEqual(self.live[changes], {"kSecValueData": _DATA})
            return 0
        self.sec.SecItemUpdate.side_effect = replace
        self.assertIsNone(keychain.update(_KEY, _DATA))
        self.assertEqual(self.live, {})
        for refusal in (-25300, -25308, -25299):
            self.sec.SecItemUpdate.side_effect = None
            self.sec.SecItemUpdate.return_value = refusal
            with self.assertRaises(Problem) as failure:
                keychain.update(_KEY, _DATA)
            self.assertNotIn(_KEY, str(failure.exception))
            self.assertNotIn("synthetic", str(failure.exception))
            self.assertEqual(self.live, {})
        self.sec.SecItemAdd.assert_not_called()
        self.sec.SecItemDelete.assert_not_called()
        self.sec.SecItemCopyMatching.assert_not_called()

    def test_deletion_missing_is_idempotent_but_denial_is_fatal(self):
        self.sec.SecItemDelete.return_value = -25300
        self.assertIsNone(keychain.delete(_KEY))
        self.sec.SecItemDelete.return_value = -25308
        with self.assertRaises(Problem):
            keychain.delete(_KEY)
        self.assertEqual(self.live, {})

    def test_missing_or_unexpected_results_are_never_dereferenced(self):
        for status in (-25300, -25308, 0):
            with patch.object(self.sec, "SecItemCopyMatching", return_value=status), self.assertRaises(Problem):
                keychain.read(_KEY)
            self.assertEqual(self.live, {})
        for attribute, value in (("CFGetTypeID", 5), ("CFDataGetLength", -1),
                                 ("CFDataGetLength", 0), ("CFDataGetLength", 16385),
                                 ("CFDataGetBytePtr", None)):
            with patch.object(self.cf, attribute, return_value=value), self.assertRaises(Problem):
                keychain.read(_KEY)
            self.assertEqual(self.live, {})
        self.bytes_at.assert_not_called()

    def test_library_and_allocation_errors_are_redacted_and_fail_closed(self):
        for target in (self.loader, self.cf.CFDataCreate, self.cf.CFDictionaryCreate):
            with patch.object(target, "side_effect", OSError("synthetic-secret-marker")):
                with self.assertRaises(Problem) as failure:
                    keychain.put(_KEY, _DATA)
                self.assertNotIn("synthetic", str(failure.exception))
                self.assertNotIn(_KEY, str(failure.exception))
                self.assertEqual(self.live, {})
        with patch.object(self.cf, "CFDataCreate", return_value=None), self.assertRaises(Problem):
            keychain.put(_KEY, _DATA)
        self.assertEqual(self.live, {})
        self.sec.SecItemAdd.assert_not_called()
