"""Moonshot HTTP client 工厂。

职责单一：
  * 拼接 Moonshot Chat Completions API URL（兼容 base_url 已含路径或仅含根地址）
  * 构造 ``httpx.AsyncClient``
  * 提供非流式 POST 与流式 POST 接口
  * 在 4xx / 5xx 时主动读取 response body 后返回，便于上层做结构化错误映射

Adapter 通过依赖注入持有本工厂，自身不直接构造 ``httpx.AsyncClient``，
满足 ``LLM工程化规范.md`` §3.3 "adapter 内直接构造 HTTP client" 的禁止项。

向后兼容性：模块顶层必须保留 ``_resolve_moonshot_chat_completions_url`` 函数，
因为 [app/application/services/messages_application_service.py] 在 import 阶段
直接引用该符号用于日志。重写后的 client_factory 保留同名薄包装。
"""

from __future__ import annotations

import json as _json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import httpx

from .constants import CHAT_COMPLETIONS_API_PATH


def resolve_chat_completions_post_url(base_url: str) -> str:
    """构建 ``POST /v1/chat/completions`` 完整 URL。

    兼容三种 base_url 形态（docs/0.API 概述.md 给出的合法变体）：
      * ``https://api.moonshot.cn`` —— 追加 ``/v1/chat/completions``
      * ``https://api.moonshot.cn/v1`` —— 追加 ``/chat/completions``
      * 已包含 ``/v1/chat/completions`` 的完整 URL —— 直接返回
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


def _resolve_moonshot_chat_completions_url(base_url: str) -> str:
    """**向后兼容入口**：保留旧 module-level 名称，供
    ``messages_application_service.py`` import 使用。

    切勿删除此函数；它是 application 层日志的稳定入口。
    """
    return resolve_chat_completions_post_url(base_url)


@dataclass(slots=True)
class MoonshotHttpResponse:
    """非流式 HTTP 响应快照（adapter 仅依赖此类，不依赖 httpx 类型）。"""

    status_code: int
    headers: dict[str, str]
    body_bytes: bytes
    body_text: str
    json_body: dict[str, Any] | None


class MoonshotClientFactory:
    """Moonshot Provider 的 HTTP client 工厂。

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
    ) -> MoonshotHttpResponse:
        """执行非流式 ``POST /v1/chat/completions``。

        始终读取 body 后返回；HTTP 状态码由调用方根据 ``status_code`` 决定如何抛错，
        本方法本身不做 ``raise_for_status``，以便错误体可被 ``error_mapping`` 解析。
        """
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

        return MoonshotHttpResponse(
            status_code=int(response.status_code),
            headers={k.lower(): v for k, v in response.headers.items()},
            body_bytes=body_bytes,
            body_text=body_text,
            json_body=json_body_parsed,
        )

    @asynccontextmanager
    async def stream_chat_completions(
        self,
        *,
        url: str,
        json_body: dict[str, Any],
        headers: dict[str, str],
        timeout_seconds: float,
    ) -> AsyncIterator["MoonshotStreamingContext"]:
        """流式 ``POST /v1/chat/completions``，返回上下文管理器。

        在 ``async with`` 内可读取：
          * ``status_code`` / ``response_headers`` —— 用于 4xx 早期 fail-fast
          * ``aiter_lines()`` —— 原始 SSE 行序列
          * ``aread_body()`` —— 在 4xx 时读取错误 body
        """
        async with self._build_client(timeout_seconds) as client:
            async with client.stream("POST", url, json=json_body, headers=headers) as response:
                yield MoonshotStreamingContext(response=response)

    def _build_client(self, timeout_seconds: float) -> httpx.AsyncClient:
        if self._transport is not None:
            return httpx.AsyncClient(timeout=timeout_seconds, transport=self._transport)
        return httpx.AsyncClient(timeout=timeout_seconds)


class MoonshotStreamingContext:
    """对 httpx streaming response 的薄包装，避免 adapter 直接依赖 httpx。"""

    def __init__(self, response: httpx.Response) -> None:
        self._response = response

    @property
    def status_code(self) -> int:
        return int(self._response.status_code)

    @property
    def response_headers(self) -> dict[str, str]:
        return {k.lower(): v for k, v in self._response.headers.items()}

    def aiter_lines(self) -> AsyncIterator[str]:
        """异步迭代 SSE 原始行（不做任何解析）。"""
        return self._response.aiter_lines()

    async def aread_body(self) -> bytes:
        """4xx / 5xx 时读取完整 body（用于错误诊断）。"""
        return await self._response.aread()
