"""历史项的 anchor_seq 写成消息 id：后台压缩据此把切点映射回前端 segment（非阻断式上下文压缩设计 §5.1）。"""

from __future__ import annotations

from app.agent.context.background_compact_constants import (
    HARNESS_SUMMARY_HISTORY_PREFIX,
    SEGMENT_MESSAGE_ID_PREFIX,
    UNANCHORED_MESSAGE_KEY,
)
from app.agent.context.compact_cut import is_anchored_model_message, prefix_fingerprint
from app.agent.runtime.reducers import add_messages
from app.api.agent.contracts import HistoryItem
from app.api.agent.message_builder import _assemble_messages
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage

_CALL = {"id": "call-1", "name": "read", "args": {}}


def _history() -> list[HistoryItem]:
    return [
        HistoryItem(type="human", role="user", content="问", anchor_seq=3),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=[_CALL], anchor_seq=4),
        HistoryItem(type="tool", role="tool", content="结果", tool_call_id="call-1", anchor_seq=4),
        HistoryItem(type="ai", role="assistant", content="答"),
    ]


def test_history_items_carry_their_segment_anchor_as_message_id() -> None:
    msgs = _assemble_messages(_history(), "下一问")
    human, call, result, answer, current = msgs
    assert isinstance(human, HumanMessage) and human.id == f"{SEGMENT_MESSAGE_ID_PREFIX}3"
    assert isinstance(call, AIMessage) and call.id == f"{SEGMENT_MESSAGE_ID_PREFIX}4"
    # 同一 segment 拆出的第二条不复用 id：add_messages 遇到重复 id 会替换前一条。
    assert isinstance(result, ToolMessage) and result.id is None
    assert answer.id is None and current.id is None


def test_harness_summary_history_item_is_not_a_cut_candidate() -> None:
    """前端把 Harness 收尾总结回流成 ai 条目：它有 seg 锚点，但不是主模型迭代，不能当切点。"""
    summary = HistoryItem(type="ai", role="assistant", content=f"{HARNESS_SUMMARY_HISTORY_PREFIX}\n完成", anchor_seq=9)
    plain = HistoryItem(type="ai", role="assistant", content="普通回答", anchor_seq=10)
    marked, normal, _current = _assemble_messages([summary, plain], "下一问")
    assert marked.id == f"{SEGMENT_MESSAGE_ID_PREFIX}9" and marked.additional_kwargs[UNANCHORED_MESSAGE_KEY]
    assert not is_anchored_model_message(marked)
    assert UNANCHORED_MESSAGE_KEY not in normal.additional_kwargs and is_anchored_model_message(normal)
    # 标记只在 additional_kwargs，不进 wire 与前缀指纹。
    assert prefix_fingerprint([marked]) == prefix_fingerprint([AIMessage(content=marked.content)])


def test_anchor_ids_survive_add_messages_without_collapsing() -> None:
    merged = add_messages([], _assemble_messages(_history(), "下一问"))
    assert len(merged) == 5
    assert [m.id for m in merged[:2]] == [f"{SEGMENT_MESSAGE_ID_PREFIX}3", f"{SEGMENT_MESSAGE_ID_PREFIX}4"]
