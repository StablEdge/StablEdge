"""Unified-completions 桥接 helper（``/v1/messages`` → ``general_completions`` 路径）。

从 ``MessagesApplicationService`` 拆出，避免该 service 文件继续膨胀（§2.1）。
仅暴露两个无状态协程，调用方持有 router/credential 即可使用：

  * :func:`create_via_general_completions` —— 非流式
  * :func:`stream_via_general_completions` —— 流式 SSE JSON 帧流

桥接顺序（Anthropic Messages → OpenAI Chat Completions wire → Anthropic Messages）：

  1. ``MessagesRequest`` → ``LlmRequest``（``messages_request_to_llm_request``）
  2. 经 ``BaseLlmAdapter.generate(_stream)`` 调用上游
  3. ``LlmResult`` → ``MessagesResult``（``llm_result_to_messages_result``）
  4. ``LlmStreamEvent`` → Anthropic SSE JSON 字符串
     （``llm_stream_to_messages_stream_events``）
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any, Protocol

from stabledge_mh.application.converters.messages_to_unified_llm import (
    llm_result_to_messages_result,
    llm_stream_to_messages_stream_events,
    messages_request_to_llm_request,
)
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.messages_request import MessagesRequest
from stabledge_mh.domain.models.messages_result import MessagesResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext

# ``max_tokens`` 未填时不在这里兜底：MessagesApplicationService 已按 model 默认值
# 填好；仍为 ``None``（Lite 模型未声明输出上限）时交给 builder，
# Chat Completions 协议可省略该字段（P-036b）。


class _UnifiedLlmRouter(Protocol):
    """``ProviderAdapterRouter`` 中暴露的 ``route_llm`` 子集。

    后端 router 已支持 ``runtime`` 关键字参数（migration 023 起），
    Protocol 同步声明 ``runtime: str | None = None`` 默认值，确保旧 router
    实例（不接受 runtime）依然能通过 structural subtype 检查。
    """

    def route_llm(self, provider: ProviderEnum, runtime: str | None = ...) -> Any: ...


async def create_via_general_completions(
    *,
    router: _UnifiedLlmRouter,
    provider: ProviderEnum,
    messages_request: MessagesRequest,
    relay_context: RelayContext,
    credential: ProviderCredential,
    runtime: str | None = None,
) -> MessagesResult:
    """非流式：``/v1/messages`` → ``general_completions``。

    :param router: ``ProviderAdapterRouter`` 实例，必须提供 ``route_llm``。
    :param provider: 触发 unified-completions 分支的 provider 枚举。
    :param messages_request: 已合并 ``model.default_max_tokens`` 的 messages 请求。
    :param relay_context: 上游调用的追踪 / 超时 / 模型元信息。
    :param credential: 选中的 API key bundle（messages-endpoint slot）。
    :param runtime: 可选 provider runtime 标识（model_config.runtime）。
        ``None`` 时按现有 provider-only dispatch；非空时 router 通过
        catalog ``adapter_keys[messages_unified]`` 解析具体 adapter 实例。
    :return: Claude shape ``MessagesResult``。
    """
    adapter = router.route_llm(provider, runtime=runtime)
    llm_request = messages_request_to_llm_request(
        messages_request,
        default_max_tokens=None,
    )
    result = await adapter.generate(
        request=llm_request,
        relay_context=relay_context,
        credential=credential,
    )
    return llm_result_to_messages_result(result)


async def stream_via_general_completions(
    *,
    router: _UnifiedLlmRouter,
    provider: ProviderEnum,
    messages_request: MessagesRequest,
    relay_context: RelayContext,
    credential: ProviderCredential,
    usage_sink: dict[str, int],
    runtime: str | None = None,
) -> AsyncIterator[str]:
    """流式 SSE：返回 Anthropic Messages 风格的 JSON 字符串流。

    ``usage_sink`` 由调用方提供并在 ``message_delta`` 事件中被原位更新，
    供 ``MessagesApplicationService._stream_and_record`` 完成收尾计费。

    :param router: ``ProviderAdapterRouter`` 实例，必须提供 ``route_llm``。
    :param provider: 触发 unified-completions 分支的 provider 枚举。
    :param messages_request: 已合并 ``model.default_max_tokens`` 的 messages 请求。
    :param relay_context: 上游调用的追踪 / 超时 / 模型元信息。
    :param credential: 选中的 API key bundle（messages-endpoint slot）。
    :param usage_sink: 计费用 usage 字典，由 bridge 在 ``message_delta`` 时回写。
    :param runtime: 可选 provider runtime 标识（参见同模块 ``create_via_general_completions``）。
    :return: 异步迭代器，逐条 yield Anthropic SSE 兼容 JSON 字符串。
    """
    adapter = router.route_llm(provider, runtime=runtime)
    llm_request = messages_request_to_llm_request(
        messages_request,
        default_max_tokens=None,
    )
    llm_request.stream = True
    stream_result = await adapter.generate_stream(
        request=llm_request,
        relay_context=relay_context,
        credential=credential,
    )
    return llm_stream_to_messages_stream_events(stream_result, usage_sink=usage_sink)
