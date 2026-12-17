"""NUL 剥离：工具函数本身、工具结果进模型上下文 / 事件流、历史回放三个出口。"""

from __future__ import annotations

import asyncio

import pytest

from app.agent.context.tool_budget import replayed_tool_text
from app.agent.nodes.tool_node import _run_one
from app.agent.services.nul_text import NUL_CHAR, NUL_DISPLAY_REPLACEMENT, mask_nul, strip_nul
from app.api.agent.message_builder import _build_human_message
from app.api.agent.stream_chunks import _truncate_tool_output
from app.primitives.tools import StructuredTool

_CASES = [
    pytest.param(f"{NUL_CHAR}abc", "abc", id="leading"),
    pytest.param(f"a{NUL_CHAR}b{NUL_CHAR}{NUL_CHAR}c", "abc", id="middle"),
    pytest.param(f"abc{NUL_CHAR}", "abc", id="trailing"),
    pytest.param(NUL_CHAR * 3, "", id="only_nul"),
]


@pytest.mark.parametrize(("raw", "expected"), _CASES)
def test_strip_nul_removes_every_nul(raw: str, expected: str) -> None:
    assert strip_nul(raw) == expected


def test_mask_nul_keeps_length_and_positions() -> None:
    raw = f"{NUL_CHAR}a{NUL_CHAR}\nb"
    masked = mask_nul(raw)
    assert masked == f"{NUL_DISPLAY_REPLACEMENT}a{NUL_DISPLAY_REPLACEMENT}\nb"
    assert len(masked) == len(raw)
    assert strip_nul(masked) == masked
    plain = "no nul"
    assert mask_nul(plain) is plain


def test_strip_nul_keeps_text_without_nul_and_other_control_chars() -> None:
    text = "tab\there\nline\x01"
    assert strip_nul(text) is text
    assert strip_nul("") == ""


@pytest.mark.parametrize(("raw", "expected"), _CASES)
def test_event_stream_tool_output_has_no_nul(raw: str, expected: str) -> None:
    assert _truncate_tool_output(raw) == expected


@pytest.mark.asyncio
@pytest.mark.parametrize(("raw", "expected"), _CASES)
async def test_tool_message_for_model_has_no_nul(raw: str, expected: str) -> None:
    async def read_file() -> str:
        return raw

    tool = StructuredTool.from_function(coroutine=read_file, name="read_file", description="Read file")
    message, result = await _run_one(
        {"id": "c1", "name": tool.name, "args": {}}, {tool.name: tool}, asyncio.Semaphore(1), {}
    )
    assert message.content == expected
    assert result["output"] == expected


@pytest.mark.parametrize(("raw", "expected"), _CASES)
def test_replayed_history_has_no_nul(raw: str, expected: str) -> None:
    assert replayed_tool_text(raw, None) == expected
    assert replayed_tool_text("", raw) == expected
    message = _build_human_message(
        f"<file:tf-1|a.jpg|D:/a.jpg>{raw}",
        None,
        thread_id="t",
        stream_id="s",
        model_key="m",
        historical=True,
    )
    assert message.content == f"<file:tf-1|a.jpg|D:/a.jpg>{expected}"
