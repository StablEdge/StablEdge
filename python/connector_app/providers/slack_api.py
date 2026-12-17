"""Slack Web API plumbing: endpoints, auth headers, rate limits and error codes.

Every call goes through :func:`call`, so there is exactly one place that decides what a
Slack ``{"ok": false, "error": ...}`` means for the Host. Error codes are the generic
``CHANNEL_PROVIDER_*`` family shared with other providers — the Host and the settings page
never need to learn a Slack-specific vocabulary.
"""

import asyncio
import json
import sys
from collections.abc import Awaitable, Callable
from urllib.parse import urlencode

from connector_app import net_proxy
from connector_app.providers.base import ProviderPayloadError
from connector_app.transport import ConnectorTransport, TransportResponse

API_ROOT = "https://slack.com/api"
METHOD_AUTH_TEST = "auth.test"
METHOD_CONNECTIONS_OPEN = "apps.connections.open"
METHOD_POST_MESSAGE = "chat.postMessage"
METHOD_UPDATE = "chat.update"
METHOD_UPLOAD_URL = "files.getUploadURLExternal"
METHOD_UPLOAD_COMPLETE = "files.completeUploadExternal"

AUTH_FAILED = "CHANNEL_PROVIDER_AUTH_FAILED"
NETWORK_UNREACHABLE = "CHANNEL_PROVIDER_NETWORK_UNREACHABLE"
TRANSPORT_FAILED = "CHANNEL_PROVIDER_TRANSPORT_FAILED"
SCOPE_MISSING = "CHANNEL_PROVIDER_SCOPE_MISSING"
NOT_IN_CHANNEL = "CHANNEL_PROVIDER_NOT_IN_CHANNEL"
RATE_LIMITED = "CHANNEL_PROVIDER_RATE_LIMITED"
REJECTED = "CHANNEL_PROVIDER_REJECTED"
UPLOAD_FAILED = "CHANNEL_PROVIDER_UPLOAD_FAILED"
DOWNLOAD_FAILED = "CHANNEL_PROVIDER_DOWNLOAD_FAILED"
CREDENTIAL_INVALID = "CHANNEL_PROVIDER_CREDENTIAL_INVALID"

#: Slack ``error`` strings that mean the token itself is no good.
AUTH_ERRORS = frozenset(
    {
        "invalid_auth",
        "not_authed",
        "token_revoked",
        "token_expired",
        "account_inactive",
        "not_allowed_token_type",
        "invalid_token",
    }
)
SCOPE_ERRORS = frozenset({"missing_scope", "no_permission", "restricted_action"})
CHANNEL_ERRORS = frozenset({"not_in_channel", "channel_not_found", "is_archived"})
RATE_LIMIT_ERROR = "ratelimited"

HTTP_TOO_MANY_REQUESTS = 429
HTTP_SERVER_ERROR = 500
RETRY_AFTER_HEADER = "retry-after"
#: A 429 with a short ``Retry-After`` is waited out once; anything longer fails the delivery
#: (retryable) rather than holding the Host's ack waiter past its own deadline.
MAX_INLINE_RETRY_SECONDS = 10.0
DEFAULT_RETRY_AFTER_SECONDS = 1.0

Sleep = Callable[[float], Awaitable[None]]


class SlackApiError(ProviderPayloadError):
    """A refused call. ``str(error)`` is the generic code; ``retryable`` says if trying later helps."""

    def __init__(self, code: str, *, retryable: bool = False, detail: str = "") -> None:
        super().__init__(code)
        self.retryable = retryable
        #: Slack's own ``error`` string, for stderr only (never a token, never a URL).
        self.detail = detail


def bearer(token: str) -> dict[str, str]:
    return {"authorization": f"Bearer {token}", "content-type": "application/json; charset=utf-8"}


def endpoint(method: str, query: dict[str, str] | None = None) -> str:
    suffix = f"?{urlencode(query)}" if query else ""
    return f"{API_ROOT}/{method}{suffix}"


def retry_after(response: TransportResponse) -> float:
    raw = response.headers.get(RETRY_AFTER_HEADER, "")
    try:
        return max(float(raw), 0.0)
    except ValueError:
        return DEFAULT_RETRY_AFTER_SECONDS


def error_for(response: TransportResponse) -> SlackApiError | None:
    """``None`` for success; otherwise the generic error this response amounts to."""
    if response.status == HTTP_TOO_MANY_REQUESTS:
        return SlackApiError(RATE_LIMITED, retryable=True, detail=RATE_LIMIT_ERROR)
    if response.status >= HTTP_SERVER_ERROR:
        return SlackApiError(REJECTED, retryable=True, detail=f"http_{response.status}")
    if response.body.get("ok") is True:
        return None
    detail = response.body.get("error")
    detail = detail if isinstance(detail, str) else f"http_{response.status}"
    if detail in AUTH_ERRORS:
        return SlackApiError(AUTH_FAILED, detail=detail)
    if detail in SCOPE_ERRORS:
        return SlackApiError(SCOPE_MISSING, detail=detail)
    if detail in CHANNEL_ERRORS:
        return SlackApiError(NOT_IN_CHANNEL, detail=detail)
    if detail == RATE_LIMIT_ERROR:
        return SlackApiError(RATE_LIMITED, retryable=True, detail=detail)
    return SlackApiError(REJECTED, detail=detail)


async def call(
    transport: ConnectorTransport,
    token: str,
    method: str,
    body: dict[str, object] | None = None,
    *,
    query: dict[str, str] | None = None,
    sleep: Sleep = asyncio.sleep,
) -> dict[str, object]:
    """One Web API call; returns the body or raises :class:`SlackApiError`.

    ``query`` carries the arguments in the URL instead: the ``files.*`` upload methods do not
    accept a JSON body, and Slack takes query arguments on a POST for every method.
    """
    for attempt in range(2):
        response = await transport.request(
            method="POST",
            endpoint=endpoint(method, query),
            headers=bearer(token),
            body=body or {},
        )
        error = error_for(response)
        if error is None:
            return response.body
        wait = retry_after(response)
        if error.detail == RATE_LIMIT_ERROR and attempt == 0 and wait <= MAX_INLINE_RETRY_SECONDS:
            await sleep(wait)
            continue
        trace(f"{method} refused: {error} ({error.detail})")
        raise error
    raise SlackApiError(RATE_LIMITED, retryable=True, detail=RATE_LIMIT_ERROR)


def parse_credential(secret: str) -> tuple[str, str]:
    """``{"app_token": "xapp-…", "bot_token": "xoxb-…"}`` → ``(app_token, bot_token)``."""
    try:
        parsed = json.loads(secret)
    except json.JSONDecodeError as error:
        raise ProviderPayloadError(CREDENTIAL_INVALID) from error
    app_token = parsed.get("app_token") if isinstance(parsed, dict) else None
    bot_token = parsed.get("bot_token") if isinstance(parsed, dict) else None
    if not isinstance(app_token, str) or not isinstance(bot_token, str) or not app_token or not bot_token:
        raise ProviderPayloadError(CREDENTIAL_INVALID)
    return app_token.strip(), bot_token.strip()


def classify_failure(error: BaseException) -> str:
    """Refused by Slack (its own code) vs never reached Slack vs anything else.

    The split is what the user acts on: "check your proxy" and "replace the token" must never
    look the same on the settings page.
    """
    if isinstance(error, ProviderPayloadError):
        return str(error)
    if net_proxy.is_network_error(error):
        return NETWORK_UNREACHABLE
    return TRANSPORT_FAILED


def trace(message: str) -> None:
    """stderr only: stdout is the frame stream."""
    print(f"[slack] {message}", file=sys.stderr, flush=True)
