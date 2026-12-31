"""Bind a single read-only source to its provider account on each sync."""

from contextlib import closing
import http.client
import json
import re
import ssl
from urllib.parse import urlencode

from .client import Problem, Remote, Revoked


_SCOPES = {
    "calendar": {"openid", "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
                 "https://www.googleapis.com/auth/calendar.events.owned.readonly"},
    "drive": {"openid", "https://www.googleapis.com/auth/drive.metadata.readonly"},
}
_DENIED = ("invalid_grant", "invalid_client", "invalid_scope", "unauthorized_client",
           "access_denied", "invalid_token", "deleted_client", "disabled_client")
_LIMIT = 16384


def _unique(pairs):
    record = dict(pairs)
    if len(record) != len(pairs):
        raise Problem("Ambiguous Google authorization response.")
    return record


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
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
        if not isinstance(data, dict):
            raise Problem("Unexpected Google authorization response.")
        if response.status in (400, 403) and data.get("error") in _DENIED:
            raise Revoked("Google denied the grant. Check consent and credentials.")
        if response.status != 200 or "error" in data:
            raise Problem("Google authorization failed.")
        return data


def _refresh(service, credentials):
    grant = _google("oauth2.googleapis.com", "POST", "/token",
                    {"Content-Type": "application/x-www-form-urlencoded"},
                    urlencode(dict(credentials, grant_type="refresh_token")).encode("ascii"))
    token = grant.get("access_token")
    scope = grant.get("scope")
    if (not isinstance(token, str) or not isinstance(grant.get("token_type"), str)
            or grant["token_type"].lower() != "bearer"
            or type(grant.get("expires_in")) is not int or grant["expires_in"] <= 0):
        raise Problem("Invalid Google access token response.")
    # An out-of-band grant has no trusted original scope to fall back to.
    if not isinstance(scope, str) or not scope:
        raise Problem("Could not verify Google permissions.")
    if set(scope.split(" ")) != _SCOPES[service]:
        raise Revoked("Use a separate Google grant with exactly the requested read-only permissions.")
    return token


def authorize(service: str, credentials: dict) -> tuple[Remote, str]:
    """Refresh Google or verify GitHub. Return the immutable subject, never a login or email."""
    fields = {"token"} if service == "github" else {"client_id", "client_secret", "refresh_token"}
    if (service not in ("calendar", "drive", "github") or not isinstance(credentials, dict)
            or set(credentials) != fields or any(not isinstance(value, str) or not re.fullmatch(r"[!-~]{1,4096}", value)
                                                for value in credentials.values())):
        raise Problem("Invalid sync credentials.")
    try:
        if service == "github":
            api = Remote(service, credentials["token"])
            viewer = api.query("query { viewer { id } }", {}).get("viewer")
            subject = viewer.get("id") if isinstance(viewer, dict) else None
        else:
            token = _refresh(service, credentials)
            api = Remote(service, token)  # Validate the bearer token before it enters any header.
            info = _google("openidconnect.googleapis.com", "GET", "/v1/userinfo",
                           {"Authorization": "Bearer " + token})
            subject = info.get("sub")
    except (OSError, ValueError, RecursionError, http.client.HTTPException):
        raise Problem("Could not verify the provider account.") from None
    if not isinstance(subject, str) or not re.fullmatch(r"[A-Za-z0-9._~+/=-]{1,255}", subject):
        raise Problem("Missing or invalid provider account ID.")
    return api, subject
