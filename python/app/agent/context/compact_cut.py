"""后台压缩的切点、快照与换入前校验（非阻断式上下文压缩设计 §4.3 / §4.4 / §4.5）。

切点 ``cut`` 把历史分成两段：``messages[:cut]`` 交给摘要，``messages[cut:]`` 原样保留。
``messages[cut]`` 必须是带锚点的模型 AIMessage：它是一次迭代的开头，工具调用与结果不会被拆开，
前端也能凭锚点把切点映射回 segment。带 ``UNANCHORED_MESSAGE_KEY`` 标记的消息（被驳回的迭代、
合成提示、Harness 收尾总结）在前端没有对应的真实迭代，不当切点。
"""

from __future__ import annotations

import dataclasses
import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from app.agent.context.background_compact_constants import (
    ANCHORED_MESSAGE_ID_PREFIXES,
    COMPACTION_ID_PREFIX,
    UNANCHORED_MESSAGE_KEY,
    CompactDiscardReason,
)
from app.agent.context.cache_metadata import fingerprint
from app.agent.context.compact_main_prefix import response_text
from app.agent.context.compact_summary import SummaryCall
from app.agent.context.compact_tokens import summed_message_tokens
from app.agent.context.config import (
    COMPACT_CUT_QUOTE_CHARS,
    COMPACT_RETAINED_TAIL_RATIO,
    TOKEN_ESTIMATE_DEFAULT_RATIO,
)
from app.agent.context.prompt import CUT_NOTE_PREFIX_ONLY, CUT_NOTE_QUOTE, CUT_NOTE_TOOL_CALL
from app.agent.context.tokens import scaled_estimate_tokens
from app.llm.proxy.serialization import _messages_to_dicts
from app.primitives.messages import AIMessage, BaseMessage


@dataclass(frozen=True)
class CompactSnapshot:
    """后台任务启动时的历史边界；换入前逐项比对，任何一项变了都丢弃结果。"""

    compaction_id: str
    #: 摘要覆盖 ``messages[:cut]``。
    cut: int
    #: ``messages[cut].id``，前端据此定位切点（§5.1）。
    cut_message_id: str
    #: ``messages[:cut]`` 的 wire 指纹（与 DAB 前缀守卫同一口径，``id`` 不参与）。
    prefix_fingerprint: str
    model_id: str
    context_window: int
    #: 启动时的消息条数：换入时 ``messages[cut:message_count]`` 是发出时就在的尾部，之后的是在途增长。
    message_count: int = 0
    # 不记技能 / Harness 状态：附件在换入时按当前 state 生成，摘要正文只取决于切点之前的历史。


def unanchored(message: AIMessage) -> AIMessage:
    """标记为不可锚定的副本（id 不变，``add_messages`` 据此原位替换）；只改 ``additional_kwargs``，wire 与前缀指纹不变。"""
    return message.model_copy(update={"additional_kwargs": {**message.additional_kwargs, UNANCHORED_MESSAGE_KEY: True}})


def is_anchored_model_message(message: BaseMessage) -> bool:
    """模型产出或前端下发的 AIMessage 才有锚点；合成的提示类 AIMessage 只有随机 uuid，标了不可锚定的也不算。"""
    if not isinstance(message, AIMessage) or message.additional_kwargs.get(UNANCHORED_MESSAGE_KEY):
        return False
    message_id = message.id
    return isinstance(message_id, str) and message_id.startswith(ANCHORED_MESSAGE_ID_PREFIXES)


def cut_note(message: BaseMessage) -> str:
    """压缩指令里的切点说明：优先引用工具调用 id（唯一），否则引用正文开头；都没有返回空串。"""
    if not isinstance(message, AIMessage):
        return ""
    for call in message.tool_calls:
        call_id = call.get("id")
        if call_id:
            return CUT_NOTE_TOOL_CALL.format(tool_call_id=call_id)
    quote = response_text(message).strip()[:COMPACT_CUT_QUOTE_CHARS]
    return CUT_NOTE_QUOTE.format(quote=quote) if quote else ""


def _cut_candidate(messages: Sequence[BaseMessage], index: int) -> bool:
    message = messages[index]
    return index > 0 and is_anchored_model_message(message) and bool(cut_note(message))


def tail_token_budget(
    context_window: int,
    soft_ratio: float,
    reserved_tokens: int,
    *,
    tail_cap: int | None = None,
    fixed_tokens: int = 0,
) -> int:
    """保留尾部的 token 上限：不超过窗口 15%（给了 ``tail_cap`` 时再取更小者），且换入后的整段上下文
    「固定开销 + 摘要与附件 + 尾部」落在 ``soft_ratio`` 这条落点线以下（自动整理传目标落点，手动传软线）。

    ``fixed_tokens`` 是 system 与工具定义（``compact_tokens.fixed_overhead_tokens``）：小窗口下它能占到软线的
    一半以上，不扣掉的话换入后仍贴着落点，再来一段大工具结果就撞硬线。扣完不为正时返回 0，切点退到最后一次迭代。
    """
    ratio_cap = int(context_window * COMPACT_RETAINED_TAIL_RATIO)
    cap = ratio_cap if tail_cap is None else min(ratio_cap, max(0, tail_cap))
    under_soft = int(context_window * soft_ratio) - max(0, reserved_tokens) - max(0, fixed_tokens)
    return max(0, min(cap, under_soft))


def select_cut(
    messages: Sequence[BaseMessage],
    *,
    context_window: int,
    soft_ratio: float,
    reserved_tokens: int,
    tail_cap: int | None = None,
    fixed_tokens: int = 0,
    ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO,
) -> int | None:
    """取尾部不超预算的最小切点；预算连一次迭代都放不下时仍保留最后一次迭代。

    尾部按会话校准比例 *ratio* 估算，与 ``fixed_tokens`` 同一口径。

    最后一次迭代是最小保留单位：切点只能落在带锚点的模型消息上，再往后切就会把工具调用与结果拆开。

    返回 ``None``：没有可用切点（没有带锚点的模型消息，或切点之前没有可摘要的内容），或尾部预算已装下
    整段历史——此时切点只能退到最早的迭代，摘要几乎什么都没覆盖，换入后消息数不降，任务白做。
    """
    budget = tail_token_budget(
        context_window, soft_ratio, reserved_tokens, tail_cap=tail_cap, fixed_tokens=fixed_tokens
    )
    chosen: int | None = None
    tail_tokens = 0
    for index in range(len(messages) - 1, 0, -1):
        tail_tokens += scaled_estimate_tokens([messages[index]], ratio)
        if not _cut_candidate(messages, index):
            continue
        if chosen is not None and tail_tokens > budget:
            return chosen
        chosen = index
    if tail_tokens + scaled_estimate_tokens(list(messages[:1]), ratio) <= budget:
        return None
    return chosen


def last_iteration_tokens(messages: Sequence[BaseMessage], ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO) -> int:
    """最近一次迭代（最后一条可作切点的模型消息起到末尾）的 token；没有可用切点时为 0。"""
    for index in range(len(messages) - 1, 0, -1):
        if _cut_candidate(messages, index):
            return sum(scaled_estimate_tokens([message], ratio) for message in messages[index:])
    return 0


def widen_cut(
    messages: Sequence[BaseMessage],
    cut: int,
    *,
    min_tail: int,
    max_tail: int,
    ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO,
) -> int:
    """把切点往前挪到尾部不少于 ``min_tail`` 的最近一个切点，尾部超过 ``max_tail`` 就不挪；做不到时原样返回 ``cut``。

    硬线处的切点整理用：主前缀请求只发切点之前的历史，尾部太小则前缀放不下压缩余量，只能退回不命中缓存的独立请求。
    """
    tail_tokens = sum(scaled_estimate_tokens([message], ratio) for message in messages[cut:])
    if tail_tokens >= min_tail:
        return cut
    for index in range(cut - 1, 0, -1):
        tail_tokens += scaled_estimate_tokens([messages[index]], ratio)
        if tail_tokens > max_tail:
            return cut
        if tail_tokens >= min_tail and _cut_candidate(messages, index):
            return index
    return cut


def prefix_fingerprint(messages: Sequence[BaseMessage]) -> str:
    return fingerprint(_messages_to_dicts(list(messages)))


def take_snapshot(
    messages: Sequence[BaseMessage],
    cut: int,
    *,
    model_id: str,
    context_window: int,
) -> CompactSnapshot:
    cut_message_id = messages[cut].id
    if not isinstance(cut_message_id, str) or not is_anchored_model_message(messages[cut]):
        raise ValueError(f"cut {cut} is not an anchored model message")
    return CompactSnapshot(
        compaction_id=f"{COMPACTION_ID_PREFIX}{uuid.uuid4().hex}",
        cut=cut,
        cut_message_id=cut_message_id,
        prefix_fingerprint=prefix_fingerprint(messages[:cut]),
        model_id=model_id,
        context_window=int(context_window),
        message_count=len(messages),
    )


def prefix_only_call(call: SummaryCall, messages: Sequence[BaseMessage], cut: int) -> SummaryCall:
    """只摘要 ``messages[:cut]`` 的请求：主前缀截到切点，``fits_main_prefix`` 按这段前缀的整段用量算。

    切点是一条模型消息，生成它的那次主请求发的正是这段前缀，provider 缓存里有现成的条目。
    前缀截不了（没有主前缀、wire 里找不到切点、会拆开工具回合）时发整段前缀，指令里用切点说明标出边界。
    """
    note = cut_note(messages[cut])
    request = call.main_prefix
    split = request.before(str(messages[cut].id or "")) if request is not None else None
    if split is None:
        return dataclasses.replace(call, cut_note=note)
    truncated, wire_tail = split
    prefix_tokens = max(0, call.tokens_before - summed_message_tokens(wire_tail, call.estimate_ratio))
    return dataclasses.replace(
        call, main_prefix=truncated, cut_note=CUT_NOTE_PREFIX_ONLY, main_prefix_tokens=prefix_tokens
    )


def validate_snapshot(
    snapshot: CompactSnapshot,
    messages: Sequence[BaseMessage],
    *,
    model_id: str,
    context_window: int,
) -> CompactDiscardReason | None:
    """换入前（以及硬线等待前）校验：返回丢弃原因，``None`` 表示仍可换入。"""
    if model_id != snapshot.model_id:
        return CompactDiscardReason.MODEL_CHANGED
    if int(context_window) != snapshot.context_window:
        return CompactDiscardReason.WINDOW_CHANGED
    if len(messages) <= snapshot.cut or messages[snapshot.cut].id != snapshot.cut_message_id:
        return CompactDiscardReason.CUT_MISSING
    if prefix_fingerprint(messages[: snapshot.cut]) != snapshot.prefix_fingerprint:
        return CompactDiscardReason.PREFIX_CHANGED
    return None
