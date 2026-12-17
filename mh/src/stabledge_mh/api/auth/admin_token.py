"""Internal admin-token guard for ``/v1/pricing`` and other write APIs.

``model-hub`` does not own end-user authentication. Configuration-write
endpoints (``POST/PATCH/DELETE /v1/pricing``,
``POST /v1/image/model-endpoints``) are reachable only on the internal
network and are expected to be called exclusively by
the operator's admin backend. We still require a shared internal token on
every write so that

1. a misconfigured ingress / VPC peering / sidecar cannot expose the
   admin surface unauthenticated;
2. cross-service callers are explicit about being administrative;
3. operations can rotate the token without redeploying network policy.

The token is supplied via either ``Authorization: Bearer <token>`` (so
existing HTTP clients that already speak Bearer just work) or
``X-Model-Hub-Admin-Token: <token>`` (for callers that already use
``Authorization`` for an unrelated user identity). Both header variants
must accept the same configured value; never accept the token as a
query string parameter (it would land in access logs).

The dependency raises :class:`AdminAuthException` for any of three
failure modes — token unconfigured at the server, token missing at the
caller, token mismatch — all of which surface as HTTP 401 through
:mod:`app.api.error_handlers`. We deliberately distinguish
``ADMIN_AUTH_REQUIRED`` (caller forgot to send) from
``ADMIN_AUTH_FAILED`` (caller sent the wrong token) so admin backends
can tell the two apart in their logs without weakening client-facing
messaging.
"""

from __future__ import annotations

import hmac

from fastapi import Header

from stabledge_mh.config.settings import get_settings
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException

ADMIN_TOKEN_HEADER = "X-Model-Hub-Admin-Token"
AUTHORIZATION_HEADER = "Authorization"
_BEARER_PREFIX = "Bearer "


class AdminAuthException(AppBaseException):
    """Raised when the admin-token guard rejects a request.

    ``code`` is one of :class:`ErrorCodeEnum.ADMIN_AUTH_REQUIRED` (caller
    omitted the token) or :class:`ErrorCodeEnum.ADMIN_AUTH_FAILED`
    (token mismatch / server misconfiguration). Both map to HTTP 401 in
    :mod:`app.api.error_handlers`.
    """

    def __init__(self, code: ErrorCodeEnum, message: str) -> None:
        super().__init__(code=code.value, message=message, status_code=401)


def _extract_token(
    bearer_header: str | None,
    custom_header: str | None,
) -> str | None:
    """Pick the first non-empty token from either supported header.

    ``Authorization`` takes precedence so the admin surface plays well
    with HTTP clients that already enforce a Bearer convention; if it
    is absent or non-Bearer we fall back to the custom header. We
    intentionally do not concatenate or compare both — a caller that
    sends a stale value in one header and the right value in the other
    deserves a 401 so the bad credential gets noticed.
    """
    if bearer_header:
        raw = bearer_header.strip()
        if raw.startswith(_BEARER_PREFIX):
            token = raw[len(_BEARER_PREFIX) :].strip()
            if token:
                return token
    if custom_header:
        token = custom_header.strip()
        if token:
            return token
    return None


def optional_admin_token(
    authorization: str | None = Header(default=None, alias=AUTHORIZATION_HEADER),
    x_model_hub_admin_token: str | None = Header(default=None, alias=ADMIN_TOKEN_HEADER),
) -> bool:
    """Best-effort admin gate that never raises.

    Mirrors :func:`require_admin_token` but reports the result as a
    boolean instead of throwing a 401 so endpoints can offer a *public*
    default behaviour and a stricter *admin* behaviour from the same
    route. Used by the public ``GET /v1/model-catalog`` reads, which
    must serve anonymous traffic while still letting the admin console
    see internal / hidden / draft / inactive rows when it carries the
    token.

    The settings lookup, ``Authorization``-vs-custom-header precedence,
    and constant-time comparison match :func:`require_admin_token`
    exactly so the public reads cannot diverge from the write surface
    on what counts as a valid token.
    """
    expected = (get_settings().model_hub_admin_token or "").strip()
    if not expected:
        return False
    presented = _extract_token(authorization, x_model_hub_admin_token)
    if not presented:
        return False
    return hmac.compare_digest(presented, expected)


def require_admin_token(
    authorization: str | None = Header(default=None, alias=AUTHORIZATION_HEADER),
    x_model_hub_admin_token: str | None = Header(default=None, alias=ADMIN_TOKEN_HEADER),
) -> None:
    """FastAPI dependency that enforces the configured admin token.

    The expected value is read on every call (rather than captured at
    import time) so an in-process settings reload — or a test fixture
    that monkey-patches :func:`get_settings` — takes effect immediately.

    :raises AdminAuthException: when the server has no token configured,
        when the request omits the token entirely, or when the
        presented token does not match the configured value.
    """
    settings = get_settings()
    expected = (settings.model_hub_admin_token or "").strip()
    if not expected:
        # Refusing every call is safer than silently allowing all calls
        # when the operator forgot to configure the token. Production
        # ``app/main.py`` startup additionally rejects an empty value
        # for ``APP_ENV=prod`` so this branch should be unreachable
        # outside dev / test.
        raise AdminAuthException(
            ErrorCodeEnum.ADMIN_AUTH_FAILED,
            "model-hub admin token is not configured on the server",
        )
    presented = _extract_token(authorization, x_model_hub_admin_token)
    if not presented:
        raise AdminAuthException(
            ErrorCodeEnum.ADMIN_AUTH_REQUIRED,
            "admin token is required for this endpoint",
        )
    if not hmac.compare_digest(presented, expected):
        raise AdminAuthException(
            ErrorCodeEnum.ADMIN_AUTH_FAILED,
            "admin token does not match",
        )
