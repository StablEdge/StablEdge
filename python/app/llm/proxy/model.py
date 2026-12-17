"""模型外壳（`app.primitives.chat_model.BaseChatModel`）实现：把推理委托给 desktopAgentBackend。

`BackendProxyChatModel` 让 sidecar 不持有任何 provider API key——它只
认 backend URL + JWT，所有推理都走 `/api/v1/desktop/llm/chat[/stream]`。
P7-6 把 553 行的原始实现拆为：

- `context` / `serialization` / `stream`：纯函数 / 纯
  数据，便于单测，**不持有**类状态。
- 本文件仅保留模型外壳的最薄实现：`bind_tools` 适
  配、`_agenerate` / `_astream` 入口（同步的 `_generate` / `_stream` 只留给直接调用的单测）、
  stream 失败回退到 non-stream。

**行为不变约束**：

- 流式：在事件总线上（主流 / 子代理）时 `ainvoke` 走 `_astream`，逐片发 `model_delta`
  （`model_bus`）；不在总线上的调用走非流式——同改造前"挂了 astream_events 才流式"。
- 凭据：每次新建 DAB 请求前经 `app.credentials.dab_context` 取一份满足最小
  TTL 的租约，URL、token 与设备标识同源。本类**不**持有 token；全局配置里
  也已经没有 token 可读——那份长期副本没有有效期概念，是"流到一半偶发
  401"的根源。
- stream 失败回退（收敛为“仅首帧前、仅流式通道故障”）：只有在**尚未
  产出任何 chunk** 且失败属于流式通道本身（无 HTTP 状态 / 结构化错误，见
  `stream_fallback.allows_non_stream_fallback`）时，才降级到 non-stream 重试一次。
  已拿到明确错误的直接上抛，避免同一错误把上游请求翻倍。一旦已开始出流，
  任何异常一律上抛，**不再降级**——避免中途失败静默退化成非流式阻塞、
  绕过端到端心跳与看门狗。降级时把单次产出包装成单个 chunk yield，和流式分片一样发事件。

**异步原生流（取消贯通 P0）**：

sidecar 实际跑在 asyncio 事件循环里。同步 `_stream` 在线程池里跑阻塞 `httpx`，
`asyncio` 取消打不断线程内的 socket 阻塞读，导致"停止"按钮无法关闭 sidecar→DAB 连接。
模型外壳只调 `_astream` / `_agenerate`，走 `httpx.AsyncClient`，让
`iterate_until_cancel` 注入的 `CancelledError` 能真正落到 socket、退出
`async with client.stream(...)`，把整条下游链（DAB→MH→provider）带停。
异步降级路径与同步一致：仅首帧前、且为流式通道故障时降级到 non-stream。
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Iterator
from typing import Any

from pydantic import field_validator

from app.agent.eventbus.scope import has_target
from app.credentials import (
    DabRequestContext,
    credential_provider,
    dab_context,
    dab_context_blocking,
)
from app.llm.core.routing import is_credential_stale, pick
from app.llm.model_key import require_concrete_model_key
from app.primitives.chat_model import BaseChatModel
from app.primitives.messages import BaseMessage
from app.primitives.outputs import ChatGenerationChunk, ChatResult

from .auth_revoked import guard_acall, guard_aiter, guard_call, guard_iter
from .model_bus import bus_astream, bus_stream
from .skill_skipped import fallback_chunk
from .stream import run_generate, run_generate_async, run_stream, run_stream_async
from .stream_fallback import allows_non_stream_fallback
from .tool_schema import normalize_and_validate_tools

logger = logging.getLogger(__name__)


class BackendProxyChatModel(BaseChatModel):
    """Chat model backed by desktopAgentBackend LLM proxy.

    On the event bus ``ainvoke`` routes through ``_astream`` so chunks reach the stream as ``model_delta``.
    """

    model_key: str
    streaming: bool = True

    @field_validator("model_key", mode="before")
    @classmethod
    def validate_model_key(cls, value: object) -> str:
        return require_concrete_model_key(value)

    @property
    def _llm_type(self) -> str:
        return "backend-proxy"

    def _should_stream(self, **kwargs: Any) -> bool:
        # 改造前流式与否由 astream_events 挂的 streaming handler 决定；总线下没有它，按"在不在总线上"决定。
        # 显式 stream=False、disable_streaming 照旧生效（外壳的退出条件）。
        on_bus = has_target() and self.disable_streaming is False and kwargs.get("stream") is not False
        return on_bus or super()._should_stream(**kwargs)

    async def _lease(self, *, after_generation: int | None = None) -> DabRequestContext:
        """取本次 DAB 调用的凭据语境。

        每一次新建的 DAB 请求（ReAct 的每一轮、compact、plan）都会重新走这里，因此
        不存在"一份 token 被长任务持有到过期"的状态——这正是旧的 `_active_token`
        直读进程级 token 副本所无法避免的。
        """
        return await dab_context(after_generation=after_generation)

    def _lease_blocking(self) -> DabRequestContext:
        """同步入口（`_generate` / `_stream`）的凭据语境。"""
        return dab_context_blocking()

    def bind_tools(self, tools: Any, *, tool_choice: Any | None = None, **kwargs: Any):
        from app.primitives.function_calling import convert_to_tool_schema
        from app.primitives.tools import BaseTool

        formatted = normalize_and_validate_tools(
            [convert_to_tool_schema(t) if isinstance(t, BaseTool) else t for t in tools]
        )
        bind_kwargs: dict[str, Any] = {"tools": formatted, **kwargs}
        if tool_choice is not None:
            bind_kwargs["tool_choice"] = tool_choice
        return self.bind(**bind_kwargs)

    def _generate(self, messages: list[BaseMessage], stop: list[str] | None = None, **kwargs: Any) -> ChatResult:
        lease = self._lease_blocking()
        return guard_call(lease.lease.auth_context_id, pick(lease.lease, run_generate))(
            base_url=lease.lease.agent_backend_url,
            token=lease.lease.token,
            device_uuid=lease.lease.device_uuid,
            model_key=self.model_key,
            messages=messages,
            stop=stop,
            kwargs=kwargs,
        )

    def _stream(
        self, messages: list[BaseMessage], stop: list[str] | None = None, **kwargs: Any
    ) -> Iterator[ChatGenerationChunk]:
        yield from bus_stream(self.model_key, self._stream_attempts(messages, stop, **kwargs))

    def _stream_attempts(
        self, messages: list[BaseMessage], stop: list[str] | None = None, **kwargs: Any
    ) -> Iterator[ChatGenerationChunk]:
        produced = False
        try:
            for chunk in self._stream_impl(messages, stop, **kwargs):
                produced = True
                yield chunk
        except Exception as stream_err:
            # 起流后失败不降级（已有部分输出，且非流式会绕过心跳/看门狗）；
            # 已拿到明确 HTTP / 结构化错误也不降级（非流式只会再撞一次同一错误）。
            if produced or not allows_non_stream_fallback(stream_err):
                raise
            logger.warning(
                "Proxy stream failed before first chunk (%s), falling back to non-streaming call",
                stream_err,
            )
            result = self._generate(messages, stop, **kwargs)
            yield fallback_chunk(result.generations[0].message)

    def _stream_impl(
        self, messages: list[BaseMessage], stop: list[str] | None = None, **kwargs: Any
    ) -> Iterator[ChatGenerationChunk]:
        lease = self._lease_blocking()
        yield from guard_iter(lease.lease.auth_context_id, pick(lease.lease, run_stream))(
            base_url=lease.lease.agent_backend_url,
            token=lease.lease.token,
            device_uuid=lease.lease.device_uuid,
            model_key=self.model_key,
            messages=messages,
            stop=stop,
            kwargs=kwargs,
        )

    async def _agenerate(self, messages: list[BaseMessage], stop: list[str] | None = None, **kwargs: Any) -> ChatResult:
        lease = await self._lease()
        return await guard_acall(lease.lease.auth_context_id, pick(lease.lease, run_generate_async))(
            base_url=lease.lease.agent_backend_url,
            token=lease.lease.token,
            device_uuid=lease.lease.device_uuid,
            model_key=self.model_key,
            messages=messages,
            stop=stop,
            kwargs=kwargs,
        )

    async def _astream(
        self, messages: list[BaseMessage], stop: list[str] | None = None, **kwargs: Any
    ) -> AsyncIterator[ChatGenerationChunk]:
        attempts = self._astream_attempts(messages, stop, **kwargs)
        async for chunk in bus_astream(self.model_key, attempts):
            yield chunk

    async def _astream_attempts(
        self, messages: list[BaseMessage], stop: list[str] | None = None, **kwargs: Any
    ) -> AsyncIterator[ChatGenerationChunk]:
        lease = await self._lease()
        produced = False
        try:
            async for chunk in self._astream_impl(messages, stop, lease=lease, **kwargs):
                produced = True
                yield chunk
        except Exception as stream_err:
            # 首帧前的桌面 JWT 到期是**唯一**可自动恢复的鉴权失败：换一份更高
            # generation 的租约就能成功，且 DAB 保证此时尚未调用 provider、尚未
            # 占用配额（契约见 `docs/跨仓协作/桌面流式鉴权错误分类 v1：DAB 契约.md`）。
            #
            # 已出帧后绝不重试：流式重放会重复计费、重复执行工具并可能产出重复内容。
            if not produced and is_credential_stale(stream_err):  # DAB JWT 到期 / 本地核心令牌已换
                async for chunk in self._arecover_expired_credentials(
                    messages, stop, stale_generation=lease.generation, **kwargs
                ):
                    yield chunk
                return

            if produced or not allows_non_stream_fallback(stream_err):
                raise
            logger.warning(
                "Proxy async stream failed before first chunk (%s), falling back to non-streaming call",
                stream_err,
            )
            result = await self._agenerate(messages, stop, **kwargs)
            yield fallback_chunk(result.generations[0].message)

    async def _arecover_expired_credentials(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None,
        *,
        stale_generation: int,
        **kwargs: Any,
    ) -> AsyncIterator[ChatGenerationChunk]:
        """首帧前的桌面凭据到期恢复：换更高 generation 的租约后**重试一次**。

        `quota_request_id` 由 ContextVar 按回合固定，重试沿用原值以满足 DAB 的配额 /
        用量归属；`attempt_id` 则由 `context.AttemptTracker` 对每次实际请求刷新——
        上一次已到达 DAB（收到 401 error 帧），同 attempt_id 重放会被网关按同
        Idempotency-Key 判成 409 `IDEMPOTENCY_STREAM_NOT_REPLAYABLE`。

        恢复本身失败时**不再**继续降级到非流式——那只会用同一份被拒的凭据再撞一次。
        直接上抛，让用户看到"凭据已续期，请重新发送"的结构化提示。
        """
        credential_provider().invalidate("DESKTOP_TOKEN_EXPIRED before first chunk")
        renewed = await self._lease(after_generation=stale_generation)
        logger.info(
            "retrying stream once after desktop token expiry (gen %s -> %s)",
            stale_generation,
            renewed.generation,
        )
        async for chunk in self._astream_impl(messages, stop, lease=renewed, **kwargs):
            yield chunk

    async def _astream_impl(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        lease: DabRequestContext | None = None,
        **kwargs: Any,
    ) -> AsyncIterator[ChatGenerationChunk]:
        resolved = lease if lease is not None else await self._lease()
        async for chunk in guard_aiter(resolved.lease.auth_context_id, pick(resolved.lease, run_stream_async))(
            base_url=resolved.lease.agent_backend_url,
            token=resolved.lease.token,
            device_uuid=resolved.lease.device_uuid,
            model_key=self.model_key,
            messages=messages,
            stop=stop,
            kwargs=kwargs,
        ):
            yield chunk
