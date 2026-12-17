"""``add_messages`` 单测（对齐稿 §2.3 B8、§4.4）。

末尾的固定期望原是与 langgraph 1.2.16 ``add_messages`` 的差分（W9 删包时改成字面值）：
类型、内容、id 与报错文案都按它当时的输出写死，改实现时不要跟着改期望。
"""

from __future__ import annotations

from typing import Any

import pytest

from app.agent.runtime.reducers import REMOVE_ALL_MESSAGES, add_messages
from app.primitives.messages import AIMessage, AIMessageChunk, HumanMessage, RemoveMessage, ToolMessage


def _shape(messages: list[Any]) -> list[tuple[str, Any, str | None]]:
    return [(type(m).__name__, m.content, m.id) for m in messages]


def test_appends_and_assigns_missing_ids_in_place() -> None:
    old = [HumanMessage(content="a")]
    new = AIMessage(content="b")
    merged = add_messages(old, new)
    assert [m.content for m in merged] == ["a", "b"]
    assert old[0].id and new.id
    assert merged[1] is new


def test_same_id_replaces_in_place() -> None:
    old = [HumanMessage(content="a", id="1"), AIMessage(content="b", id="2"), HumanMessage(content="c", id="3")]
    merged = add_messages(old, [AIMessage(content="b2", id="2"), HumanMessage(content="d", id="4")])
    assert _shape(merged) == [
        ("HumanMessage", "a", "1"),
        ("AIMessage", "b2", "2"),
        ("HumanMessage", "c", "3"),
        ("HumanMessage", "d", "4"),
    ]
    assert [m.content for m in old] == ["a", "b", "c"]


def test_remove_message_deletes_and_re_add_cancels_removal() -> None:
    old = [HumanMessage(content="a", id="1"), AIMessage(content="b", id="2")]
    assert _shape(add_messages(old, [RemoveMessage(id="1")])) == [("AIMessage", "b", "2")]
    readded = add_messages(old, [RemoveMessage(id="1"), HumanMessage(content="a2", id="1")])
    assert _shape(readded) == [("HumanMessage", "a2", "1"), ("AIMessage", "b", "2")]


def test_remove_unknown_id_raises() -> None:
    with pytest.raises(ValueError, match=r"Attempting to delete a message with an ID that doesn't exist \('x'\)"):
        add_messages([HumanMessage(content="a", id="1")], [RemoveMessage(id="x")])


def test_remove_all_keeps_only_messages_after_the_last_marker() -> None:
    old = [HumanMessage(content="a", id="1")]
    new = [
        RemoveMessage(id=REMOVE_ALL_MESSAGES),
        HumanMessage(content="dropped", id="2"),
        RemoveMessage(id=REMOVE_ALL_MESSAGES),
        HumanMessage(content="kept", id="3"),
    ]
    assert _shape(add_messages(old, new)) == [("HumanMessage", "kept", "3")]


def test_chunks_and_tuples_are_coerced() -> None:
    merged = add_messages([("user", "hi")], [AIMessageChunk(content="yo", id="c1")])
    assert [type(m).__name__ for m in merged] == ["HumanMessage", "AIMessage"]
    assert merged[1].type == "ai"


def test_null_side_raises_with_langgraph_wording() -> None:
    with pytest.raises(ValueError, match=r"Only received: 'right'\.$"):
        add_messages(None, [HumanMessage(content="a")])
    with pytest.raises(ValueError, match=r"Only received: 'left'\.$"):
        add_messages([HumanMessage(content="a")], None)


def _cases() -> list[tuple[list[Any], Any]]:
    return [
        ([HumanMessage(content="a", id="1")], [AIMessage(content="b", id="2")]),
        ([HumanMessage(content="a", id="1")], AIMessage(content="b", id="1")),
        ([HumanMessage(content="a", id="1"), AIMessage(content="b", id="2")], [RemoveMessage(id="2")]),
        ([HumanMessage(content="a", id="1")], [RemoveMessage(id="1"), HumanMessage(content="z", id="1")]),
        (
            [HumanMessage(content="a", id="1")],
            [RemoveMessage(id=REMOVE_ALL_MESSAGES), ToolMessage(content="t", tool_call_id="call-1", id="9")],
        ),
        ([], [AIMessageChunk(content="c", id="5")]),
        ([], [("assistant", "x")]),
        ([HumanMessage(content="a", id="1")], [RemoveMessage(id="missing")]),
    ]


#: 与 ``_cases()`` 逐条对应；每条是 (类名, content, 有没有 id, 短 id 原文 / 补出来的 uuid 记 None)。
_EXPECTED: list[Any] = [
    [("HumanMessage", "a", True, "1"), ("AIMessage", "b", True, "2")],
    [("AIMessage", "b", True, "1")],
    [("HumanMessage", "a", True, "1")],
    [("HumanMessage", "z", True, "1")],
    [("ToolMessage", "t", True, "9")],
    [("AIMessage", "c", True, "5")],
    [("AIMessage", "x", True, None)],
    ("error", "Attempting to delete a message with an ID that doesn't exist ('missing')"),
]


@pytest.mark.parametrize("index", range(len(_cases())))
def test_matches_recorded_langgraph_outcome(index: int) -> None:
    assert len(_EXPECTED) == len(_cases())
    assert _outcome(*_cases()[index]) == _EXPECTED[index]


def _outcome(left: list[Any], right: Any) -> Any:
    try:
        merged = add_messages(left, right)
    except ValueError as exc:
        return "error", str(exc)
    # 没 id 的消息补的是 uuid，只比「有没有」。
    return [(type(m).__name__, m.content, bool(m.id), m.id if len(m.id or "") < 30 else None) for m in merged]
