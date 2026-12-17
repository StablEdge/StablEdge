"""差分对黄金文件（批 1 录制）：子图——fork 技能、前台 / 后台子代理、子代理运行中取消父流。

场景编号对应对齐稿 §7.2 的 S12～S14、S20（团队成员 S15 / S24 在 ``test_parity_team.py``）。子图里的模型请求
同样走 ``/llm/chat/stream``，DAB 按请求体分道。子代理是真实 ``build_agent_graph`` 嵌套运行，
子图事件进不进主流（总线的子树出口）是差分重点。
"""

from __future__ import annotations

from collections.abc import Callable
from contextlib import ExitStack, contextmanager
from typing import Any, Final
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.runtime.testing.builders import (
    PARITY_STREAM_ID,
    lane_count,
    scenario,
    settle_background,
    until,
)
from app.agent.runtime.testing.env import ParityEngine
from app.agent.runtime.testing.parity import RunContext, Scenario, assert_parity
from app.agent.runtime.testing.scripted_dab import DabTurn, calls, reply, route_by_field
from app.agent.runtime.testing.stream_checks import FRAME_TOOL_DELTA
from app.agent.runtime.testing.tools import READER_TOOL, echo_tool

MAIN: Final = "main"
SUB: Final = "sub"
FORK_SKILL: Final = "parity-fork"
FRAME_TYPE: Final = "type"
FRAME_TOOL_START: Final = "tool_start"
FRAME_APPROVAL: Final = "tool_permission_request"
BACKGROUND_SUB_TURNS: Final = 2
_SUB_ROUTER: Final = route_by_field("purpose", {"subagent": SUB})


def _approve(_ctx: RunContext, frame: dict[str, Any]) -> None:
    from app.agent.services.tool_permissions import permission_manager

    if frame.get(FRAME_TYPE) == FRAME_APPROVAL:
        assert permission_manager.submit_approval(str(frame["approval_id"]), True)


# ---- S12 fork 技能 ----


def _fork_graph(_ctx: RunContext) -> Any:
    from app.agent.graph import build_agent_graph
    from app.skills.registry import SkillMetadata, SkillRegistry
    from app.tools.skill_tool import SkillTool

    registry = SkillRegistry()
    registry.register(
        SkillMetadata(name=FORK_SKILL, description="差分用 fork 技能", instructions="按要点总结。", context="fork")
    )
    tools = [SkillTool(registry=registry), echo_tool(READER_TOOL)]
    return build_agent_graph(ParityEngine(), tools, skill_registry=registry)


def _fork_script() -> list[DabTurn]:
    load = {"action_name": "运行技能", "skill_name": FORK_SKILL, "action": "load"}
    return [DabTurn(calls(("call_fork", "skill", load))), DabTurn(reply("fork 结论")), DabTurn(reply("技能跑完了。"))]


# ---- S13 / S14 / S20 子代理 ----


def _subagent_graph(_ctx: RunContext) -> Any:
    from app.agent.graph import build_agent_graph
    from app.agent.subagents import create_default_registry
    from app.tools.delegate import create_subagent_tool

    engine = ParityEngine()
    base = [echo_tool(READER_TOOL)]
    return build_agent_graph(engine, [*base, create_subagent_tool(engine, create_default_registry(), base, None)])


@contextmanager
def _subagent_patches(_ctx: RunContext) -> Any:
    with ExitStack() as stack:
        stack.enter_context(patch("app.tools.delegate._resolve_subagent_vision", new=AsyncMock(return_value=False)))
        stack.enter_context(patch("app.tools.delegate_run.record_subagent_run"))
        yield


def _delegate(wait: bool) -> DabTurn:
    args = {"name": "quick", "task": "查一下配置项", "title": "查配置", "wait": wait}
    return DabTurn(calls(("call_sub", "subagent_tool", args)))


def _background_turns() -> list[DabTurn]:
    """后台子代理可能被催一次 report_result，回合给足；用不完不报错。"""
    return [DabTurn(reply("后台结论")) for _ in range(BACKGROUND_SUB_TURNS)]


def _detached_script() -> dict[str, list[DabTurn]]:
    """S14：主 Agent 第二回合、子代理首回合都在第一片前挂住，由 ``_detached_trigger`` / ``_detached_verify`` 排定先后。"""
    sub = _background_turns()
    sub[0].hold_after = 0
    return {MAIN: [_delegate(False), DabTurn(reply("已派出。"), hold_after=0)], SUB: sub}


async def _detached_trigger(ctx: RunContext) -> None:
    """子代理发出首个请求（它在请求前发的 worker 帧都已进主流）后再放行主 Agent 收尾。

    后台子代理的帧只在派它的那一轮还在时进主流。不排先后的话，录到多少帧看父轮结束时它跑到哪一步
    （批 1 r5：一遍 1 帧、一遍 5 帧）。
    """
    await ctx.dab.turn(SUB, 0).reached_hold.wait()
    ctx.dab.turn(MAIN, 1).release.set()


async def _detached_verify(ctx: RunContext) -> None:
    """父流已经读完：放行子代理，它之后的帧不再进这一轮的 SSE，等它跑完再拆现场。"""
    ctx.dab.turn(SUB, 0).release.set()
    await settle_background(ctx, SUB)


async def _cancel_when_sub_holds(ctx: RunContext, frame: dict[str, Any]) -> None:
    if frame.get(FRAME_TYPE) == FRAME_TOOL_START and not ctx.cancel_event.is_set():
        await ctx.dab.turn(SUB, 0).reached_hold.wait()
        ctx.cancel_event.set()


async def _sub_stream_closed(ctx: RunContext) -> None:
    """前台子代理跟着父流取消：它挂着的 DAB 响应被关掉，没有再发新请求。"""
    await until(lambda: ctx.dab.turn(SUB, 0).closed)
    assert lane_count(ctx, SUB) == 1


def _subagent_scenario(name: str, script: Callable[[], dict[str, list[DabTurn]]], **fields: Any) -> Scenario:
    return scenario(
        name,
        script,
        graph=_subagent_graph,
        router=_SUB_ROUTER,
        patches=_subagent_patches,
        stream_id=PARITY_STREAM_ID,
        **fields,
    )


SCENARIOS: Final[list[Scenario]] = [
    scenario("s12_fork_skill_subgraph", _fork_script, graph=_fork_graph, content="用 fork 技能总结", on_frame=_approve),
    _subagent_scenario(
        "s13_foreground_subagent",
        lambda: {MAIN: [_delegate(True), DabTurn(reply("子代理查到了。"))], SUB: [DabTurn(reply("配置项是 42。"))]},
    ),
    _subagent_scenario(
        "s14_background_subagent_detached",
        _detached_script,
        trigger=_detached_trigger,
        verify=_detached_verify,
        lanes=True,
    ),
    _subagent_scenario(
        "s20_cancel_parent_during_subagent",
        lambda: {MAIN: [_delegate(True)], SUB: [DabTurn(reply("不会发完"), hold_after=0)]},
        on_frame=_cancel_when_sub_holds,
        verify=_sub_stream_closed,
        no_token_reason="主模型只出了派发子代理的工具调用，子代理跑着时就取消父流",
        stream_frame=FRAME_TOOL_DELTA,
    ),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", SCENARIOS, ids=lambda case: case.name)
async def test_delegate_parity(case: Scenario) -> None:
    await assert_parity(case)
