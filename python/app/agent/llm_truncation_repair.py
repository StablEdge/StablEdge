"""输出截断的分块纠偏（P1）：在 ``ainvoke_with_retry`` 之上，对截断类失败注入纠偏消息后重发。

从 ``llm_retry`` 拆出：重试守卫只管"原样重发"，这里只管"改变模型行为再发"。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

from app.agent.constants import (
    CHUNKED_WRITE_REPAIR_MIN_ARGS_CHARS,
    CHUNKED_WRITE_REPAIR_PROMPT,
    MAX_TOOL_CALL_REPAIR_ATTEMPTS,
)
from app.agent.context.audit import record_llm_retry
from app.agent.llm_retry import ainvoke_with_retry, classify_truncation_repairable
from app.agent.rate_limit_types import RateLimitPolicy
from app.llm.proxy.tool_call_guard import truncation_signature
from app.primitives.messages import BaseMessage, HumanMessage

logger = logging.getLogger(__name__)

T = TypeVar("T")


async def ainvoke_with_truncation_repair(
    invoke: Callable[[list[BaseMessage]], Awaitable[T]],
    messages: list[BaseMessage],
    *,
    source: str,
    config: Any = None,
    thread_id: str = "",
    model_key: str = "",
    structured_exhaustion: bool = False,
    network_wait: bool = False,
    rate_limit: RateLimitPolicy | None = None,
) -> T:
    """在 ``ainvoke_with_retry`` 之上叠加输出截断分块纠偏（P1）。

    瞬时错误仍由内层 ``ainvoke_with_retry`` 按退避原样重发；当失败被
    ``classify_truncation_repairable`` 判为输出截断（``max_tokens_truncated``
    非瞬时直达，``incomplete_tool_call`` 普通重试耗尽或连续断在同一处后到达）时，
    向本轮请求追加 ``CHUNKED_WRITE_REPAIR_PROMPT`` 内部纠偏消息后重发——要求模型
    改用"骨架 + 分块补全"策略而不是原样复读超长输出。

    纠偏次数上限 ``MAX_TOOL_CALL_REPAIR_ATTEMPTS``，超限原样抛出（由
    stream_routes error 帧兜底可见）；纠偏后仍断在同一工具、同一 args 长度时
    提前放弃。纠偏消息只存在于重发请求中，不进会话历史。工具参数短于
    ``CHUNKED_WRITE_REPAIR_MIN_ARGS_CHARS`` 的截断不是输出过长，不注入纠偏、直接抛出。

    :param invoke: 以消息列表为入参的协程工厂（每次重发以最新消息列表调用）。
    :param messages: 本轮原始 LLM 请求消息（system + history）。
    """
    repair_attempts = 0
    current_messages = messages
    previous_truncation: tuple[str, int] | None = None
    while True:
        try:
            return await ainvoke_with_retry(
                lambda msgs=current_messages: invoke(msgs),
                source=source,
                config=config,
                thread_id=thread_id,
                model_key=model_key,
                structured_exhaustion=structured_exhaustion,
                network_wait=network_wait,
                rate_limit=rate_limit,
            )
        except Exception as exc:
            if not classify_truncation_repairable(exc) or repair_attempts >= MAX_TOOL_CALL_REPAIR_ATTEMPTS:
                raise
            truncation = truncation_signature(exc)
            if truncation is not None and truncation[1] < CHUNKED_WRITE_REPAIR_MIN_ARGS_CHARS:
                logger.warning(
                    "Tool call broke off with short arguments (source=%s thread=%s model=%s tool=%s args_len=%d); "
                    "not an oversized output, skipping chunked-write repair",
                    source,
                    thread_id,
                    model_key,
                    *truncation,
                )
                raise
            if repair_attempts and truncation is not None and truncation == previous_truncation:
                # 纠偏后仍断在同一工具、同一长度：纠偏没有改变模型行为，再重发只是空转。
                logger.warning(
                    "LLM output truncated at the same point after repair (source=%s thread=%s model=%s "
                    "tool=%s args_len=%d); giving up",
                    source,
                    thread_id,
                    model_key,
                    *truncation,
                )
                raise
            previous_truncation = truncation
            repair_attempts += 1
            logger.warning(
                "LLM output truncated (source=%s thread=%s model=%s repair=%d/%d): %r; "
                "injecting chunked-write repair prompt",
                source,
                thread_id,
                model_key,
                repair_attempts,
                MAX_TOOL_CALL_REPAIR_ATTEMPTS,
                exc,
            )
            record_llm_retry(
                thread_id=thread_id,
                source=source,
                model_key=model_key,
                retries=repair_attempts,
                success=False,
                error_type=type(exc).__name__,
                error_text=str(exc),
            )
            current_messages = [
                *messages,
                HumanMessage(content=CHUNKED_WRITE_REPAIR_PROMPT),
            ]
