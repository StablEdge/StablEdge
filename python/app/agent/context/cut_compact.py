"""硬线处的切点整理：没有可换入的后台结果时，同步跑一次「只摘要切点之前」的整理（非阻断式上下文压缩设计 §4.4）。

整段同步压缩要把整段历史发进摘要请求：到硬线（85%）时「整段 + 压缩余量」放不下窗口，主前缀请求不可用，只能退回
不带 affinity 的独立请求，整段全价计费。这里改用与后台整理相同的形态：选切点，摘要请求只发切点之前的 wire 前缀和指令
（``prefix_only_call``），前缀是主对话已缓存的那份，带 affinity 命中缓存；拼回「摘要 + 附件 + 尾部」，按换入发
``compact_applied``。

只在能命中主前缀时做：没有主前缀、强制工具选择、选不出切点、前缀截不出、尾部大到换入后仍在硬线之上，都返回 ``None``，
调用方走整段同步压缩。摘要请求出错同样返回 ``None``，不计失败、不抛出（取消照常上抛）。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

from app.agent.context.autocompact import get_autocompact_threshold
from app.agent.context.background_compact import SpliceOutcome, splice_job, summarize_prefix
from app.agent.context.background_compact_constants import CompactJobStatus
from app.agent.context.compact import summary_call_for
from app.agent.context.compact_cut import select_cut, take_snapshot, widen_cut
from app.agent.context.compact_main_prefix import MainPrefixRequest
from app.agent.context.compact_registry import BackgroundCompactRegistry, CompactJob
from app.agent.context.compact_tokens import fixed_overhead_tokens, summed_message_tokens
from app.agent.context.config import (
    COMPACT_SPLICE_RESERVED_TOKENS,
    MAIN_PREFIX_COMPACT_HEADROOM_TOKENS,
    TOKEN_ESTIMATE_DEFAULT_RATIO,
    background_target_ratio,
)
from app.agent.context.token_calibration import resolve_ratio
from app.llm.engine import LLMEngine
from app.primitives.messages import BaseMessage

logger = logging.getLogger(__name__)


def hard_line_cut(
    messages: Sequence[BaseMessage],
    *,
    context_window: int,
    hard_ratio: float,
    tokens_before: int,
    ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO,
) -> int | None:
    """硬线处整理的切点：按目标落点选，再往前挪到切点之前的前缀放得下主前缀余量；做不到返回 ``None``。

    尾部上下界：至少 ``tokens_before + 余量 − 窗口``（否则前缀放不下，摘要请求命不中缓存）；至多
    ``硬线 − 1 − 固定开销 − 摘要与附件预留``（否则换入后整段又回到硬线之上）。
    """
    fixed = fixed_overhead_tokens(tokens_before, messages, ratio)
    cut = select_cut(
        messages,
        context_window=context_window,
        soft_ratio=background_target_ratio(hard_ratio),
        reserved_tokens=COMPACT_SPLICE_RESERVED_TOKENS,
        fixed_tokens=fixed,
        ratio=ratio,
    )
    if cut is None:
        return None
    max_tail = get_autocompact_threshold(context_window, hard_ratio) - 1 - fixed - COMPACT_SPLICE_RESERVED_TOKENS
    min_tail = tokens_before + MAIN_PREFIX_COMPACT_HEADROOM_TOKENS - context_window
    cut = widen_cut(messages, cut, min_tail=min_tail, max_tail=max_tail, ratio=ratio)
    tail = summed_message_tokens(messages[cut:], ratio)
    if tail > max_tail or tail < min_tail:
        logger.info("No hard-line cut fits | tail=%d min=%d max=%d", tail, min_tail, max_tail)
        return None
    return cut


async def compact_at_cut(
    registry: BackgroundCompactRegistry,
    namespace: str,
    messages: Sequence[BaseMessage],
    *,
    state: dict[str, Any],
    engine: LLMEngine,
    skill_registry: Any,
    model_id: str,
    context_window: int,
    hard_ratio: float,
    tokens_before: int,
    main_prefix: MainPrefixRequest | None,
    config: Any = None,
    owner: str | None = None,
    on_start: Callable[[], Awaitable[None]] | None = None,
    cut_allowed: Callable[[str], bool] | None = None,
) -> SpliceOutcome | None:
    """同步跑一次切点整理并按换入拼好历史；不适用或失败返回 ``None``。

    ``on_start`` 在确定发出摘要请求前调用；``cut_allowed`` 按切点消息 id 判断前端能否定位它，不能就不做。
    """
    if main_prefix is None or main_prefix.forced_tool_choice:
        return None
    frozen = list(messages)
    ratio = resolve_ratio(state, model_id, namespace)
    cut = hard_line_cut(
        frozen, context_window=context_window, hard_ratio=hard_ratio, tokens_before=tokens_before, ratio=ratio
    )
    # 前缀截不出（wire 里找不到切点、会拆开工具回合）就命不中缓存，不如整段同步压缩。
    cut_message_id = str(frozen[cut].id or "") if cut is not None else ""
    if cut is None or main_prefix.before(cut_message_id) is None:
        return None
    if cut_allowed is not None and not cut_allowed(cut_message_id):
        return None
    call = summary_call_for(
        state,
        model_id=model_id,
        context_window=context_window,
        tokens_before=tokens_before,
        config=config,
        main_prefix=main_prefix,
    )
    snapshot = take_snapshot(frozen, cut, model_id=model_id, context_window=context_window)
    if on_start is not None:
        await on_start()
    try:
        result = await summarize_prefix(frozen, cut, engine, call, retry_backoff=None)
    except Exception as exc:
        logger.warning(
            "Hard-line cut compaction failed, falling back to whole sync compaction | ns=%s error=%s",
            namespace,
            type(exc).__name__,
        )
        return None
    job = CompactJob(
        namespace=namespace,
        snapshot=snapshot,
        status=CompactJobStatus.READY,
        result=result,
        owner=owner,
        anchor_confirmed=True,
    )
    return splice_job(
        registry,
        job,
        frozen,
        state=state,
        skill_registry=skill_registry,
        model_id=model_id,
        context_window=context_window,
        context_tokens=tokens_before,
    )
