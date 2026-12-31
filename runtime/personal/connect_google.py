"""One Google desktop authorization with a private PKCE verifier."""

import re
import secrets

from .client import Problem, Remote
from .connect_pkce import authorization
from .sync_auth import GOOGLE_SCOPES, authorize, google_identity


def google(service: str, client_id: str, client_secret: str, ask) -> tuple[dict, Remote, str]:
    """Ask the loopback owner for one code. Return only a tested offline grant."""
    if (service not in ("calendar", "drive") or not isinstance(client_id, str)
            or not re.fullmatch(r"[A-Za-z0-9_-]{1,256}\.apps\.googleusercontent\.com", client_id)
            or not isinstance(client_secret, str) or not re.fullmatch(r"[!-~]{1,4096}", client_secret)
            or client_id == client_secret):
        raise Problem("Check the Google Desktop app client ID and secret.")
    scope = "openid email " + " ".join(sorted(GOOGLE_SCOPES[service] - {"openid"}))
    fields = authorization("google", client_id, ask, response_type="code", scope=scope, access_type="offline",
                           prompt="select_account consent", nonce=secrets.token_urlsafe(32))
    form = dict(fields, client_secret=client_secret, grant_type="authorization_code")
    _, original, refresh = google_identity(service, form, connected=True)
    credentials = dict(client_id=client_id, client_secret=client_secret, refresh_token=refresh)
    api, subject = authorize(service, credentials, connected=True)
    if subject != original:
        raise Problem("The Google account changed while connecting. Start again.")
    return credentials, api, subject
