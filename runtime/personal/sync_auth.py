"""Bind a single read-only source to its provider account on each sync."""

from contextlib import closing
import http.client
import json
import re
import ssl
from urllib.parse import urlencode

from .client import Problem, Remote, Revoked, unique_fields


GOOGLE_SCOPES = {
    "calendar": {"openid", "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
                 "https://www.googleapis.com/auth/calendar.events.owned.readonly"},
    "drive": {"openid", "https://www.googleapis.com/auth/drive.metadata.readonly"},
}
_DENIED = ("invalid_grant", "invalid_client", "invalid_scope", "unauthorized_client",
           "access_denied", "invalid_token", "deleted_client", "disabled_client")
_LIMIT = 16384


def _google(host, method, path, headers, body=None):
    # The token endpoint accepts form data. Never follow a redirect with credentials.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    with closing(http.client.HTTPSConnection(host, timeout=15, context=context)) as conn:
        conn.request(method, path, body=body, headers=headers)
        response = conn.getresponse()
        if response.status == 401:
            raise Revoked("Google access expired or was revoked.")
        if response.status not in (200, 400, 403):
            raise Problem("Google authorization unavailable.")
        raw = response.read(_LIMIT + 1)
        if len(raw) > _LIMIT:
            raise Problem("Google authorization response too large.")
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
        if not isinstance(data, dict):
            raise Problem("Unexpected Google authorization response.")
        if response.status in (400, 403) and data.get("error") in _DENIED:
            raise Revoked("Google denied the grant. Check consent and credentials.")
        if response.status != 200 or "error" in data:
            raise Problem("Google authorization failed.")
        return data


def _subject(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9._~+/=-]{1,255}", value):
        raise Problem("Missing or invalid provider account ID.")
    return value


def _google_access(service, form, connected):
    grant = _google("oauth2.googleapis.com", "POST", "/token",
                    {"Content-Type": "application/x-www-form-urlencoded"},
                    urlencode(form).encode("ascii"))
    token = grant.get("access_token")
    scope = grant.get("scope")
    if (not isinstance(token, str) or not isinstance(grant.get("token_type"), str)
            or grant["token_type"].lower() != "bearer"
            or type(grant.get("expires_in")) is not int or grant["expires_in"] <= 0):
        raise Problem("Invalid Google access token response.")
    # Check actual permissions independently at exchange and on every refresh.
    if not isinstance(scope, str) or not scope:
        raise Problem("Could not verify Google permissions.")
    # Browser grants include the required OIDC email claim. Google may return
    # its URI alias. Existing out-of-band grants keep their original strict set.
    granted = ["email" if value == "https://www.googleapis.com/auth/userinfo.email" else value
               for value in scope.split(" ")]
    expected = GOOGLE_SCOPES[service] | ({"email"} if connected else set())
    if sorted(granted) != sorted(expected):
        raise Revoked("Use a separate Google grant with exactly the requested read-only permissions.")
    if form["grant_type"] == "authorization_code":
        refresh = grant.get("refresh_token")
        if not isinstance(refresh, str) or not re.fullmatch(r"[!-~]{1,4096}", refresh):
            raise Problem("Google did not return a usable refresh token. Check offline consent.")
    return grant


def google_identity(service: str, form: dict, *, connected: bool, before_read=None) -> tuple[Remote, str, str | None]:
    """Bind the bearer to Google UserInfo over TLS. Never trust a browser-supplied identity."""
    try:
        if before_read:
            before_read()
        grant = _google_access(service, form, connected)
        token = grant["access_token"]
        api = Remote(service, token)  # Validate the bearer token before it enters any header.
        if before_read:
            before_read()
        info = _google("openidconnect.googleapis.com", "GET", "/v1/userinfo",
                       {"Authorization": "Bearer " + token})
        return api, _subject(info.get("sub")), grant.get("refresh_token")
    except (OSError, ValueError, RecursionError, http.client.HTTPException):
        raise Problem("Could not verify the provider account.") from None


def check_credentials(service, credentials, *, connected=False):
    fields = {"token"} if service == "github" else {"client_id", "client_secret", "refresh_token"}
    if (service not in ("calendar", "drive", "github") or not isinstance(credentials, dict)
            or set(credentials) != fields or any(not isinstance(value, str) or not re.fullmatch(r"[!-~]{1,4096}", value)
                                                for value in credentials.values())):
        raise Problem("Invalid sync credentials.")
    if connected and service == "github" and not re.fullmatch(r"gho_[A-Za-z0-9._~+/-]{8,4092}={0,2}",
                                                              credentials["token"]):
        raise Revoked("Expected a GitHub OAuth App token.")


def authorize(service: str, credentials: dict, before_read=None, *, connected=False) -> tuple[Remote, str]:
    """Refresh Google or verify GitHub. Return the immutable subject, never a login or email."""
    check_credentials(service, credentials, connected=connected)
    if service != "github":
        api, subject, _ = google_identity(service, dict(credentials, grant_type="refresh_token"),
                                          connected=connected, before_read=before_read)
        return api, subject
    try:
        api = Remote(service, credentials["token"])
        api.before_read = before_read
        viewer = api.query("query { viewer { id } }", {}).get("viewer")
        return api, _subject(viewer.get("id") if isinstance(viewer, dict) else None)
    except (OSError, ValueError, RecursionError, http.client.HTTPException):
        raise Problem("Could not verify the provider account.") from None
