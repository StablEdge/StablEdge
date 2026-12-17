"""压缩结果与它的两种落地形态：同步压缩后的历史、后台换入后的历史，以及 ``compact_done`` payload。

两种形态都只由「摘要 + 至多一条附件 + 原样保留的尾部」组成，与前端下一轮从 segment 重建的历史
逐条一致（非阻断式上下文压缩设计 §4.6）：没有分界的 system 消息，附件也只有一条。
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from app.agent.context.compact_attachments import attachments_text
from app.agent.context.compact_constants import (
    COMPACT_PAYLOAD_ATTACHMENTS_TEXT,
    COMPACT_PAYLOAD_CACHE_EPOCH,
    COMPACT_PAYLOAD_MESSAGES_COMPACTED,
    COMPACT_PAYLOAD_SKILL_RUNTIME_STATE,
    COMPACT_PAYLOAD_SUMMARY_TEXT,
    COMPACT_PAYLOAD_TOKENS_AFTER,
    COMPACT_PAYLOAD_TOKENS_BEFORE,
)
from app.agent.context.tool_turns import repair_pairing
from app.primitives.messages import BaseMessage, HumanMessage


@dataclass
class CompactResult:
    summary_msg: HumanMessage | None = None
    #: 附件（技能重注入、Harness checkpoint）已合成至多一条用户消息（``post_compact_attachments``）。
    attachments: list[BaseMessage] = field(default_factory=list)
    summary_text: str = ""
    messages_compacted: int = 0
    tokens_before: int = 0
    tokens_after: int = 0
    failed: bool = False
    failure_reason: str = ""
    conservative_messages: list[BaseMessage] = field(default_factory=list)
    skill_runtime_state: list[dict[str, object]] = field(default_factory=list)


def compact_done_payload(result: CompactResult, *, cache_epoch: int | None = None) -> dict[str, Any]:
    """把成功的 ``CompactResult`` 序列化为 ``compact_done`` 事件 payload。

    attachments_text 就是发给模型的那条附件消息的全文：前端持久化摘要时一并保留，下一轮以摘要
    为切点重建 history 时原样还原成一条用户消息。
    """
    payload = {
        COMPACT_PAYLOAD_TOKENS_BEFORE: int(result.tokens_before),
        COMPACT_PAYLOAD_TOKENS_AFTER: int(result.tokens_after),
        COMPACT_PAYLOAD_MESSAGES_COMPACTED: int(result.messages_compacted),
        COMPACT_PAYLOAD_SUMMARY_TEXT: result.summary_text,
        COMPACT_PAYLOAD_ATTACHMENTS_TEXT: attachments_text(result.attachments),
        COMPACT_PAYLOAD_SKILL_RUNTIME_STATE: result.skill_runtime_state,
    }
    if cache_epoch is not None:
        payload[COMPACT_PAYLOAD_CACHE_EPOCH] = max(1, int(cache_epoch))
    return payload


def _summary_and_attachments(result: CompactResult) -> list[BaseMessage]:
    if result.summary_msg is None:
        raise ValueError("a successful compaction result must carry the summary message")
    return [result.summary_msg, *result.attachments]


def build_post_compact_messages(result: CompactResult) -> list[BaseMessage]:
    """失败时返回保守裁剪后的真实历史，否则是摘要 + 附件。"""
    if result.failed:
        return list(result.conservative_messages)
    return _summary_and_attachments(result)


def build_spliced_messages(result: CompactResult, tail: Sequence[BaseMessage]) -> list[BaseMessage]:
    """换入形态：summary + attachments + 原样保留的尾部（非阻断式上下文压缩设计 §4.4）。

    尾部从带锚点的模型 AIMessage 开始，工具回合本就完整；``repair_pairing`` 只兜底破损配对，
    完整的尾部逐条原样保留。
    """
    if result.failed:
        raise ValueError("cannot splice a failed compaction result")
    repaired_tail, _ = repair_pairing(list(tail))
    return [*_summary_and_attachments(result), *repaired_tail]
