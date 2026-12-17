"""`tool_result` 帧的结构化 ``shell_outcome``（``tool_result_frame``）。

依赖 codegen 生成的 ``SHELL_END_*`` 常量（``npm run codegen:ipc``）。
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator

import pytest

from app.agent.constants import CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT
from app.agent.eventbus.testing import LcReplayMixin
from app.agent.services.wrapped_arguments import ARGUMENTS_UNWRAPPED_KEY, ARGUMENTS_UNWRAPPED_NOTICE
from app.api.agent import stream_routes
from app.api.agent.sse import SSE
from app.api.agent.stream_chunks import tool_result_output_fields
from app.api.agent.tool_result_frame import shell_outcome_of, tool_result_frame_fields
from app.ipc.generated_constants import SHELL_END_LINE_FRAME_FIELD
from app.tools.shell_outcome import find_shell_end, parse_shell_end_line, shell_end_line

OUTCOMES = [
    {"reason": "exited", "code": 3, "code_source": "process"},
    {"reason": "timeout", "code": None, "code_source": "unavailable", "wait_secs": 60},
    {"reason": "pattern_matched", "code": None, "code_source": "unavailable", "pattern": "BUILD OK = done"},
    {"reason": "exited", "code": 0, "code_source": "collapsed", "suspected_failure": True, "hint": "no_match"},
    {"reason": "exited", "code": 0, "code_source": "process", "hint": "native_masked", "last_native_code": 3},
    {"reason": "command_done", "code": None, "code_source": "unavailable"},
    {"reason": "still_running", "code": None, "code_source": "unavailable", "wait_secs": 4, "suspected_failure": True},
]

EXIT_1_LINE = "[shell_end reason=exited code=1 code_source=process]"


@pytest.mark.parametrize("outcome", OUTCOMES)
def test_parsing_the_rendered_line_gives_back_the_outcome(outcome: dict) -> None:
    assert parse_shell_end_line(shell_end_line(outcome)) == outcome


@pytest.mark.parametrize(
    "line",
    ["", "[exit_code: 1]", "[shell_end]", "[shell_end code=1 code_source=process]", "shell_end reason=exited code=1"],
)
def test_lines_that_are_not_shell_end_parse_to_none(line: str) -> None:
    assert parse_shell_end_line(line) is None


def test_find_takes_the_last_line() -> None:
    text = f"[stdout]\n{EXIT_1_LINE}\n[exit_code: 0]\n[shell_end reason=exited code=0 code_source=process]"
    assert find_shell_end(text) == {"reason": "exited", "code": 0, "code_source": "process"}


def test_only_the_terminal_tools_final_line_counts() -> None:
    # 命令自己 echo 出来的同形文字在中间，sidecar 追加的真行在最后。
    spoofed = f"[stdout]\n{EXIT_1_LINE}\nok\n[exit_code: 0]\n[shell_end reason=exited code=0 code_source=process]\n"
    assert shell_outcome_of("terminal", spoofed) == {"reason": "exited", "code": 0, "code_source": "process"}
    # 老宿主没给 outcome：最后一行不是 shell_end，中间那行不认。
    assert shell_outcome_of("terminal", f"[stdout]\n{EXIT_1_LINE}\n[exit_code: 0]") is None
    # 其他工具读到的文件内容恰好以这行结尾，也不认。
    assert shell_outcome_of("text_file", EXIT_1_LINE) is None


def test_frame_fields_keep_output_and_add_the_outcome() -> None:
    raw = f"[stdout]\nboom\n[exit_code: 1]\n{EXIT_1_LINE}"
    fields = tool_result_frame_fields("terminal", raw)
    assert fields["output"] == tool_result_output_fields(raw)["output"]
    assert fields[SHELL_END_LINE_FRAME_FIELD] == {"reason": "exited", "code": 1, "code_source": "process"}


def test_frames_without_a_shell_end_line_are_unchanged() -> None:
    for tool, raw in (("terminal", "[stdout]\nok\n[exit_code: 0]"), ("text_file", "hello")):
        assert tool_result_frame_fields(tool, raw) == tool_result_output_fields(raw)


def test_notices_go_in_front_and_do_not_hide_the_outcome() -> None:
    metadata = {ARGUMENTS_UNWRAPPED_KEY: True}
    raw = f"[stdout]\nok\n[exit_code: 0]\n{shell_end_line(OUTCOMES[0])}"
    fields = tool_result_frame_fields("terminal", raw, metadata, {}, notices=True)
    assert ARGUMENTS_UNWRAPPED_NOTICE in fields["output"]
    assert fields["output"].endswith(shell_end_line(OUTCOMES[0]))
    assert fields[SHELL_END_LINE_FRAME_FIELD] == OUTCOMES[0]


class _Graph(LcReplayMixin):
    def __init__(self, events: list[dict]) -> None:
        self._events = events

    def astream_events(self, _state: dict, *, config: dict, version: str) -> AsyncIterator[dict]:
        async def _iter() -> AsyncIterator[dict]:
            for evt in self._events:
                yield evt

        return _iter()


def _tool_results(events: list[dict]) -> list[dict]:
    async def _run() -> list[str]:
        stream = stream_routes._react_event_stream(
            graph=_Graph(events),
            initial_state={},
            config_dict={},
            cancel_event=asyncio.Event(),
            thread_id="thread",
            log=logging.getLogger("test.tool_result_frame"),
        )
        return [chunk async for chunk in stream]

    frames = [json.loads(frame[len("data: ") :]) for frame in asyncio.run(_run())]
    return [frame for frame in frames if frame["type"] == SSE.TOOL_RESULT]


def test_stream_carries_shell_outcome_on_terminal_results_only(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(stream_routes, "drain_agent_outputs", lambda _stream_id: [])
    terminal_out = f"[stdout]\nboom\n[exit_code: 1]\n{EXIT_1_LINE}"
    results = _tool_results(
        [
            {
                "event": "on_tool_end",
                "name": "terminal",
                "metadata": {"tool_call_id": "c1"},
                "data": {"output": terminal_out},
            },
            {
                "event": "on_tool_end",
                "name": "text_file",
                "metadata": {"tool_call_id": "c2"},
                "data": {"output": EXIT_1_LINE},
            },
            {
                "event": "on_custom_event",
                "name": CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT,
                "metadata": {},
                "data": {"tool": "terminal", "call_id": "c3", "output": "ISSUE_EXEC_CAP_DENIED: 未执行"},
            },
        ]
    )
    by_call = {frame["call_id"]: frame for frame in results}
    assert by_call["c1"][SHELL_END_LINE_FRAME_FIELD] == {"reason": "exited", "code": 1, "code_source": "process"}
    assert by_call["c1"]["output"] == terminal_out
    assert SHELL_END_LINE_FRAME_FIELD not in by_call["c2"]
    assert SHELL_END_LINE_FRAME_FIELD not in by_call["c3"]
