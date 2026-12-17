"""差分对黄金文件（批 1 录制）：人在回路与取消——工具中取消、提问卡、审批卡、模型流中途取消。

场景编号对应对齐稿 §7.2 的 S16～S19。「用户」由 ``Scenario.on_frame`` 扮演：收到提问卡 / 审批卡帧当场作答；
取消也在收到某一帧时触发，此时消费方停在这一帧上，之后出哪些帧由引擎的取消语义决定，可以逐帧比较。

提问卡（``ask_user_tool.dispatch_and_wait``）不带 config 发事件，靠当前 context 里的事件出口找到本轮主流——
S17 同时验证引擎把节点的 context 设对了。
"""

from __future__ import annotations

from typing import Any, Final
from unittest.mock import patch

import pytest

from app.agent.runtime.testing.builders import scenario
from app.agent.runtime.testing.parity import RunContext, Scenario, assert_parity
from app.agent.runtime.testing.scripted_dab import DabTurn, calls, reply, text_delta
from app.agent.runtime.testing.stream_checks import FRAME_TOOL_DELTA
from app.agent.runtime.testing.tools import READER_TOOL, blocking_tool, echo_tool, write_tool

#: 不能用 read 这类旧工具名：执行前会被改写成 text_file，阻塞桩根本不跑（批 1 的 s16 即此，见 ``testing/tools``）。
READ: Final = READER_TOOL
TEXT_FILE: Final = "text_file"
SIGNAL_TOOL_STARTED: Final = "tool_started"
FRAME_TYPE: Final = "type"
FRAME_TOOL_START: Final = "tool_start"
FRAME_TOKEN: Final = "token"
FRAME_ASK: Final = "ask_user_question"
FRAME_APPROVAL: Final = "tool_permission_request"
ANSWER: Final = "用方案 A"
#: 超时场景的等待秒数（卡片帧里的 ``timeout_seconds`` 四舍五入后是 0，与录制时一致）。
SHORT_TIMEOUT: Final = 0.05
#: 模型流挂起点：发完第一个 delta 后卡住，等取消。
HOLD_AFTER_FIRST: Final = 1
#: 等首个 token 才取消；token 不到就会一直挂着（12-01 LG 全量：model_delta 分片类型错导致没有 token），限时给短。
CANCEL_ON_TOKEN_TIMEOUT: Final = 15.0
_ASK_ARGS: Final = {"question": "用哪个方案？", "options": [{"label": "方案 A"}, {"label": "方案 B"}]}
_WRITE_ARGS: Final = {"action": "create", "path": "notes.txt", "content": "hello"}


def _ask_tool(_ctx: RunContext) -> list[Any]:
    from app.tools.ask_user_tool import ask_user

    return [ask_user]


def _blocking(ctx: RunContext) -> list[Any]:
    return [blocking_tool(READ, ctx.signals[SIGNAL_TOOL_STARTED], ctx.notes)]


async def _cancel_once_tool_runs(ctx: RunContext, frame: dict[str, Any]) -> None:
    if frame.get(FRAME_TYPE) == FRAME_TOOL_START:
        await ctx.signals[SIGNAL_TOOL_STARTED].wait()
        ctx.cancel_event.set()


def _tool_saw_cancel(ctx: RunContext) -> None:
    started = ctx.signals[SIGNAL_TOOL_STARTED].is_set()
    assert ctx.notes == [READ], f"阻塞工具没有收到取消：notes={ctx.notes} 工具开始过={started}"


def _cancel_on_first_token(ctx: RunContext, frame: dict[str, Any]) -> None:
    if frame.get(FRAME_TYPE) == FRAME_TOKEN:
        ctx.cancel_event.set()


def _stream_closed(ctx: RunContext) -> None:
    assert ctx.dab.turn("main", 0).closed, "取消后到 DAB 的流没有关闭"


def _answer_question(_ctx: RunContext, frame: dict[str, Any]) -> None:
    from app.tools.ask_user_tool import submit_answer

    if frame.get(FRAME_TYPE) == FRAME_ASK:
        assert submit_answer(str(frame["question_id"]), ANSWER)


def _approval(approved: bool) -> Any:
    def answer(_ctx: RunContext, frame: dict[str, Any]) -> None:
        from app.agent.services.tool_permissions import permission_manager

        if frame.get(FRAME_TYPE) == FRAME_APPROVAL:
            assert permission_manager.submit_approval(str(frame["approval_id"]), approved)

    return answer


def _short_ask_timeout(_ctx: RunContext) -> Any:
    return patch("app.tools.ask_user_tool.ANSWER_TIMEOUT_SECONDS", SHORT_TIMEOUT)


def _short_approval_timeout(_ctx: RunContext) -> Any:
    from app.config import config

    return patch.object(config, "approval_timeout_seconds", SHORT_TIMEOUT)


def _ask_script() -> list[DabTurn]:
    return [DabTurn(calls(("call_ask", "ask_user", _ASK_ARGS))), DabTurn(reply("好的，按回答办。"))]


def _write_script() -> list[DabTurn]:
    return [DabTurn(calls(("call_write", TEXT_FILE, _WRITE_ARGS))), DabTurn(reply("处理完了。"))]


def _writer(_ctx: RunContext) -> list[Any]:
    return [write_tool(TEXT_FILE)]


SCENARIOS: Final[list[Scenario]] = [
    scenario(
        "s16_cancel_during_tool",
        lambda: [DabTurn(calls(("call_block", READ, {"path": "big.txt"})))],
        tools=_blocking,
        on_frame=_cancel_once_tool_runs,
        verify=_tool_saw_cancel,
        no_token_reason="模型只出了工具调用，工具执行中就取消",
        stream_frame=FRAME_TOOL_DELTA,
    ),
    scenario("s17_ask_user_answered", _ask_script, tools=_ask_tool, on_frame=_answer_question),
    scenario("s17b_ask_user_timeout", _ask_script, tools=_ask_tool, patches=_short_ask_timeout),
    scenario("s18_approval_approved", _write_script, tools=_writer, on_frame=_approval(True)),
    scenario("s18b_approval_rejected", _write_script, tools=_writer, on_frame=_approval(False)),
    scenario("s18c_approval_timeout", _write_script, tools=_writer, patches=_short_approval_timeout),
    scenario(
        "s19_cancel_mid_model_stream",
        lambda: [DabTurn([text_delta("先说"), text_delta("后半句")], hold_after=HOLD_AFTER_FIRST)],
        tools=lambda _ctx: [echo_tool(READ)],
        on_frame=_cancel_on_first_token,
        verify=_stream_closed,
        timeout_seconds=CANCEL_ON_TOKEN_TIMEOUT,
    ),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", SCENARIOS, ids=lambda case: case.name)
async def test_hitl_parity(case: Scenario) -> None:
    await assert_parity(case)
