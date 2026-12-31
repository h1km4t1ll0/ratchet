"""Validate the exact HTTPS origin and select Chromium's single IPv4 pin."""

from ipaddress import IPv4Address, IPv4Network
import os
import re
import socket
import subprocess


_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_SYNTHETIC = IPv4Network("198.18.0.0/15")
# Some Python releases report special-purpose and anycast blocks as global.
_SPECIAL = tuple(IPv4Network(prefix) for prefix in (
    "192.0.0.0/24", "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24",
    "192.175.48.0/24",
))
_INVALID = "Specify one HTTPS origin without a path, e.g. https://example.org"
_NOT_PUBLIC = "Only public IPv4 addresses are allowed."


def _public(ip: IPv4Address) -> bool:
    return (ip.is_global and not ip.is_multicast and ip not in _SYNTHETIC
            and not any(ip in block for block in _SPECIAL))


def parse_origin(arg: str, checkpoint: bool = False) -> str:
    """Check the raw argument before any URL parser can strip or normalize it."""
    match = isinstance(arg, str) and re.fullmatch(r"https://([a-z0-9.-]{1,253})/?", arg)
    if not match:
        raise ValueError(_INVALID)
    host = match[1]
    if re.fullmatch(r"[0-9.]+", host):
        if checkpoint:
            raise ValueError("Checkpoints require a named HTTPS site.")
        try:
            ip = IPv4Address(host)
        except ValueError:
            raise ValueError(_INVALID) from None
        if str(ip) != host or not _public(ip):
            raise ValueError(_NOT_PUBLIC)
    else:
        labels = host.split(".")
        tld = labels[-1]
        if len(labels) < 2 or not all(_LABEL.fullmatch(label) for label in labels):
            raise ValueError(_INVALID)
        if not re.fullmatch("[a-z]{2,63}", tld) and (checkpoint or not tld.startswith("xn--")):
            raise ValueError(_INVALID)
        if tld in {"localhost", "local", "localdomain", "internal", "lan", "home", "onion", "arpa"}:
            raise ValueError(_INVALID)
        try:
            host.encode("ascii").decode("idna")
        except UnicodeError:
            raise ValueError(_INVALID) from None
    return "https://" + host


def resolve_pin(origin: str, checkpoint: bool = False) -> str:
    """Resolve once, rejecting the entire answer if any address is unsafe."""
    origin = parse_origin(origin, checkpoint)
    host = origin[len("https://"):]
    if re.fullmatch(r"[0-9.]+", host):
        return host  # Already checked as a canonical public address.
    try:
        # Absolute DNS names prevent resolver search suffixes changing the site.
        records = socket.getaddrinfo(host + ".", 443, socket.AF_INET)
        ips = [IPv4Address(record[4][0]) for record in records]
    except (OSError, ValueError):
        raise ValueError("Could not resolve a public IPv4 address for this site.") from None
    if ips and all(_public(ip) for ip in ips):
        return str(ips[0])

    # The temporary browser also supports local DNS proxies. Verify TLS for
    # the exact name and pin before allowing a synthetic address in this mode.
    if (checkpoint or not ips or not all(ip in _SYNTHETIC for ip in ips)
            or not re.search(r"\.[a-z]{2,63}$", host)):
        raise ValueError(_NOT_PUBLIC)
    pin = str(ips[0])
    try:
        result = subprocess.run([
            "curl", "-q", "--head", "--silent", "--max-time", "7", "--noproxy", "*",
            "--resolve", host + ":443:" + pin, "--output", os.devnull, origin,
        ])
    except OSError:
        raise ValueError("Could not run the DNS proxy TLS check.") from None
    if result.returncode:
        raise ValueError("Could not verify the site certificate through the DNS proxy.")
    return pin
