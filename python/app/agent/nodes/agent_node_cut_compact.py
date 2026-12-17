"""节点入口在硬线处的切点整理（``context.cut_compact``）：没有可换入的后台结果时，先试一次命中主前缀缓存的整理。

摘要请求发出前先发 ``compact_started``：前端插入「正在压缩上下文」卡片，主循环确实在等待。成功后由节点按换入发出
``compact_applied``（带 compaction_id），前端 ``handleCompact`` 用摘要接过同一张进行中卡片的位置，不留进行中卡片。
不适用或失败时不发帧，交回整段同步压缩，同步压缩再发它自己的 ``compact_started``（同一张卡片不会重复插入）。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Any

from app.agent.context.background_compact import SpliceOutcome
from app.agent.context.background_compact_constants import MODEL_RUN_MESSAGE_ID_PREFIX, SEGMENT_MESSAGE_ID_PREFIX
from app.agent.context.compact import (
    COMPACT_PAYLOAD_CONTEXT_WINDOW,
    COMPACT_PAYLOAD_MESSAGES_BEFORE,
    COMPACT_PAYLOAD_TOKENS_BEFORE,
    CUSTOM_EVENT_COMPACT_STARTED,
)
from app.agent.context.compact_main_prefix import MainPrefixRequest
from app.agent.context.compact_registry import BackgroundCompactRegistry
from app.agent.context.config import MAX_CONSECUTIVE_COMPACT_FAILURES
from app.agent.context.cut_compact import compact_at_cut
from app.llm.engine import LLMEngine
from app.primitives.config import RunnableConfig
from app.primitives.messages import BaseMessage
from app.runtime.context import current_stream_id

logger = logging.getLogger(__name__)

EmitEvent = Callable[[str, dict[str, Any], RunnableConfig | None], Awaitable[None]]
MainPrefixFactory = Callable[[], Awaitable[MainPrefixRequest | None]]


def anchor_translatable(cut_message_id: str, stream_id: str | None) -> bool:
    """流翻得出前端锚点的切点（与 ``compact_stream.cut_anchor`` 同口径）：翻不出的话前端写不了摘要，两端分叉。

    本轮模型消息的迭代 id 只在有 stream_id 时跨轮唯一，没有就只认前端下发的 ``seg:<seq>``。
    """
    if cut_message_id.startswith(SEGMENT_MESSAGE_ID_PREFIX):
        return cut_message_id[len(SEGMENT_MESSAGE_ID_PREFIX) :].isdigit()
    return bool(stream_id) and cut_message_id.startswith(MODEL_RUN_MESSAGE_ID_PREFIX)


async def hard_line_cut_compact(
    registry: BackgroundCompactRegistry,
    namespace: str,
    messages: list[BaseMessage],
    *,
    state: dict[str, Any],
    engine: LLMEngine,
    skill_registry: Any,
    config: RunnableConfig | None,
    main_prefix: MainPrefixFactory | None,
    emit: EmitEvent,
    model_id: str,
    context_window: int,
    hard_ratio: float,
    context_tokens: int | None,
) -> SpliceOutcome | None:
    """不适用（同步已熔断、没有主前缀或可靠用量、选不出切点）或失败时返回 ``None``；准备主前缀出错同样返回 ``None``。"""
    tokens = int(context_tokens or 0)
    failures = int(state.get("compact_failure_count", 0) or 0)
    if tokens <= 0 or main_prefix is None or failures >= MAX_CONSECUTIVE_COMPACT_FAILURES:
        return None
    try:
        request = await main_prefix()
    except Exception:
        logger.warning("Could not prepare the main-prefix request for hard-line cut compaction", exc_info=True)
        return None

    async def _started() -> None:
        await emit(
            CUSTOM_EVENT_COMPACT_STARTED,
            {
                COMPACT_PAYLOAD_TOKENS_BEFORE: tokens,
                COMPACT_PAYLOAD_MESSAGES_BEFORE: len(messages),
                COMPACT_PAYLOAD_CONTEXT_WINDOW: context_window,
            },
            config,
        )

    stream_id = current_stream_id.get()
    outcome = await compact_at_cut(
        registry,
        namespace,
        messages,
        state=state,
        engine=engine,
        skill_registry=skill_registry,
        model_id=model_id,
        context_window=context_window,
        hard_ratio=hard_ratio,
        tokens_before=tokens,
        main_prefix=request,
        config=config,
        owner=stream_id,
        on_start=_started,
        cut_allowed=lambda cut_message_id: anchor_translatable(cut_message_id, stream_id),
    )
    if outcome is not None and outcome.messages is not None:
        logger.info(
            "Hard-line cut compaction spliced | ns=%s before=%d after=%d retained=%d",
            namespace,
            tokens,
            outcome.result.tokens_after if outcome.result is not None else 0,
            outcome.messages_retained,
        )
    return outcome
