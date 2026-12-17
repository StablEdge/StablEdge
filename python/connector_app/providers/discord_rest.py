"""Discord REST calls with the rate limiting Discord expects clients to do themselves.

Discord publishes its limits per *bucket* in response headers and answers a client that
ignores them with 429 + ``retry_after``; a client that keeps hitting 429 gets its IP banned
for an hour (Cloudflare), which for a desktop install means "the bot is dead" with no
visible cause. So every call goes through :class:`DiscordRest`, which

* waits out a bucket that the previous response said is exhausted (``remaining == 0``),
* on 429 sleeps ``retry_after`` (per route, or globally when ``global`` is set) and retries,
  a bounded number of times,

The bucket key is the route's *major parameter* (the channel id), which is how Discord
scopes message limits; a slow channel therefore never stalls replies in another one.
"""

import asyncio
import json
import time
from collections.abc import Awaitable, Callable

from connector_app.transport import BinaryResponse, ConnectorTransport, TransportResponse

API_ROOT = "https://discord.com/api/v10"
#: Discord asks bots to identify themselves this way; requests without it may be refused.
USER_AGENT = "DiscordBot (https://stabledge.invalid, 1)"
STATUS_RATE_LIMITED = 429
STATUS_UNAUTHORIZED = 401
#: Retries after 429 for one call; beyond this the delivery fails as retryable.
MAX_RATE_LIMIT_RETRIES = 3
#: Never sleep longer than this for one 429: a longer wait means the Host's own ack timeout
#: has long expired, so the honest answer is "failed, retry later".
MAX_RETRY_AFTER_SECONDS = 10.0
#: Used when a 429 arrives without a usable ``retry_after``.
DEFAULT_RETRY_AFTER_SECONDS = 1.0
HEADER_REMAINING = "x-ratelimit-remaining"
HEADER_RESET_AFTER = "x-ratelimit-reset-after"
GLOBAL_BUCKET = "*"

Sleep = Callable[[float], Awaitable[None]]
Clock = Callable[[], float]


class DiscordRest:
    def __init__(
        self,
        transport: ConnectorTransport,
        token: str,
        *,
        sleep: Sleep = asyncio.sleep,
        clock: Clock = time.monotonic,
    ) -> None:
        # The token lives only here and in the gateway identify payload; never in errors.
        self._transport = transport
        self._token = token
        self._sleep = sleep
        self._clock = clock
        #: bucket key → monotonic time before which nothing may be sent on it.
        self._blocked_until: dict[str, float] = {}

    def headers(self, *, json_body: bool = True) -> dict[str, str]:
        headers = {"authorization": f"Bot {self._token}", "user-agent": USER_AGENT}
        if json_body:
            headers["content-type"] = "application/json"
        return headers

    async def call(
        self,
        method: str,
        path: str,
        body: dict[str, object] | None = None,
        *,
        bucket: str = "",
    ) -> TransportResponse:
        """One JSON call, rate-limit aware. ``bucket`` is the channel id for channel routes."""

        async def send() -> TransportResponse:
            return await self._transport.request(
                method=method,
                endpoint=f"{API_ROOT}{path}",
                headers=self.headers(),
                body=body or {},
            )

        return await self._limited(send, bucket)

    async def upload(
        self,
        path: str,
        *,
        payload: dict[str, object],
        file_name: str,
        file_bytes: bytes,
        file_mime: str,
        bucket: str,
    ) -> TransportResponse:
        """multipart/form-data: ``payload_json`` beside ``files[0]``, as Discord documents."""

        async def send() -> TransportResponse:
            return await self._transport.upload(
                endpoint=f"{API_ROOT}{path}",
                headers=self.headers(json_body=False),
                fields={"payload_json": json.dumps(payload, ensure_ascii=False)},
                file_field="files[0]",
                file_name=file_name,
                file_bytes=file_bytes,
                file_mime=file_mime,
            )

        return await self._limited(send, bucket)

    async def download(self, url: str) -> BinaryResponse:
        """Fetch a signed CDN URL. No token: it must not leak to the CDN host."""
        return await self._transport.download(endpoint=url, headers={"user-agent": USER_AGENT})

    async def _limited(self, send: Callable[[], Awaitable[TransportResponse]], bucket: str) -> TransportResponse:
        response = TransportResponse(STATUS_RATE_LIMITED, {})
        for _ in range(MAX_RATE_LIMIT_RETRIES + 1):
            await self._wait(bucket)
            response = await send()
            self._note(bucket, response)
            if response.status != STATUS_RATE_LIMITED:
                return response
        return response

    async def _wait(self, bucket: str) -> None:
        now = self._clock()
        until = max(self._blocked_until.get(GLOBAL_BUCKET, 0.0), self._blocked_until.get(bucket, 0.0))
        if until > now:
            await self._sleep(min(until - now, MAX_RETRY_AFTER_SECONDS))

    def _note(self, bucket: str, response: TransportResponse) -> None:
        now = self._clock()
        if response.status == STATUS_RATE_LIMITED:
            wait = retry_after(response)
            key = GLOBAL_BUCKET if response.body.get("global") is True else bucket
            self._blocked_until[key] = now + wait
            return
        if response.headers.get(HEADER_REMAINING) == "0":
            reset = _float(response.headers.get(HEADER_RESET_AFTER))
            if reset is not None:
                self._blocked_until[bucket] = now + min(reset, MAX_RETRY_AFTER_SECONDS)


def retry_after(response: TransportResponse) -> float:
    """Seconds to wait after a 429: body ``retry_after`` first, then the header, capped."""
    value = _float(response.body.get("retry_after"))
    if value is None:
        value = _float(response.headers.get("retry-after"))
    if value is None or value < 0:
        value = DEFAULT_RETRY_AFTER_SECONDS
    return min(value, MAX_RETRY_AFTER_SECONDS)


def _float(value: object) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value)
        except ValueError:
            return None
    return None
