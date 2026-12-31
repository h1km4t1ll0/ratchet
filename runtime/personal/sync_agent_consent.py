"""Read-only preflight for installing a login job over an existing sync grant."""

from .client import Problem, Revoked
from .connect_store import browser_bundle, connection, credential
from .sync_api import authenticated
from .sync_poll import _active, identify, state


def ready(store, record):
    """Preview uses local records only. Never open credentials or contact a service."""
    if type(record) is not dict or record.get("running") is not True:
        raise Revoked("Enable sync before installing a login job.")
    store.location()
    _active(store, record)
    if state(store, record)["result"] != "ok":
        raise Problem("Complete a successful sync once or run before installing a login job.")


def verify(store, record):
    """After INSTALL, verify both identities without importing or renewing consent."""
    ready(store, record)
    cfg = record["config"]
    scope = record["source"], cfg["service"]
    bound = connection(store, cfg)
    if (bound or {}).get("binding") != record.get("binding"):
        raise Revoked("Browser connection changed.")

    def credentials():
        # A browser connection has a single atomic bundle, including across a
        # Keychain prompt. Recheck local consent after any such prompt.
        ready(store, record)
        if bound is not None:
            bundle = browser_bundle(store, cfg, bound)
            pair = bundle["ratchet"], bundle["provider"]
        else:
            pair = credential(store, cfg, "ratchet"), credential(store, cfg, "provider")
        ready(store, record)
        return pair

    def check_local():
        if credentials() != (password, provider):
            raise Revoked("Credentials changed during login job verification.")

    password, provider = credentials()
    with authenticated(cfg, password) as local:
        def status():
            current = local.sync("status", *scope)
            if not current["enabled"] or current["consent"] != record["consent"]:
                raise Revoked("Sync consent changed. Review sync status.")
            report = current.get("health")
            if current["checked"] is None or report is not None and report["status"] != "ok":
                raise Problem("Verify a successful sync before installing a login job.")
            return current["version"], current["checked"], current.get("healthRevision")

        original = status()
        check_local()

        def before_read():
            ready(store, record)
            if status() != original:
                raise Problem("Sync changed during login job verification.")
            # A local stop or credential replacement can race an HTTP response.
            check_local()
            # A Keychain prompt may outlive permission from the server.
            # Finish with one local-only check after the fresh status call.
            if bound and bound["backend"] == "keychain":
                if status() != original:
                    raise Problem("Sync changed while checking Keychain access.")
                ready(store, record)

        _, _, _, source = identify(cfg, provider, before_read=before_read, expected=record["account"],
                                   connected=bound is not None, review=True)
        if source != record["source"]:
            raise Revoked("Provider account or source changed.")
        before_read()
    # Logout can overlap a local stop or credential replacement.
    check_local()
