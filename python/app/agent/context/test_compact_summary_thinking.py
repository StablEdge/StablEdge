"""同步压缩的独立摘要请求按会话的思考开关与档位 bind，与主对话请求同一组参数（``slot_effort.thinking_params``）。"""

from __future__ import annotations

import asyncio

import pytest

from app.agent.context.compact import compact_conversation, summary_call_for
from app.agent.slot_effort import state_thinking_params
from app.llm.proxy.constants import PARAM_REASONING_EFFORT, PARAM_THINKING, THINKING_DISABLED, THINKING_ENABLED
from app.primitives.messages import AIMessage, HumanMessage

SUMMARY = "<handoff_state>\n1. User Goal: ship it\n</handoff_state>"
EFFORT = "high"


class _Bound:
    def __init__(self, recorder: dict, kwargs: dict) -> None:
        self.recorder = recorder
        self.kwargs = kwargs

    async def ainvoke(self, _messages, config=None):
        self.recorder["invoked"] = dict(self.kwargs)
        return AIMessage(content=SUMMARY)


class _LLM:
    def __init__(self, recorder: dict) -> None:
        self.recorder = recorder

    def bind(self, **kwargs):
        return _Bound(self.recorder, kwargs)

    async def ainvoke(self, _messages, config=None):
        self.recorder["invoked"] = {}
        return AIMessage(content=SUMMARY)


class _Engine:
    def __init__(self, recorder: dict) -> None:
        self.recorder = recorder

    async def get_model(self, _model_id):
        return _LLM(self.recorder)


@pytest.mark.parametrize(
    ("state", "expected"),
    [
        (
            {"enable_thinking": True, "reasoning_effort": EFFORT},
            {PARAM_THINKING: THINKING_ENABLED, PARAM_REASONING_EFFORT: EFFORT},
        ),
        ({"enable_thinking": False, "reasoning_effort": EFFORT}, {PARAM_THINKING: THINKING_DISABLED}),
        ({"enable_thinking": True}, {}),
        ({}, {}),
    ],
)
def test_standalone_summary_binds_the_conversation_thinking_params(state: dict, expected: dict) -> None:
    recorder: dict = {}
    result = asyncio.run(
        compact_conversation(
            [HumanMessage(content="修登录 bug"), AIMessage(content="好的")],
            _Engine(recorder),
            state=state,
            model_id="test-model",
            context_window=200_000,
        )
    )
    assert not result.failed
    assert recorder["invoked"] == expected
    # 与主对话请求同源：两边都取 state_thinking_params。
    assert state_thinking_params(state) == expected


def test_summary_call_carries_thinking_from_state() -> None:
    call = summary_call_for(
        {"enable_thinking": False, "reasoning_effort": EFFORT}, model_id="m", context_window=1, tokens_before=1
    )
    assert call.enable_thinking is False and call.reasoning_effort == EFFORT
    default = summary_call_for({}, model_id="m", context_window=1, tokens_before=1)
    assert default.enable_thinking is True and default.reasoning_effort is None
