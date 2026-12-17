"""差分对黄金文件：Lite 主路径——单轮、多轮并发工具、thinking、迭代上限、递归上限、多模态、工具异常、第二轮历史。

场景编号对应对齐稿 §7.2 的 S1～S3、S10、S11、S21～S23。做法见 ``testing/parity.py``：
跑一遍，与批 1 用 langgraph 录的黄金文件逐项比较 wire / SSE / state。
"""

from __future__ import annotations

from typing import Any, Final

import pytest

from app.agent.runtime.testing.builders import scenario
from app.agent.runtime.testing.parity import Scenario, assert_parity, default_config
from app.agent.runtime.testing.scripted_dab import DabTurn, calls, done, reply, text_delta, thinking, usage
from app.agent.runtime.testing.states import turn_state
from app.agent.runtime.testing.stream_checks import FRAME_TOOL_DELTA
from app.agent.runtime.testing.tools import CALC_TOOL, ECHO_PREFIX, READER_TOOL, echo_tool, failing_tool

READ: Final = READER_TOOL
CALC: Final = CALC_TOOL
#: 1×1 透明 PNG（多模态场景只比请求体里图片块的形状）。
PNG_DATA_URL: Final = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)
THINKING_TEXT: Final = "先看一下文件"
THINKING_BLOCKS: Final = [{"type": "thinking", "thinking": THINKING_TEXT, "signature": "sig-parity"}]
#: S11：递归上限压小到几步之内（生产是 4096）。agent / tools / background_inbox 一圈 3 步，6 步跑不完两圈。
SMALL_RECURSION_LIMIT: Final = 6
SMALL_MAX_ITERATIONS: Final = 2
LOOP_TURNS: Final = 6


def _readers(_ctx: Any) -> list[Any]:
    return [echo_tool(READ), echo_tool(CALC)]


def _read_call(index: int) -> DabTurn:
    return DabTurn(calls((f"call_loop_{index}", READ, {"path": f"f{index}.txt"})))


def _loop_script() -> list[DabTurn]:
    """一直要工具的模型：迭代上限 / 递归上限两个场景用，回合数给足，用不完不报错。"""
    return [_read_call(index) for index in range(LOOP_TURNS)]


def _multimodal_state(thread_id: str) -> dict[str, Any]:
    from app.primitives.messages import HumanMessage

    blocks = [{"type": "text", "text": "图里是什么？"}, {"type": "image_url", "image_url": {"url": PNG_DATA_URL}}]
    return turn_state(
        "图里是什么？", thread_id=thread_id, messages=[HumanMessage(content=blocks)], model_supports_vision=True
    )


def _second_turn_state(thread_id: str) -> dict[str, Any]:
    """第二轮：上一轮的问、工具往返和答都在历史里（消息 id 固定，模拟前端 anchor_seq 映射后的历史）。"""
    from app.primitives.messages import AIMessage, HumanMessage, ToolMessage

    call = {"id": "call_hist_1", "name": READ, "args": {"path": "a.txt"}}
    history = [
        HumanMessage(content="读一下 a.txt", id="msg-1"),
        AIMessage(content="", tool_calls=[call], id="msg-2"),
        ToolMessage(content=f"{ECHO_PREFIX} {READ} a.txt", tool_call_id="call_hist_1", name=READ, id="msg-3"),
        AIMessage(content="a.txt 里是示例文本。", id="msg-4"),
        HumanMessage(content="再总结一句", id="msg-5"),
    ]
    return turn_state("再总结一句", thread_id=thread_id, messages=history)


SCENARIOS: Final[list[Scenario]] = [
    scenario("s01_lite_single_turn", lambda: [DabTurn(reply("你好，我在。"))]),
    scenario(
        "s02_parallel_tools",
        lambda: [
            DabTurn(calls(("call_r1", READ, {"path": "a.txt"}), ("call_g1", CALC, {"path": "b.txt"}))),
            DabTurn(calls(("call_r2", READ, {"path": "c.txt"}))),
            DabTurn(reply("三个文件都看过了。")),
        ],
        tools=_readers,
        content="看看 a、b、c 三个文件",
    ),
    scenario(
        "s03_thinking_blocks_replayed",
        lambda: [
            DabTurn(
                [
                    thinking(THINKING_TEXT),
                    *calls(("call_t1", READ, {"path": "a.txt"}))[:-1],
                    done(usage=usage(12, 6), thinking_blocks=THINKING_BLOCKS),
                ]
            ),
            DabTurn([thinking("可以回答了"), text_delta("看完了。"), done(usage=usage(20, 4))]),
        ],
        tools=_readers,
    ),
    scenario(
        "s10_max_iterations",
        _loop_script,
        tools=_readers,
        state={"max_iterations": SMALL_MAX_ITERATIONS},
        no_token_reason="每轮只调工具，到迭代上限就收尾，没有文字回复",
        stream_frame=FRAME_TOOL_DELTA,
    ),
    scenario(
        "s11_recursion_limit",
        _loop_script,
        tools=_readers,
        config=lambda thread_id: {**default_config(thread_id), "recursion_limit": SMALL_RECURSION_LIMIT},
        # langgraph 录的黄金文件末帧就是 error（超限文案）：本场景测的正是超限报错。
        expect_error=True,
        no_token_reason="每轮只调工具，撞递归上限报错，没有文字回复",
        stream_frame=FRAME_TOOL_DELTA,
    ),
    scenario(
        "s21_multimodal_image",
        lambda: [DabTurn(reply("一张 1 像素的透明图。"))],
        state_factory=_multimodal_state,
        multimodal=True,
    ),
    scenario(
        "s22_tool_error_message",
        lambda: [DabTurn(calls(("call_bad", CALC, {"path": "x.txt"}))), DabTurn(reply("计算失败了。"))],
        tools=lambda _ctx: [echo_tool(READ), failing_tool(CALC, "磁盘不可读")],
    ),
    scenario(
        "s23_second_turn_history",
        lambda: [DabTurn(reply("a.txt 是示例文本。"))],
        tools=_readers,
        state_factory=_second_turn_state,
    ),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", SCENARIOS, ids=lambda case: case.name)
async def test_lite_parity(case: Scenario) -> None:
    await assert_parity(case)
