"""One private S256 proof and one matching loopback authorization code per sign-in."""

from base64 import urlsafe_b64encode
from hashlib import sha256
import re
import secrets
from urllib.parse import urlencode

from .client import Problem


ENDPOINTS = {
    "google": ("https://accounts.google.com/o/oauth2/v2/auth", "https://accounts.google.com"),
    "github": ("https://github.com/login/oauth/authorize", "https://github.com"),
}


def authorization(provider, client_id, ask, **parameters):
    """Return fields for the token POST, never expose the verifier to the browser."""
    verifier = secrets.token_urlsafe(64)
    challenge = urlsafe_b64encode(sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    bound = None

    def build_url(redirect_uri: str, state: str) -> str:
        nonlocal bound
        if not isinstance(redirect_uri, str):
            raise Problem("Invalid local sign-in redirect.")
        port = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/", redirect_uri)
        if (bound is not None or not port or int(port[1]) > 65535
                or not isinstance(state, str) or not state):
            raise Problem("Invalid local sign-in request.")
        bound = redirect_uri
        return ENDPOINTS[provider][0] + "?" + urlencode(dict(
            parameters, client_id=client_id, redirect_uri=redirect_uri, state=state,
            code_challenge_method="S256", code_challenge=challenge))

    result = ask(build_url)
    if not isinstance(result, tuple) or len(result) != 2:
        raise Problem("Browser sign-in did not complete.")
    code, redirect = result
    if (bound is None or redirect != bound or not isinstance(code, str)
            or not re.fullmatch(r"[!-~]{1,4096}", code)):
        raise Problem("Invalid local sign-in response.")
    return dict(client_id=client_id, code=code, code_verifier=verifier, redirect_uri=bound)
