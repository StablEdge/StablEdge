"""自研消息原语 vs 黄金样本（去 LangGraph 阶段3 录自 langchain_core 1.7，删包后不再重录）。

覆盖：消息构造与校验、``.text``、``model_copy``、相等比较（``messages.json``）；分片相加与转回消息
（``chunk_merge.json``）；reducer 入参归一（``coerce.json``）；DAB 事件 → 分片（``proxy_events.json``）。
任何一处与录制结果不同都算失败：这些形状会进检查点、差分回放和发给模型的请求体。
"""

from __future__ import annotations

import operator
from functools import reduce
from typing import Any

import pytest

from app.primitives._native.message_convert import convert_to_messages, message_chunk_to_message
from app.primitives.testing.native_goldens import (
    EXPECT,
    build_message,
    case_ids,
    decode_case_value,
    encode,
    error_record,
    load_golden,
    roundtrip,
)

_MESSAGES = load_golden("messages")
_MERGE = load_golden("chunk_merge")["merge"]
_COERCE = load_golden("coerce")["coerce"]
_EVENTS = load_golden("proxy_events")["cases"]


def _construct(case: dict[str, Any]) -> dict[str, Any]:
    try:
        message = build_message(case)
    except Exception as exc:  # noqa: BLE001 — 比的就是异常
        return error_record(exc)
    return {"encoded": encode(message), "text": str(message.text), "type": message.type}


@pytest.mark.parametrize("case", _MESSAGES["construct"], ids=case_ids(_MESSAGES["construct"]))
def test_construct_matches_golden(case: dict[str, Any]) -> None:
    assert roundtrip(_construct(case)) == case[EXPECT]


@pytest.mark.parametrize("case", _MESSAGES["copy"], ids=case_ids(_MESSAGES["copy"]))
def test_model_copy_matches_golden(case: dict[str, Any]) -> None:
    copied = build_message(case["base"]).model_copy(update=case["update"])
    assert roundtrip({"encoded": encode(copied), "text": str(copied.text)}) == case[EXPECT]


@pytest.mark.parametrize("case", _MESSAGES["equal"], ids=case_ids(_MESSAGES["equal"]))
def test_equality_matches_golden(case: dict[str, Any]) -> None:
    assert (build_message(case["left"]) == build_message(case["right"])) is case[EXPECT]


def _merge(case: dict[str, Any]) -> dict[str, Any]:
    try:
        total = reduce(operator.add, [build_message(spec) for spec in case["chunks"]])
        message = message_chunk_to_message(total)
    except Exception as exc:  # noqa: BLE001
        return error_record(exc)
    return {"sum": encode(total), "message": encode(message), "text": str(message.text)}


@pytest.mark.parametrize("case", _MERGE, ids=case_ids(_MERGE))
def test_chunk_merge_matches_golden(case: dict[str, Any]) -> None:
    assert roundtrip(_merge(case)) == case[EXPECT]


def _coerce(case: dict[str, Any]) -> dict[str, Any]:
    try:
        items = [message_chunk_to_message(m) for m in convert_to_messages(list(decode_case_value(case["items"])))]
    except Exception as exc:  # noqa: BLE001
        return error_record(exc)
    return {"messages": [encode(item) for item in items], "classes": [type(item).__name__ for item in items]}


@pytest.mark.parametrize("case", _COERCE, ids=case_ids(_COERCE))
def test_coerce_matches_golden(case: dict[str, Any]) -> None:
    assert roundtrip(_coerce(case)) == case[EXPECT]


def _events(case: dict[str, Any]) -> dict[str, Any]:
    from app.llm.proxy.stream_events import _STREAM_DONE, _iter_event_chunks

    acc: dict[int, dict] = {}
    frames: list[dict[str, Any]] = []
    produced: list[Any] = []
    try:
        for event in case["events"]:
            for chunk, token in _iter_event_chunks(event, acc):
                if chunk is _STREAM_DONE:
                    frames.append({"done": True})
                    continue
                frames.append({"chunk": encode(chunk.message), "token": token})
                produced.append(chunk.message)
    except Exception as exc:  # noqa: BLE001
        frames.append(error_record(exc))
    expect: dict[str, Any] = {"frames": frames}
    if produced:
        total = reduce(operator.add, produced)
        expect["sum"] = encode(total)
        expect["message"] = encode(message_chunk_to_message(total))
    return expect


@pytest.mark.parametrize("case", _EVENTS, ids=case_ids(_EVENTS))
def test_proxy_events_match_golden(case: dict[str, Any]) -> None:
    """``stream_events`` 把 DAB 事件转成的自研分片，与录制时 LC 分片的形状逐条一致。"""
    assert roundtrip(_events(case)) == case[EXPECT]
