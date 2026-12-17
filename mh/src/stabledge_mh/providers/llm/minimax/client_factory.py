"""MiniMax HTTP client 工厂。

职责单一：
  * 拼接 MiniMax Chat Completions API URL
  * 构造 ``httpx.AsyncClient``
  * 提供非流式 POST 接口
  * 在 4xx / 5xx 时主动读取 response body 后返回

Adapter 通过依赖注入持有本工厂，自身不直接构造 ``httpx.AsyncClient``。
"""
from __future__ import annotations

import json as _json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import httpx

from .constants import CHAT_COMPLETIONS_API_PATH, MESSAGES_API_PATH, RESPONSES_API_PATH


def resolve_chat_completions_post_url(base_url: str) -> str:
    """构建 ``POST /v1/chat/completions`` 完整 URL。

    兼容三种 base_url 形态：
      * ``https://api.minimaxi.com`` —— 追加 ``/v1/chat/completions``
      * ``https://api.minimaxi.com/v1`` —— 追加 ``/chat/completions``
      * 已包含完整路径 —— 直接返回
    """
    cleaned = base_url.strip().rstrip("/")
    if not cleaned:
        return CHAT_COMPLETIONS_API_PATH
    lowered = cleaned.lower()
    if lowered.endswith(CHAT_COMPLETIONS_API_PATH.lower()):
        return cleaned
    if lowered.endswith("/v1"):
        return f"{cleaned}/chat/completions"
    return f"{cleaned}{CHAT_COMPLETIONS_API_PATH}"


def resolve_messages_post_url(base_url: str) -> str:
    """构建 MiniMax 原生 Anthropic-compatible Messages 完整 URL。"""
    cleaned = base_url.strip().rstrip("/")
    if not cleaned:
        return MESSAGES_API_PATH
    lowered = cleaned.lower()
    if lowered.endswith(MESSAGES_API_PATH.lower()):
        return cleaned
    if lowered.endswith("/anthropic/v1"):
        return f"{cleaned}/messages"
    if lowered.endswith("/anthropic"):
        return f"{cleaned}/v1/messages"
    return f"{cleaned}{MESSAGES_API_PATH}"


def resolve_responses_post_url(base_url: str) -> str:
    """Build the native MiniMax ``POST /v1/responses`` URL."""
    cleaned = base_url.strip().rstrip("/")
    if not cleaned:
        return RESPONSES_API_PATH
    lowered = cleaned.lower()
    if lowered.endswith(RESPONSES_API_PATH.lower()):
        return cleaned
    if lowered.endswith("/v1"):
        return f"{cleaned}/responses"
    return f"{cleaned}{RESPONSES_API_PATH}"


@dataclass(slots=True)
class MiniMaxHttpResponse:
    """非流式 HTTP 响应快照（adapter 仅依赖此类，不依赖 httpx 类型）。"""

    status_code: int
    headers: dict[str, str]
    body_bytes: bytes
    body_text: str
    json_body: dict[str, Any] | None


class MiniMaxClientFactory:
    """MiniMax Provider 的 HTTP client 工厂。

    ``transport`` 用于测试注入 ``httpx.MockTransport``；生产环境留空即可。
    """

    def __init__(self, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._transport = transport

    async def post_chat_completions(
        self,
        *,
        url: str,
        json_body: dict[str, Any],
        headers: dict[str, str],
        timeout_seconds: float,
    ) -> MiniMaxHttpResponse:
        """执行非流式 ``POST /v1/chat/completions``。"""
        async with self._build_client(timeout_seconds) as client:
            response = await client.post(url, json=json_body, headers=headers)
            body_bytes = await response.aread()

        body_text = body_bytes.decode("utf-8", errors="replace")
        json_body_parsed: dict[str, Any] | None = None
        if body_text.strip().startswith("{"):
            try:
                parsed = _json.loads(body_text)
                if isinstance(parsed, dict):
                    json_body_parsed = parsed
            except Exception:
                json_body_parsed = None

        return MiniMaxHttpResponse(
            status_code=int(response.status_code),
            headers={k.lower(): v for k, v in response.headers.items()},
            body_bytes=body_bytes,
            body_text=body_text,
            json_body=json_body_parsed,
        )

    async def post_messages(
        self,
        *,
        url: str,
        json_body: dict[str, Any],
        headers: dict[str, str],
        timeout_seconds: float,
    ) -> MiniMaxHttpResponse:
        """Execute a non-streaming native MiniMax Messages request."""
        return await self._post_json(
            url=url,
            json_body=json_body,
            headers=headers,
            timeout_seconds=timeout_seconds,
        )

    async def post_responses(
        self,
        *,
        url: str,
        json_body: dict[str, Any],
        headers: dict[str, str],
        timeout_seconds: float,
    ) -> MiniMaxHttpResponse:
        """Execute a non-streaming native MiniMax Responses request."""
        return await self._post_json(
            url=url,
            json_body=json_body,
            headers=headers,
            timeout_seconds=timeout_seconds,
        )

    @asynccontextmanager
    async def stream_chat_completions(
        self,
        *,
        url: str,
        json_body: dict[str, Any],
        headers: dict[str, str],
        timeout_seconds: float,
    ) -> AsyncIterator["MiniMaxStreamingContext"]:
        """流式 ``POST /v1/chat/completions``，返回上下文管理器。"""
        async with self._build_client(timeout_seconds) as client:
            async with client.stream(
                "POST", url, json=json_body, headers=headers
            ) as response:
                yield MiniMaxStreamingContext(response=response)

    @asynccontextmanager
    async def stream_messages(
        self,
        *,
        url: str,
        json_body: dict[str, Any],
        headers: dict[str, str],
        timeout_seconds: float,
    ) -> AsyncIterator["MiniMaxStreamingContext"]:
        """Execute a streaming native MiniMax Messages request."""
        async with self._build_client(timeout_seconds) as client:
            async with client.stream(
                "POST", url, json=json_body, headers=headers
            ) as response:
                yield MiniMaxStreamingContext(response=response)

    @asynccontextmanager
    async def stream_responses(
        self,
        *,
        url: str,
        json_body: dict[str, Any],
        headers: dict[str, str],
        timeout_seconds: float,
    ) -> AsyncIterator["MiniMaxStreamingContext"]:
        """Execute a streaming native MiniMax Responses request."""
        async with self._build_client(timeout_seconds) as client:
            async with client.stream(
                "POST", url, json=json_body, headers=headers
            ) as response:
                yield MiniMaxStreamingContext(response=response)

    async def _post_json(
        self,
        *,
        url: str,
        json_body: dict[str, Any],
        headers: dict[str, str],
        timeout_seconds: float,
    ) -> MiniMaxHttpResponse:
        """Issue one JSON POST and preserve both raw and decoded bodies."""
        async with self._build_client(timeout_seconds) as client:
            response = await client.post(url, json=json_body, headers=headers)
            body_bytes = await response.aread()

        body_text = body_bytes.decode("utf-8", errors="replace")
        json_body_parsed: dict[str, Any] | None = None
        if body_text.strip().startswith("{"):
            try:
                parsed = _json.loads(body_text)
                if isinstance(parsed, dict):
                    json_body_parsed = parsed
            except Exception:
                json_body_parsed = None

        return MiniMaxHttpResponse(
            status_code=int(response.status_code),
            headers={k.lower(): v for k, v in response.headers.items()},
            body_bytes=body_bytes,
            body_text=body_text,
            json_body=json_body_parsed,
        )

    def _build_client(self, timeout_seconds: float) -> httpx.AsyncClient:
        if self._transport is not None:
            return httpx.AsyncClient(timeout=timeout_seconds, transport=self._transport)
        return httpx.AsyncClient(timeout=timeout_seconds)


class MiniMaxStreamingContext:
    """对 httpx streaming response 的薄包装，避免 adapter 直接依赖 httpx。"""

    def __init__(self, response: httpx.Response) -> None:
        self._response = response

    @property
    def status_code(self) -> int:
        return int(self._response.status_code)

    @property
    def response_headers(self) -> dict[str, str]:
        return {k.lower(): v for k, v in self._response.headers.items()}

    def aiter_lines(self):
        return self._response.aiter_lines()

    async def aread_body(self) -> bytes:
        return await self._response.aread()
