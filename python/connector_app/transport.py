import json
from dataclasses import dataclass, field
from typing import Protocol


@dataclass(frozen=True)
class TransportResponse:
    """One JSON reply. ``headers`` (lower-cased) carry rate-limit state for providers that
    publish it there rather than in the body; adapters that do not care never read it."""

    status: int
    body: dict[str, object]
    headers: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class BinaryResponse:
    """A response whose body is bytes, not JSON (provider resource downloads).

    ``headers`` matters for one provider so far: WeChat's CDN answers an upload with the
    download parameter in ``x-encrypted-param`` and nothing in the body, so dropping headers
    would leave the uploaded bytes unreferenceable.
    """

    status: int
    data: bytes = field(repr=False, default=b"")
    headers: dict[str, str] = field(default_factory=dict)


class ConnectorTransport(Protocol):
    async def request(
        self,
        *,
        method: str,
        endpoint: str,
        headers: dict[str, str],
        body: dict[str, object],
        timeout_seconds: float | None = None,
    ) -> TransportResponse: ...

    async def upload(
        self,
        *,
        endpoint: str,
        headers: dict[str, str],
        fields: dict[str, str],
        file_field: str,
        file_name: str,
        file_bytes: bytes,
        file_mime: str,
    ) -> TransportResponse: ...

    async def download(self, *, endpoint: str, headers: dict[str, str]) -> BinaryResponse: ...

    async def post_bytes(
        self,
        *,
        endpoint: str,
        headers: dict[str, str],
        data: bytes,
    ) -> BinaryResponse: ...


class InMemoryTransport:
    """Deterministic test transport; it never opens a network socket."""

    def __init__(
        self,
        responses: list[TransportResponse] | None = None,
        downloads: list[BinaryResponse] | None = None,
    ) -> None:
        self.requests: list[dict[str, object]] = []
        self.uploads: list[dict[str, object]] = []
        self.downloads: list[dict[str, object]] = []
        self.byte_posts: list[dict[str, object]] = []
        self._responses = list(responses or [TransportResponse(200, {"ok": True})])
        self._downloads = list(downloads or [])

    async def request(
        self,
        *,
        method: str,
        endpoint: str,
        headers: dict[str, str],
        body: dict[str, object],
        timeout_seconds: float | None = None,
    ) -> TransportResponse:
        self.requests.append(
            {
                "method": method,
                "endpoint": endpoint,
                "headers": headers.copy(),
                "body": body.copy(),
                "timeout_seconds": timeout_seconds,
            }
        )
        return self._responses.pop(0)

    async def upload(
        self,
        *,
        endpoint: str,
        headers: dict[str, str],
        fields: dict[str, str],
        file_field: str,
        file_name: str,
        file_bytes: bytes,
        file_mime: str,
    ) -> TransportResponse:
        self.uploads.append(
            {
                "endpoint": endpoint,
                "headers": headers.copy(),
                "fields": fields.copy(),
                "file_field": file_field,
                "file_name": file_name,
                "file_bytes": file_bytes,
                "file_mime": file_mime,
            }
        )
        return self._responses.pop(0)

    async def download(self, *, endpoint: str, headers: dict[str, str]) -> BinaryResponse:
        self.downloads.append({"endpoint": endpoint, "headers": headers.copy()})
        return self._downloads.pop(0) if self._downloads else BinaryResponse(200, b"")

    async def post_bytes(
        self,
        *,
        endpoint: str,
        headers: dict[str, str],
        data: bytes,
    ) -> BinaryResponse:
        self.byte_posts.append({"endpoint": endpoint, "headers": headers.copy(), "data": data})
        return self._downloads.pop(0) if self._downloads else BinaryResponse(200, b"")


class HttpxTransport:
    """Real provider transport.

    Kept as the only place that touches the network so adapters stay unit-testable
    against ``InMemoryTransport``. Provider endpoints may embed the bot token, so
    failures never carry the endpoint into the message.
    """

    def __init__(self, timeout_seconds: float = 30.0, client_options: dict[str, object] | None = None) -> None:
        self._timeout = timeout_seconds
        #: Extra ``httpx.AsyncClient`` options, e.g. an account's proxy (see ``net_proxy``).
        self._client_options = dict(client_options or {})

    async def request(
        self,
        *,
        method: str,
        endpoint: str,
        headers: dict[str, str],
        body: dict[str, object],
        timeout_seconds: float | None = None,
    ) -> TransportResponse:
        """One JSON call.

        ``timeout_seconds`` exists for long polling: WeChat holds ``getupdates`` open for
        ~35s, which the default 30s ceiling would cut short every single round — the socket
        would churn forever and messages would arrive only by luck.
        """
        import httpx

        async with httpx.AsyncClient(timeout=timeout_seconds or self._timeout, **self._client_options) as client:
            response = await client.request(method, endpoint, headers=headers, json=body)
        return TransportResponse(response.status_code, _json_body(response), _headers(response))

    async def upload(
        self,
        *,
        endpoint: str,
        headers: dict[str, str],
        fields: dict[str, str],
        file_field: str,
        file_name: str,
        file_bytes: bytes,
        file_mime: str,
    ) -> TransportResponse:
        """POST multipart/form-data.

        ``content-type`` is deliberately not passed through: httpx has to set it itself so the
        multipart boundary matches the body it generated. An adapter that copied its JSON
        headers here would otherwise send ``application/json`` with a multipart body, and the
        provider's error for that ("invalid request") says nothing about the real cause.
        """
        import httpx

        multipart = {file_field: (file_name, file_bytes, file_mime)}
        async with httpx.AsyncClient(timeout=self._timeout, **self._client_options) as client:
            response = await client.post(
                endpoint,
                headers={key: value for key, value in headers.items() if key.lower() != "content-type"},
                data=fields,
                files=multipart,
            )
        return TransportResponse(response.status_code, _json_body(response), _headers(response))

    async def download(self, *, endpoint: str, headers: dict[str, str]) -> BinaryResponse:
        import httpx

        async with httpx.AsyncClient(timeout=self._timeout, follow_redirects=True, **self._client_options) as client:
            response = await client.get(endpoint, headers=headers)
        return BinaryResponse(response.status_code, response.content, _headers(response))

    async def post_bytes(
        self,
        *,
        endpoint: str,
        headers: dict[str, str],
        data: bytes,
    ) -> BinaryResponse:
        """POST a raw body (no multipart, no JSON) and keep the response headers.

        This is the CDN upload shape: the bytes go up as ``application/octet-stream`` and the
        only thing that comes back is a header naming the object.
        """
        import httpx

        async with httpx.AsyncClient(timeout=self._timeout, follow_redirects=True, **self._client_options) as client:
            response = await client.post(endpoint, headers=headers, content=data)
        return BinaryResponse(response.status_code, response.content, _headers(response))


def _headers(response: object) -> dict[str, str]:
    raw = getattr(response, "headers", {})
    try:
        return {str(key).lower(): str(value) for key, value in raw.items()}
    except AttributeError:
        return {}


def _json_body(response: object) -> dict[str, object]:
    try:
        payload = response.json()  # type: ignore[attr-defined]
    except (json.JSONDecodeError, ValueError):
        return {}
    return payload if isinstance(payload, dict) else {}
