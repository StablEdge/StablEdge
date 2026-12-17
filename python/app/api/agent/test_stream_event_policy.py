"""隐藏工具 ``tool_delta`` 的外发策略：首帧占位、参数增量丢弃、槽位复用时不误丢。"""

from __future__ import annotations

from app.api.agent.stream_event_policy import drop_hidden_tool_delta

HIDDEN = "ask_user"
VISIBLE = "shell"


def _delta(index: int, name: str = "", args: str = "", call_id: str = "") -> dict:
    return {"name": name, "args": args, "id": call_id, "call_id": call_id, "index": index}


def test_hidden_first_delta_is_kept_without_args() -> None:
    indices: set[int] = set()
    ids: set[str] = set()
    first = _delta(1, HIDDEN, '{"question":', "call-ask")
    assert drop_hidden_tool_delta(first, indices, ids) is False
    assert (first["args"], first["hidden"]) == ("", True)
    assert drop_hidden_tool_delta(_delta(1, args='"x"}'), indices, ids) is True
    assert drop_hidden_tool_delta(_delta(0, args="{}", call_id="call-ask"), indices, ids) is True


def test_visible_deltas_pass_and_reclaim_a_hidden_slot() -> None:
    indices: set[int] = set()
    ids: set[str] = set()
    drop_hidden_tool_delta(_delta(0, HIDDEN, call_id="call-ask"), indices, ids)
    visible = _delta(0, VISIBLE, '{"command":', "call-sh")
    assert drop_hidden_tool_delta(visible, indices, ids) is False
    assert "hidden" not in visible
    assert drop_hidden_tool_delta(_delta(0, args='"ls"}'), indices, ids) is False
