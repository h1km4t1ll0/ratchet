"""Local generic passwords for consented sync bundles on macOS.

Use SecItem with the normal macOS user keychain. The CLI has no app-specific
entitlements. Access follows the Keychain ACL for the invoking interpreter.
"""

from contextlib import ExitStack
import ctypes
import re
import sys

from .client import Problem


_SERVICE = b"Ratchet.personal.sync.v1"
_LIMIT = 16 * 1024
_NOT_FOUND = -25300  # errSecItemNotFound
_ERROR = "Could not access the local Ratchet sync item. Check your macOS Keychain."
_P = ctypes.c_void_p
_INDEX = ctypes.c_long  # CFIndex
_STATUS = ctypes.c_int32


def available() -> bool:
    """Platform check only. Access is attempted after consent."""
    return sys.platform == "darwin"


def _library(name):
    return ctypes.CDLL(f"/System/Library/Frameworks/{name}.framework/{name}")


def _bind(lib, name, result, *arguments):
    fn = getattr(lib, name)
    fn.argtypes = arguments
    fn.restype = result
    return fn


def _symbol(lib, name, struct=False):
    # Core Foundation exports callbacks as structs and constants as pointers.
    if struct:
        return ctypes.addressof(ctypes.c_byte.in_dll(lib, name))
    pointer = _P.in_dll(lib, name).value
    if not pointer:
        raise Problem(_ERROR)
    return pointer


def _item(key, operation, data=None):
    if not available() or type(key) is not str or not re.fullmatch(r"[a-f0-9]{64}", key):
        raise Problem("Expected a Ratchet sync item in the local macOS Keychain.")
    if operation in ("put", "update") and (type(data) is not bytes or not 0 < len(data) <= _LIMIT):
        raise Problem("Invalid sync bundle for macOS Keychain.")
    try:
        with ExitStack() as stack:
            cf, sec = _library("CoreFoundation"), _library("Security")
            release = _bind(cf, "CFRelease", None, _P)

            def own(pointer):
                if not pointer:
                    raise Problem(_ERROR)
                stack.callback(release, pointer)
                return pointer

            string = _bind(cf, "CFStringCreateWithCString", _P, _P, ctypes.c_char_p, ctypes.c_uint32)
            utf8 = 0x08000100  # kCFStringEncodingUTF8
            attrs = {
                "kSecClass": _symbol(sec, "kSecClassGenericPassword"),
                "kSecAttrService": own(string(None, _SERVICE, utf8)),
                "kSecAttrAccount": own(string(None, key.encode("ascii"), utf8)),
                "kSecAttrSynchronizable": _symbol(cf, "kCFBooleanFalse"),
            }
            if operation in ("put", "update"):
                create = _bind(cf, "CFDataCreate", _P, _P, ctypes.c_char_p, _INDEX)
                change = {"kSecValueData": own(create(None, data, len(data)))}
                if operation == "put":
                    attrs.update(change)
            elif operation == "read":
                attrs["kSecMatchLimit"] = _symbol(sec, "kSecMatchLimitOne")
                attrs["kSecReturnData"] = _symbol(cf, "kCFBooleanTrue")

            dictionary = _bind(cf, "CFDictionaryCreate", _P, _P, _P, _P, _INDEX, _P, _P)

            def options(fields):
                array = _P * len(fields)
                keys = array(*(_symbol(sec, name) for name in fields))
                values = array(*fields.values())
                return own(dictionary(None, keys, values, len(fields),
                                      _symbol(cf, "kCFTypeDictionaryKeyCallBacks", struct=True),
                                      _symbol(cf, "kCFTypeDictionaryValueCallBacks", struct=True)))

            query = options(attrs)
            if operation == "put":
                # Atomic create only. Never update on errSecDuplicateItem.
                if _bind(sec, "SecItemAdd", _STATUS, _P, _P)(query, None) != 0:
                    raise Problem(_ERROR)
            elif operation == "update":
                # Preserve the item's ACL and binding. A missing item is an
                # error, never a request to create a different one.
                if _bind(sec, "SecItemUpdate", _STATUS, _P, _P)(query, options(change)) != 0:
                    raise Problem(_ERROR)
            elif operation == "delete":
                if _bind(sec, "SecItemDelete", _STATUS, _P)(query) not in (0, _NOT_FOUND):
                    raise Problem(_ERROR)
            elif operation == "read":
                result = _P()
                copy = _bind(sec, "SecItemCopyMatching", _STATUS, _P, ctypes.POINTER(_P))
                if copy(query, ctypes.byref(result)) != 0:
                    raise Problem(_ERROR)
                return _bytes(cf, own(result.value))
    except (OSError, AttributeError, ValueError, TypeError, OverflowError, ctypes.ArgumentError):
        raise Problem(_ERROR) from None


def _bytes(cf, result):
    kind = _bind(cf, "CFGetTypeID", ctypes.c_ulong, _P)(result)
    if kind != _bind(cf, "CFDataGetTypeID", ctypes.c_ulong)():
        raise Problem(_ERROR)
    size = _bind(cf, "CFDataGetLength", _INDEX, _P)(result)
    if not 0 < size <= _LIMIT:
        raise Problem(_ERROR)
    start = _bind(cf, "CFDataGetBytePtr", _P, _P)(result)
    if not start:
        raise Problem(_ERROR)
    return ctypes.string_at(start, size)


def put(key: str, data: bytes) -> None:
    _item(key, "put", data)


def update(key: str, data: bytes) -> None:
    _item(key, "update", data)


def read(key: str) -> bytes:
    return _item(key, "read")


def delete(key: str) -> None:
    _item(key, "delete")
