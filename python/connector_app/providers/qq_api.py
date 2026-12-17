"""QQ Bot OpenAPI plumbing: endpoints, the app access token, and error classification.

The token is the only credential that ever leaves this process, and only as an
``Authorization`` header (``QQBot <token>``) or inside the gateway Identify frame. The
AppSecret itself is sent to ``getAppAccessToken`` and nowhere else.

QQ reports business errors with HTTP 200 and a ``code`` in the body, so a 2xx status alone
never means success here. Two failure classes matter to the rest of the connector and get
distinct error codes: a refused credential (the user must fix the AppID / AppSecret) and
everything else (retry later). Network failures are not caught here at all; they surface as
exceptions and the caller reports them as ``CHANNEL_PROVIDER_TRANSPORT_FAILED``.
"""

import time
from collections.abc import Callable

from connector_app.providers.base import ProviderPayloadError
from connector_app.transport import ConnectorTransport, TransportResponse

TOKEN_ENDPOINT = "https://bots.qq.com/app/getAppAccessToken"
#: OpenAPI host used by the official plugin and botpy. The 10-26 changelog mentions a unified
#: ``api.bot.qq.com``; confirm during the live test before switching.
API_ROOT = "https://api.sgroup.qq.com"
GATEWAY_PATH = "/gateway"
AUTH_SCHEME = "QQBot"

#: Renew this long before expiry. QQ hands out a *new* token only inside the last 60s, so the
#: margin must exceed 60s or a refresh would just return the token that is about to die.
TOKEN_REFRESH_MARGIN_S = 120
#: ``expires_in`` when QQ omits it or sends something unreadable.
DEFAULT_TOKEN_LIFETIME_S = 7200
#: Never cache a token for less than this, so a tiny ``expires_in`` cannot cause a refresh storm.
MIN_TOKEN_CACHE_S = 30

ERROR_AUTH = "CHANNEL_PROVIDER_QQ_AUTH"
ERROR_API = "CHANNEL_PROVIDER_QQ_ERROR"
ERROR_UPLOAD_FAILED = "CHANNEL_PROVIDER_QQ_UPLOAD_FAILED"
ERROR_MEDIA_TOO_LARGE = "CHANNEL_PROVIDER_QQ_MEDIA_TOO_LARGE"
ERROR_DOWNLOAD_FAILED = "CHANNEL_PROVIDER_QQ_DOWNLOAD_FAILED"
#: Generic codes shared with the Host (not QQ-specific: any provider with a passive-reply
#: window reports these, and the Host turns them into a desktop notice).
ERROR_REPLY_WINDOW_EXPIRED = "CHANNEL_REPLY_WINDOW_EXPIRED"
ERROR_REPLY_QUOTA_EXHAUSTED = "CHANNEL_REPLY_QUOTA_EXHAUSTED"

HTTP_UNAUTHORIZED = 401
HTTP_TOO_MANY_REQUESTS = 429
HTTP_SERVER_ERROR = 500

Clock = Callable[[], float]


class QQAuthError(ProviderPayloadError):
    """QQ refused the AppID / AppSecret (or the token derived from them)."""

    def __init__(self) -> None:
        super().__init__(ERROR_AUTH)


def is_retryable(status: int) -> bool:
    return status == HTTP_TOO_MANY_REQUESTS or status >= HTTP_SERVER_ERROR


def business_ok(response: TransportResponse) -> bool:
    """2xx *and* no non-zero ``code`` in the body."""
    code = response.body.get("code")
    return 200 <= response.status < 300 and (code is None or code == 0)


class QQToken:
    """App access token, cached until :data:`TOKEN_REFRESH_MARGIN_S` before it expires."""

    def __init__(self, transport: ConnectorTransport, app_id: str, app_secret: str, clock: Clock = time.time) -> None:
        self._transport = transport
        # Credentials stay private: never rendered into frames, errors or repr.
        self._app_id = app_id
        self._app_secret = app_secret
        self._clock = clock
        self._token = ""
        self._refresh_at = 0.0

    async def get(self) -> str:
        if self._token and self._clock() < self._refresh_at:
            return self._token
        response = await self._transport.request(
            method="POST",
            endpoint=TOKEN_ENDPOINT,
            headers={"content-type": "application/json"},
            body={"appId": self._app_id, "clientSecret": self._app_secret},
        )
        token = response.body.get("access_token")
        if is_retryable(response.status):
            raise ProviderPayloadError(ERROR_API)
        if not business_ok(response) or not isinstance(token, str) or not token:
            raise QQAuthError()
        self._token = token
        self._refresh_at = self._clock() + max(_lifetime(response.body) - TOKEN_REFRESH_MARGIN_S, MIN_TOKEN_CACHE_S)
        return token

    def invalidate(self) -> None:
        self._token = ""
        self._refresh_at = 0.0


def _lifetime(body: dict[str, object]) -> int:
    """``expires_in`` arrives as a *string* of seconds; accept an int too."""
    raw = body.get("expires_in")
    try:
        value = int(raw) if isinstance(raw, (str, int)) else 0
    except ValueError:
        value = 0
    return value if value > 0 else DEFAULT_TOKEN_LIFETIME_S


class QQApi:
    """Authenticated OpenAPI calls; a 401 drops the cached token and raises :class:`QQAuthError`."""

    def __init__(self, transport: ConnectorTransport, token: QQToken, api_root: str = API_ROOT) -> None:
        self._transport = transport
        self._token = token
        self._root = api_root

    async def headers(self) -> dict[str, str]:
        return {"authorization": f"{AUTH_SCHEME} {await self._token.get()}", "content-type": "application/json"}

    async def call(self, method: str, path: str, body: dict[str, object] | None = None) -> TransportResponse:
        response = await self._transport.request(
            method=method,
            endpoint=f"{self._root}{path}",
            headers=await self.headers(),
            body=body or {},
        )
        if response.status == HTTP_UNAUTHORIZED:
            self._token.invalidate()
            raise QQAuthError()
        return response

    async def upload_image(
        self, path: str, fields: dict[str, str], name: str, data: bytes, mime: str
    ) -> TransportResponse:
        """Multipart image post (guild channels have no ``/files`` endpoint)."""
        response = await self._transport.upload(
            endpoint=f"{self._root}{path}",
            headers=await self.headers(),
            fields=fields,
            file_field="file_image",
            file_name=name,
            file_bytes=data,
            file_mime=mime,
        )
        if response.status == HTTP_UNAUTHORIZED:
            self._token.invalidate()
            raise QQAuthError()
        return response

    async def gateway_url(self) -> str:
        response = await self.call("GET", GATEWAY_PATH)
        url = response.body.get("url")
        if not business_ok(response) or not isinstance(url, str) or not url:
            raise ProviderPayloadError(ERROR_API)
        return url

    async def identify_token(self) -> str:
        return f"{AUTH_SCHEME} {await self._token.get()}"

    def invalidate_token(self) -> None:
        self._token.invalidate()
