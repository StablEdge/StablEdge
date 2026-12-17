"""dev 实机抓包的 DAB SSE ``tool_calls`` 帧回放（2026-11-13 23:08 / 23:14，脱敏）。

抓包记录的是 sidecar 收到、``_iter_event_chunks`` 处理之前的原始 ``delta.tool_calls``
（``context_dump.note_capture_tool_deltas``），所以这里逐行回放就是 sidecar 当时的真实输入。
同一句「调用一次 terminal 执行 echo capture-ok」，出站 terminal schema 都是根 ``oneOf``、顶层
``properties`` 为空（dev 尚未含根 oneOf 提字段的修复）：

- glm-5.3-flashx：两次都只有一帧，``arguments`` 恰为 ``{}``——参数在到达 sidecar 之前就是空的，
  sidecar 在 done 边界按缺 ``action`` 拦下；
- 第二次重试切到 kimi-k3.1-pro 与另起会话的 kimi-k3：参数分十几片到达，后续片重复 id、
  ``name`` 为空串，中文与转义反斜杠被切在片中间，sidecar 拼出完整参数。

脱敏：调用 id 换成同形状的假值，工作目录换成示例路径（保留中文分片与 ``\\\\`` 转义分片）。
"""

from __future__ import annotations

import json
from functools import reduce
from operator import add
from typing import Any

import pytest

from app.llm.proxy import stream_events as stream_events_mod
from app.llm.proxy.required_tool_args import ACTION_FIELD
from app.llm.proxy.tool_call_guard import IncompleteToolCallError, is_missing_args_failure

TOOL_NAME = "terminal"
DONE_EVENT = {"type": "done", "stop_reason": "tool_use"}
KIMI_PRO_CALL_ID = "terminal_0_aaaa0001"
KIMI_K3_CALL_ID = "terminal_0_bbbb0002"
EMPTY_OBJECT_ARGS = "{}"

#: glm-5.3-flashx 两次请求各自唯一的一帧（round-0001 / round-0002 完全相同，只差调用 id）。
GLM_FRAMES = r"""
[{"index": 1, "id": "call_0123456789abcdef01234567", "function": {"name": "terminal", "arguments": "{}"}}]
"""

#: 重试切到 kimi-k3.1-pro 后的同一轮（round-0003），共 27 帧。
KIMI_PRO_FRAMES = r"""
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "terminal", "arguments": "{\"action\":\""}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "execute"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "\""}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": ",\"action_name\":\""}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "执行"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "输出"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "测试"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "\""}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": ",\"command\":\""}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "echo"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": " capture"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "-"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "ok"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "\""}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": ",\"mode\":\""}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "ones"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "hot"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "\""}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": ",\"timeout\":"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "60"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": ",\"working_directory\":\""}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "D"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": ":\\\\"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "示例"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "目录"}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "\""}}]
[{"index": 1, "id": "terminal_0_aaaa0001", "function": {"name": "", "arguments": "}"}}]
"""

#: 另起会话直接选 kimi-k3 的第一轮（round-0001），共 10 帧。
KIMI_K3_FRAMES = r"""
[{"index": 1, "id": "terminal_0_bbbb0002", "function": {"name": "terminal", "arguments": "{"}}]
[{"index": 1, "id": "terminal_0_bbbb0002", "function": {"name": "", "arguments": "\"action\":\""}}]
[{"index": 1, "id": "terminal_0_bbbb0002", "function": {"name": "", "arguments": "execute\""}}]
[{"index": 1, "id": "terminal_0_bbbb0002", "function": {"name": "", "arguments": ",\"action_name\":\""}}]
[{"index": 1, "id": "terminal_0_bbbb0002", "function": {"name": "", "arguments": "执行 echo "}}]
[{"index": 1, "id": "terminal_0_bbbb0002", "function": {"name": "", "arguments": "命令"}}]
[{"index": 1, "id": "terminal_0_bbbb0002", "function": {"name": "", "arguments": "\""}}]
[{"index": 1, "id": "terminal_0_bbbb0002", "function": {"name": "", "arguments": ",\"command\":\"echo capture"}}]
[{"index": 1, "id": "terminal_0_bbbb0002", "function": {"name": "", "arguments": "-ok"}}]
[{"index": 1, "id": "terminal_0_bbbb0002", "function": {"name": "", "arguments": "\"}"}}]
"""

KIMI_PRO_ARGS: dict[str, Any] = {
    "action": "execute",
    "action_name": "执行输出测试",
    "command": "echo capture-ok",
    "mode": "oneshot",
    "timeout": 60,
    "working_directory": "D:\\示例目录",
}
KIMI_K3_ARGS: dict[str, Any] = {
    "action": "execute",
    "action_name": "执行 echo 命令",
    "command": "echo capture-ok",
}
KIMI_PRO_FRAME_COUNT = 27
KIMI_K3_FRAME_COUNT = 10


def _events(frames: str) -> list[dict[str, Any]]:
    """抓包 jsonl 每行是一帧的 ``tool_calls``，还原成 DAB SSE ``delta`` 事件。"""
    lines = [line for line in frames.strip().splitlines() if line]
    return [{"type": "delta", "tool_calls": json.loads(line)} for line in lines]


def _replay(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    acc: dict[int, dict] = {}
    chunks: list[Any] = []
    for event in [*events, DONE_EVENT]:
        for chunk, _ in stream_events_mod._iter_event_chunks(event, acc, None):
            if chunk is stream_events_mod._STREAM_DONE:
                break
            chunks.append(chunk)
    message = reduce(add, [chunk.message for chunk in chunks])
    return list(message.tool_calls)


def test_fixture_frame_counts_match_the_capture() -> None:
    assert len(_events(GLM_FRAMES)) == 1
    assert len(_events(KIMI_PRO_FRAMES)) == KIMI_PRO_FRAME_COUNT
    assert len(_events(KIMI_K3_FRAMES)) == KIMI_K3_FRAME_COUNT


def test_glm_single_empty_object_frame_is_stopped_at_done() -> None:
    """GLM 一次给出 ``{}``：sidecar 收到的就是空对象，按缺 ``action`` 拦下而不是进工具层。"""
    with pytest.raises(IncompleteToolCallError) as caught:
        _replay(_events(GLM_FRAMES))
    assert caught.value.tool_name == TOOL_NAME
    assert caught.value.args_len == len(EMPTY_OBJECT_ARGS)
    assert caught.value.missing_fields == (ACTION_FIELD,)
    assert is_missing_args_failure(caught.value)


@pytest.mark.parametrize(
    ("frames", "call_id", "expected"),
    [
        (KIMI_PRO_FRAMES, KIMI_PRO_CALL_ID, KIMI_PRO_ARGS),
        (KIMI_K3_FRAMES, KIMI_K3_CALL_ID, KIMI_K3_ARGS),
    ],
    ids=["kimi-k3.1-pro", "kimi-k3"],
)
def test_kimi_fragments_with_repeated_id_and_blank_name_rebuild_every_argument(
    frames: str, call_id: str, expected: dict[str, Any]
) -> None:
    calls = _replay(_events(frames))
    assert len(calls) == 1
    assert calls[0]["id"] == call_id
    assert calls[0]["name"] == TOOL_NAME
    assert calls[0]["args"] == expected
