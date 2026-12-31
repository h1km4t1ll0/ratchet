"""One GitHub.com OAuth App sign-in for public read-only access."""

from contextlib import closing
import http.client
import json
import re
import ssl
from urllib.parse import urlencode

from .client import Problem, Remote, unique_fields
from .connect_pkce import authorization
from .sync_auth import authorize


_LIMIT = 16384


def _exchange(form):
    """Send secrets only in the POST body to the fixed token endpoint."""
    try:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_default_certs()
        with closing(http.client.HTTPSConnection("github.com", timeout=15, context=context)) as conn:
            headers = {"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded",
                       "User-Agent": "Ratchet-local-preview/1"}
            conn.request("POST", "/login/oauth/access_token", body=urlencode(form).encode("ascii"), headers=headers)
            response = conn.getresponse()
            if response.status != 200:
                raise Problem("GitHub authorization unavailable.")
            raw = response.read(_LIMIT + 1)
            if len(raw) > _LIMIT:
                raise Problem("GitHub authorization response too large.")
            grant = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
    except (OSError, ValueError, RecursionError, http.client.HTTPException):
        raise Problem("Could not verify GitHub authorization.") from None
    if not isinstance(grant, dict) or "error" in grant:
        raise Problem("GitHub authorization failed. Check your OAuth App and callback URL.")
    # Omitting scope may inherit previous grants. GitHub App user tokens also
    # report empty scope even with write permissions, so require OAuth App type.
    token = grant.get("access_token")
    if grant.get("scope") != "" or not isinstance(token, str) or not token.startswith("gho_"):
        raise Problem("Use a dedicated GitHub OAuth App with no previously granted scopes.")
    if (not isinstance(grant.get("token_type"), str) or grant["token_type"].lower() != "bearer"
            or token in form.values()):
        raise Problem("Invalid GitHub access token response.")
    if "expires_in" in grant and (type(grant["expires_in"]) is not int or grant["expires_in"] <= 0):
        raise Problem("Invalid GitHub access token lifetime.")
    return token


def github(client_id: str, client_secret: str, ask) -> tuple[dict, Remote, str]:
    """Bind the unscoped access token to the authenticated GitHub viewer."""
    if (not isinstance(client_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", client_id)
            or not isinstance(client_secret, str) or not re.fullmatch(r"[!-~]{1,4096}", client_secret)
            or client_id == client_secret):
        raise Problem("Check the GitHub OAuth App client ID and secret.")
    fields = authorization("github", client_id, ask, prompt="select_account")
    token = _exchange(dict(fields, client_secret=client_secret))
    credentials = {"token": token}
    api, subject = authorize("github", credentials)
    return credentials, api, subject
