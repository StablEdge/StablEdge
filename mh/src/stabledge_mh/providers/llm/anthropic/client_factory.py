"""
Anthropic-Messages-compatible HTTP client using httpx instead of the SDK.

Replaces ``AsyncAnthropic`` SDK usage with direct httpx calls so that we have
full control over HTTP headers (auth scheme, ``anthropic-version``, etc.)
per-provider.  The :func:`auth_mapping.is_bearer_auth` and
:func:`auth_mapping.get_extra_headers` provide the correct header set for
each vendor.

Public API of :class:`AnthropicProviderClient` is unchanged — callers still
call ``messages_create()`` and ``messages_stream_generate()``.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, AsyncIterator

from stabledge_mh.config.constants import MODEL_HUB_UPSTREAM_CONNECT_TIMEOUT_SECONDS
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.domain.models.provider_credential import AnthropicApiAuth
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.llm.anthropic.auth_mapping import get_extra_headers
from stabledge_mh.providers.llm.anthropic.tool_schema import (
    normalize_anthropic_tool_choice,
    normalize_anthropic_tools,
)
from stabledge_mh.providers.llm.max_tokens_policy import required_max_tokens

logger = get_logger("model_hub.anthropic_client")


def _split_timeout(timeout_seconds: float) -> Any:
    """Build an httpx timeout with a fast connect and ``read=timeout_seconds``.

    ``read`` doubles as the silent-think budget so a long byte-silent thinking
    phase is not cut at the (previously single-scalar) connect-sized timeout.
    """
    import httpx

    return httpx.Timeout(timeout_seconds, connect=MODEL_HUB_UPSTREAM_CONNECT_TIMEOUT_SECONDS)


def _resolve_anthropic_messages_post_url(base_url: str) -> str:
    """
    Build the POST URL for Anthropic Messages (``…/v1/messages``).

    Typical credential ``base_url`` is the gateway root **without** the final
    segment, e.g.
    ``https://gateway.example.com/v2/gws/{id}/anthropic`` — this helper
    appends ``/v1/messages``.

    Operators sometimes paste the full documented URL including ``/v1/messages``;
    in that case the suffix is **not** duplicated. Some relay vendors expose a
    complete Anthropic-compatible POST endpoint under a different terminal path
    (for example ``/v1/cc-anthropic``); those are also treated as complete
    endpoints.
    """

    b = base_url.strip().rstrip("/")
    if not b:
        return "/v1/messages"
    suffix = "/v1/messages"
    if len(b) >= len(suffix) and b.lower().endswith(suffix.lower()):
        return b
    relay_suffix = "/v1/cc-anthropic"
    if len(b) >= len(relay_suffix) and b.lower().endswith(relay_suffix.lower()):
        return b
    return f"{b}{suffix}"


def _raise_for_status_with_body(response: Any) -> None:
    """
    Raise an HTTP error that includes the upstream response body.

    httpx's default ``raise_for_status`` only includes status and URL, which hides
    provider validation details such as DashScope's JSON error payload.
    """
    if response.status_code < 400:
        return
    try:
        body = response.text
    except Exception:
        body = ""
    message = str(response)
    if body:
        message = f"{message}: {body}"
    try:
        response.raise_for_status()
    except Exception as exc:
        error = RuntimeError(message)
        setattr(error, "status_code", response.status_code)
        raise error from exc
    error = RuntimeError(message)
    setattr(error, "status_code", response.status_code)
    raise error


@dataclass(slots=True)
class AnthropicProviderClient:
    """
    Thin HTTP client for Anthropic-Messages-compatible APIs using ``httpx``.

    Unlike the official ``AsyncAnthropic`` SDK this class gives us full control
    over the request headers so that each vendor (DeepSeek, Qwen, MiniMax, …) gets
    the correct auth scheme (``x-api-key`` vs ``Authorization: Bearer``) and
    any required extra headers (e.g. ``anthropic-version``).

    :ivar api_key: secret token, format depends on ``auth_style``.
    :ivar timeout_seconds: HTTP timeout for both JSON and streaming calls.
    :ivar base_url: Messages endpoint root (vendor prepends ``/v1/messages`` unless the URL already ends with that path).
    :ivar auth_style: ``x_api_key`` → ``x-api-key`` header; ``bearer`` → ``Authorization: Bearer``.
    :ivar anthropic_version: value for the ``anthropic-version`` request header.
    """

    api_key: str
    timeout_seconds: int
    base_url: str
    auth_style: AnthropicApiAuth = "x_api_key"
    anthropic_version: str = "2023-06-01"
    _provider: Any = field(init=False, repr=False)

    def __post_init__(self) -> None:
        """
        Verify httpx is available (no SDK dependency needed).
        """
        try:
            import httpx  # noqa: F401 — availability check only
        except ModuleNotFoundError as exc:
            raise RuntimeError(
                "httpx is required for Anthropic-Messages-compatible provider calls. "
                "Install it with `pip install httpx`."
            ) from exc

    def _build_headers(self) -> dict[str, str]:
        """
        Build the full HTTP headers dict for this provider + auth style.

        Auth header is derived from ``self.auth_style``:
        - ``x_api_key`` → ``x-api-key: {api_key}``
        - ``bearer``    → ``Authorization: Bearer {api_key}``

        Plus the provider's extra headers (e.g. ``anthropic-version``).

        :return: complete headers dict ready to pass to ``httpx``.
        """
        headers: dict[str, str] = {
            "content-type": "application/json",
            "accept": "application/json",
        }
        if self.auth_style == "bearer":
            headers["authorization"] = f"Bearer {self.api_key}"
        else:
            headers["x-api-key"] = self.api_key
        # Merge per-provider extra headers (e.g. anthropic-version)
        extra = get_extra_headers(self._provider)
        headers.update(extra)
        return headers

    # -------------------------------------------------------------------------
    # Non-streaming
    # -------------------------------------------------------------------------

    async def messages_create(
        self,
        model: str,
        messages: list[dict[str, Any]],
        temperature: float | None = None,
        max_tokens: int | None = None,
        system: str | list[dict[str, Any]] | None = None,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | dict[str, Any] | None = None,
        thinking: dict[str, Any] | None = None,
        stream: bool | None = None,
        top_p: float | None = None,
        stop_sequences: list[str] | None = None,
        metadata: dict[str, Any] | None = None,
        cache_control: dict[str, Any] | None = None,
        output_config: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """
        Call ``POST`` at :func:`_resolve_anthropic_messages_post_url` with a JSON body and return parsed JSON.

        :param model: upstream model id.
        :param messages: Anthropic-shaped messages array.
        :param temperature: optional sampling temperature.
        :param max_tokens: cap on generated tokens; required by the protocol, so
            ``None`` sends :func:`required_max_tokens` (P-036b).
        :param system: optional string or content block list.
        :param tools: optional tool definitions.
        :param tool_choice: optional tool selection policy.
        :param thinking: optional extended thinking configuration.
        :param stream: forwarded to the API when set.
        :param top_p: optional nucleus sampling.
        :param stop_sequences: optional list of stop strings.
        :param metadata: optional metadata bag forwarded to the vendor.
        :return: parsed JSON dict of the message response.
        :raises: ``httpx`` HTTP errors propagated as exceptions.
        """
        import httpx

        request_body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "max_tokens": required_max_tokens(max_tokens),
        }
        if temperature is not None:
            request_body["temperature"] = temperature
        if system is not None:
            request_body["system"] = system
        if tools is not None:
            request_body["tools"] = normalize_anthropic_tools(tools)
        if tool_choice is not None:
            request_body["tool_choice"] = normalize_anthropic_tool_choice(tool_choice)
        if thinking is not None:
            request_body["thinking"] = thinking
        if stream is not None:
            request_body["stream"] = stream
        if top_p is not None:
            request_body["top_p"] = top_p
        if stop_sequences is not None:
            request_body["stop_sequences"] = stop_sequences
        if metadata is not None:
            request_body["metadata"] = metadata
        if cache_control is not None:
            request_body["cache_control"] = cache_control
        if output_config:
            request_body["output_config"] = output_config

        headers = self._build_headers()

        request_url = _resolve_anthropic_messages_post_url(self.base_url)
        logger.info(
            "upstream request start provider_protocol=anthropic endpoint=messages method=POST url=%s model=%s",
            request_url,
            model,
        )

        async with httpx.AsyncClient(timeout=_split_timeout(self.timeout_seconds)) as client:
            response = await client.post(
                request_url,
                headers=headers,
                json=request_body,
            )
            _raise_for_status_with_body(response)
            return response.json()

    # -------------------------------------------------------------------------
    # Streaming (SSE)
    # -------------------------------------------------------------------------

    async def messages_stream_generate(
        self,
        model: str,
        messages: list[dict[str, Any]],
        temperature: float | None = None,
        max_tokens: int | None = None,
        system: str | list[dict[str, Any]] | None = None,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | dict[str, Any] | None = None,
        thinking: dict[str, Any] | None = None,
        stream: bool | None = None,
        top_p: float | None = None,
        stop_sequences: list[str] | None = None,
        metadata: dict[str, Any] | None = None,
        cache_control: dict[str, Any] | None = None,
        output_config: dict[str, Any] | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """
        Stream ``POST`` at :func:`_resolve_anthropic_messages_post_url` with ``stream: true``.

        Yields parsed JSON event dicts from the SSE ``data:`` lines.  The caller
        receives the raw iterator and is responsible for wrapping it in SSE framing.

        :param model: upstream model id.
        :param messages: Anthropic-shaped messages array.
        :param temperature: optional sampling temperature.
        :param max_tokens: cap on generated tokens; required by the protocol, so
            ``None`` sends :func:`required_max_tokens` (P-036b).
        :param system: optional string or content block list.
        :param tools: optional tool definitions.
        :param tool_choice: optional tool selection policy.
        :param thinking: optional extended thinking configuration.
        :param stream: ``True`` is forced since this is the streaming path.
        :param top_p: optional nucleus sampling.
        :param stop_sequences: optional list of stop strings.
        :param metadata: optional metadata bag forwarded to the vendor.
        :return: async iterator of parsed JSON event dicts.
        """
        import httpx

        request_body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "max_tokens": required_max_tokens(max_tokens),
            "stream": True,
        }
        if temperature is not None:
            request_body["temperature"] = temperature
        if system is not None:
            request_body["system"] = system
        if tools is not None:
            request_body["tools"] = normalize_anthropic_tools(tools)
        if tool_choice is not None:
            request_body["tool_choice"] = normalize_anthropic_tool_choice(tool_choice)
        if thinking is not None:
            request_body["thinking"] = thinking
        if top_p is not None:
            request_body["top_p"] = top_p
        if stop_sequences is not None:
            request_body["stop_sequences"] = stop_sequences
        if metadata is not None:
            request_body["metadata"] = metadata
        if cache_control is not None:
            request_body["cache_control"] = cache_control
        if output_config:
            request_body["output_config"] = output_config

        headers = self._build_headers()
        headers["accept"] = "text/event-stream"

        request_url = _resolve_anthropic_messages_post_url(self.base_url)

        async def _iterate() -> AsyncIterator[dict[str, Any]]:
            async with httpx.AsyncClient(timeout=_split_timeout(self.timeout_seconds)) as client:
                logger.info(
                    "upstream request start provider_protocol=anthropic endpoint=messages "
                    "stream=true method=POST url=%s model=%s",
                    request_url,
                    model,
                )
                async with client.stream(
                    "POST",
                    request_url,
                    headers=headers,
                    json=request_body,
                ) as response:
                    if response.status_code >= 400:
                        body = (await response.aread()).decode("utf-8", errors="replace")
                        message = body or "stream request failed"
                        error = RuntimeError(message)
                        setattr(error, "status_code", response.status_code)
                        raise error
                    event_name: str | None = None
                    data_lines: list[str] = []
                    async for line in response.aiter_lines():
                        if line == "":
                            parsed = _flush_sse_event(event_name, data_lines)
                            event_name = None
                            data_lines = []
                            if parsed is not None:
                                yield parsed
                            continue
                        if line.startswith(":"):
                            continue
                        if line.startswith("event:"):
                            event_name = line[len("event:") :].strip() or None
                            continue
                        if line.startswith("data:"):
                            data_lines.append(line[len("data:") :].lstrip())
                            continue
                    parsed = _flush_sse_event(event_name, data_lines)
                    if parsed is not None:
                        yield parsed

        return _iterate()


def _flush_sse_event(event_name: str | None, data_lines: list[str]) -> dict[str, Any] | None:
    """
    Join accumulated ``data:`` lines into one JSON object when possible.

    :param event_name: optional SSE event type name.
    :param data_lines: buffered data payload lines for the current event.
    :return: dict with injected ``type`` when missing, or ``None`` for heartbeats.
    """
    if not data_lines:
        return None
    payload = "\n".join(data_lines).strip()
    if not payload or payload == "[DONE]":
        return None
    try:
        parsed = json.loads(payload)
    except json.JSONDecodeError:
        return None
    if not isinstance(parsed, dict):
        return None
    if event_name and "type" not in parsed:
        parsed["type"] = event_name
    return parsed


class AnthropicClientFactory:
    def __init__(self, anthropic_version: str = "2023-06-01") -> None:
        """
        :param anthropic_version: default ``anthropic-version`` header value.
        """
        self._anthropic_version = anthropic_version

    def create(
        self,
        api_key: str,
        timeout_seconds: int,
        *,
        base_url: str,
        auth_style: AnthropicApiAuth = "x_api_key",
        provider: ProviderEnum | None = None,
    ) -> AnthropicProviderClient:
        """
        Build a client for one provider credential.

        :param api_key: secret used as API key or bearer token.
        :param timeout_seconds: HTTP timeout budget.
        :param base_url: vendor base URL (e.g. ``https://api.deepseek.com``).
        :param auth_style: header style for this specific key (from DB).
        :param provider: provider enum for per-provider header overrides.
        :return: configured ``AnthropicProviderClient``.
        :raises ConfigurationException: when ``base_url`` is empty.
        """
        if not base_url:
            raise ConfigurationException("Anthropic provider base_url is empty")
        client = AnthropicProviderClient(
            api_key=api_key,
            timeout_seconds=timeout_seconds,
            base_url=base_url,
            auth_style=auth_style,
            anthropic_version=self._anthropic_version,
        )
        # Store provider so _build_headers() can use per-provider mappings
        client._provider = provider
        return client
