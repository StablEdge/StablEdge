"""general-completions 基准 Provider HTTP client 工厂。

职责单一：
  * 拼接 OpenAI Chat Completions API URL（兼容 base_url 已含 ``/v1/chat/completions`` 的情况）
  * 构造 ``httpx.AsyncClient``
  * 提供非流式 POST 与流式 POST 接口
  * 在 4xx / 5xx 时主动读取 response body 后返回，便于上层做结构化错误映射

Adapter 通过依赖注入持有本工厂，自身不直接构造 ``httpx.AsyncClient``，
满足 ``LLM工程化规范.md`` §3.3 "adapter 内直接构造 HTTP client" 的禁止项。
"""

from __future__ import annotations

import json as _json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import httpx

from stabledge_mh.config.constants import MODEL_HUB_UPSTREAM_CONNECT_TIMEOUT_SECONDS
from stabledge_mh.providers.llm.endpoint_paths import join_versioned_endpoint

from .constants import CHAT_COMPLETIONS_API_PATH

_FULL_CHAT_COMPLETIONS_PATHS = (
    CHAT_COMPLETIONS_API_PATH,
    "/v1/gpt-liked",
    "/v1/gpt-like",
)


def resolve_chat_completions_post_url(base_url: str) -> str:
    """构建 ``POST /v1/chat/completions`` 完整 URL。

    兼容三种 base_url 形态（P-012，规则见 ``endpoint_paths``）：
      * 网关根地址（不含 ``/v1/chat/completions``）—— 追加 ``/v1/chat/completions``
      * 以版本段结尾（``/v1``、``/api/v3``）—— 只追加 ``/chat/completions``
      * 已包含 ``/v1/chat/completions`` 的完整 URL —— 直接返回

    与 ``app/providers/llm/openai/client_factory.py::_resolve_chat_completions_url``
    保持一致，便于具体 provider 复制时直接复用语义。
    """
    return join_versioned_endpoint(
        base_url, CHAT_COMPLETIONS_API_PATH, _FULL_CHAT_COMPLETIONS_PATHS
    )


@dataclass(slots=True)
class GeneralCompletionsHttpResponse:
    """非流式 HTTP 响应快照（adapter 仅依赖此类，不依赖 httpx 类型）。"""

    status_code: int
    headers: dict[str, str]
    body_bytes: bytes
    body_text: str
    json_body: dict[str, Any] | None


class GeneralCompletionsClientFactory:
    """基准 Provider 的 HTTP client 工厂。

    具体 provider 复制本目录后，只需要替换本工厂的实现（更换 SDK / 自定义 auth）
    即可，``llm_adapter.py`` / ``llm_request_builder.py`` 通常保持不变。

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
    ) -> GeneralCompletionsHttpResponse:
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

        return GeneralCompletionsHttpResponse(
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
    ) -> AsyncIterator["GeneralCompletionsStreamingContext"]:
        """流式 ``POST /v1/chat/completions``，返回上下文管理器。

        在 ``async with`` 内可读取：
          * ``status_code`` / ``response_headers`` —— 用于 4xx 早期 fail-fast
          * ``aiter_lines()`` —— 原始 SSE 行序列
          * ``aread_body()`` —— 在 4xx 时读取错误 body
        """
        async with self._build_client(timeout_seconds) as client:
            async with client.stream("POST", url, json=json_body, headers=headers) as response:
                yield GeneralCompletionsStreamingContext(response=response)

    def _build_client(self, timeout_seconds: float) -> httpx.AsyncClient:
        # connect 远小于 read：连不上时快速失败，而 read=timeout_seconds 作为
        # 静默思考预算，使长时间无 token 的思考期不被传输层误断。
        timeout = httpx.Timeout(timeout_seconds, connect=MODEL_HUB_UPSTREAM_CONNECT_TIMEOUT_SECONDS)
        if self._transport is not None:
            return httpx.AsyncClient(timeout=timeout, transport=self._transport)
        return httpx.AsyncClient(timeout=timeout)


class GeneralCompletionsStreamingContext:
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
