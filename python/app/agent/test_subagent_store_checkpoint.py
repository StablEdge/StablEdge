"""子代理检查点经 ``se.msg/1`` 编解码（对齐稿 §5.1、§5.2；W3）。

旧检查点（无 ``checkpoint_schema``、消息是 ``messages_to_dict`` 形状）必须原样读回；新写出的检查点
多一个版本键，旧版本按白名单取键会忽略它。
"""

from __future__ import annotations

from app.agent.runtime.constants import CHECKPOINT_SCHEMA_KEY, CHECKPOINT_SCHEMA_VERSION
from app.agent.subagent_store import decode_checkpoint, encode_checkpoint
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage, messages_to_dict


def _history() -> list:
    return [
        HumanMessage(content="hi", id="h1"),
        AIMessage(content="", id="a1", tool_calls=[{"name": "read", "args": {"p": 1}, "id": "c1"}]),
        ToolMessage(content="ok", tool_call_id="c1", id="t1"),
    ]


def test_encode_writes_schema_version_and_legacy_message_shape() -> None:
    encoded = encode_checkpoint({"messages": _history(), "iteration": 3, "not_persisted": True})
    assert encoded[CHECKPOINT_SCHEMA_KEY] == CHECKPOINT_SCHEMA_VERSION
    assert encoded["messages"] == messages_to_dict(_history())
    assert encoded["iteration"] == 3
    assert "not_persisted" not in encoded


def test_legacy_checkpoint_without_schema_reads_back() -> None:
    legacy = {"messages": messages_to_dict(_history()), "iteration": 2}
    decoded = decode_checkpoint(legacy)
    assert decoded["messages"] == _history()
    assert decoded["iteration"] == 2


def test_round_trip_drops_schema_key_from_state() -> None:
    decoded = decode_checkpoint(encode_checkpoint({"messages": _history(), "cache_epoch": 2}))
    assert CHECKPOINT_SCHEMA_KEY not in decoded
    assert decoded == {"cache_epoch": 2, "messages": _history()}
