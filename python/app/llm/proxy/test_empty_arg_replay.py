"""现场回放：2026-10-26 内部版 `thread-1793011229325` 的工具调用参数（脱敏）。

夹具 `testdata/empty_arg_replay.json` 由内部版 `user.db` 只读提取：
- `bad_calls`：现场 27 个以 `"new_text": }` 结尾的坏调用（上游丢了最外层 `""`），
  每个都要解析成删除操作，流式逐片下发时同样如此；
- `valid_calls`：同一对话里原本合法的参数（去重、2000 字符以内），修复逻辑不得改动任何一个。

库里只存拼好的最终参数，没有原始流式片段；流式用例按多种片长切分最终参数回放。
脱敏只改字符串内部字符，JSON 结构、长度与转义形态保持原样。
"""

from __future__ import annotations

import json
from functools import reduce
from operator import add
from pathlib import Path
from typing import Any

import pytest

from app.llm.proxy import stream_events as stream_events_mod
from app.llm.proxy.tool_args_repair import repair_missing_values
from app.llm.proxy.tool_call import parse_arguments
from app.llm.proxy.tool_call_guard import INVALID_TOOL_ARGS_KWARG

FIXTURE_PATH = Path(__file__).parent / "testdata" / "empty_arg_replay.json"
FIELD_BAD_CALLS = 27
# 1 字符切分能让缺值缺口落在任意片边界上；其余片长覆盖常见的上游分帧。
FRAGMENT_SIZES = (1, 7, 64)
VALID_FRAGMENT_SIZE = 16
DELETED = ""

_FIXTURE: dict[str, Any] = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
_BAD = _FIXTURE["bad_calls"]
_VALID = _FIXTURE["valid_calls"]


def _ids(entries: list[dict[str, Any]]) -> list[str]:
    return [entry["id"] for entry in entries]


def _stream_args(tool: str, raw: str, size: int) -> tuple[dict[str, Any], dict[str, Any]]:
    """按 `size` 切片走流式边界，返回聚合后的参数与收尾附加字段。"""
    acc: dict[int, dict] = {}
    chunks: list[Any] = []
    events: list[dict[str, Any]] = []
    for start in range(0, len(raw), size):
        function: dict[str, Any] = {"arguments": raw[start : start + size]}
        if start == 0:
            function["name"] = tool
        events.append({"type": "delta", "tool_calls": [{"index": 0, "id": "call_replay", "function": function}]})
    events.append({"type": "done"})
    for event in events:
        for chunk, _ in stream_events_mod._iter_event_chunks(event, acc):
            if chunk is stream_events_mod._STREAM_DONE:
                break
            chunks.append(chunk)
    message = reduce(add, [chunk.message for chunk in chunks])
    assert len(message.tool_calls) == 1
    return message.tool_calls[0]["args"], message.additional_kwargs


def test_fixture_holds_all_field_bad_calls() -> None:
    assert len(_BAD) == FIELD_BAD_CALLS
    assert _VALID


@pytest.mark.parametrize("entry", _BAD, ids=_ids(_BAD))
def test_bad_call_parses_as_deletion(entry: dict[str, Any]) -> None:
    raw = entry["args"]
    assert raw.endswith('": }')
    repaired, count = repair_missing_values(raw)
    assert count == 1
    assert repaired == raw[:-1] + '""}'
    args = parse_arguments(raw)
    assert args["action"] == "modify"
    assert args["old_text"]
    assert args["new_text"] == DELETED


@pytest.mark.parametrize("size", FRAGMENT_SIZES)
@pytest.mark.parametrize("entry", _BAD, ids=_ids(_BAD))
def test_bad_call_streamed_aggregates_as_deletion(entry: dict[str, Any], size: int) -> None:
    args, extra = _stream_args(entry["tool"], entry["args"], size)
    assert args == parse_arguments(entry["args"])
    assert args["new_text"] == DELETED
    assert INVALID_TOOL_ARGS_KWARG not in extra


@pytest.mark.parametrize("entry", _VALID, ids=_ids(_VALID))
def test_valid_call_untouched(entry: dict[str, Any]) -> None:
    raw = entry["args"]
    assert repair_missing_values(raw) == (raw, 0)
    assert parse_arguments(raw) == json.loads(raw)
    args, extra = _stream_args(entry["tool"], raw, VALID_FRAGMENT_SIZE)
    assert args == json.loads(raw)
    assert INVALID_TOOL_ARGS_KWARG not in extra
