"""差分对黄金文件（批 1 录制）：团队成员——单个成员交回并写回实例记忆（S15）、两个成员并行（S24）。

从 ``test_parity_delegate.py`` 拆出（行数上限）；场景名不变，黄金文件照旧。成员子图的模型请求同样走
``/llm/chat/stream``，DAB 按 system 里的成员名分道；并发的成员用 ``hold_after`` 卡住、由触发器按固定次序放行，
worker 帧与负责人帧的先后才稳定可比。
"""

from __future__ import annotations

import itertools
from collections.abc import Callable
from contextlib import ExitStack, contextmanager
from typing import Any, Final
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agent.runtime.testing.builders import PARITY_STREAM_ID, scenario, settle_lane
from app.agent.runtime.testing.env import PARITY_MODEL_KEY, ParityEngine
from app.agent.runtime.testing.parity import RunContext, Scenario, assert_parity
from app.agent.runtime.testing.scripted_dab import DabTurn, calls, reply, route_by_marker
from app.agent.runtime.testing.states import turn_state
from app.agent.runtime.testing.tools import write_tool

MAIN: Final = "main"
READER: Final = "reader"
DOER: Final = "doer"
TEAM_WAIT_SECONDS: Final = 30
TEAM_BUDGET_TOKENS: Final = 200_000
#: 成员子图的 system 里有「团队「…」的成员「…」」（``member_run`` 的 system_prompt_override）。
_TEAM_ROUTER: Final = route_by_marker({"的成员「读者」": READER, "的成员「执行者」": DOER})


def _role(role_id: str, name: str) -> dict[str, Any]:
    return {
        "id": role_id,
        "name": name,
        "description": "",
        "capability": "readonly",
        "model": PARITY_MODEL_KEY,
        "tools": ["text_file"],
        "role_prompt": f"你是{name}",
    }


def _team_state(thread_id: str) -> dict[str, Any]:
    from app.agent.team.contracts import TeamTurnContext

    context = {
        "team_id": "team-1",
        "team_name": "调研组",
        "budget_tokens": TEAM_BUDGET_TOKENS,
        "lead": _role("lead", "组长"),
        "members": [_role(READER, "读者"), _role(DOER, "执行者")],
    }
    team = TeamTurnContext.model_validate(context).to_state("帮我看看报告")
    return turn_state("帮我看看报告", thread_id=thread_id, team=team, team_thread_id=thread_id)


def _team_graph(_ctx: RunContext) -> Any:
    from app.agent.graph import build_agent_graph
    from app.agent.team.task_tool import create_team_tools

    engine = ParityEngine()
    base = [write_tool("text_file")]
    return build_agent_graph(engine, [*base, *create_team_tools(engine, base, None)])


@contextmanager
def _team_patches(ctx: RunContext) -> Any:
    from app.agent.team.conftest import FakeHost

    host = FakeHost()
    store = MagicMock()
    store.acquire = AsyncMock(return_value={"revision": 2, "state": None})
    store.commit = AsyncMock(return_value={"revision": 3, "status": "idle"})
    store.release = AsyncMock()
    ctx.notes.append(store)
    with ExitStack() as stack:
        for module in ("task_client", "member_tool", "task_tool"):
            stack.enter_context(patch(f"app.agent.team.{module}.call_team_task", host))
        stack.enter_context(patch("app.agent.team.experience.call_role_experience", host.experience))
        stack.enter_context(patch("app.agent.team.member_tool.SubagentStore", return_value=store))
        stack.enter_context(patch("app.agent.team.member_run._resolve_subagent_vision", AsyncMock(return_value=False)))
        stack.enter_context(patch("app.agent.team.member_run.record_subagent_run"))
        stack.enter_context(patch("app.agent.team.wait_tool.wait_for_events", _signalled_wait(ctx)))
        yield


def _signalled_wait(ctx: RunContext) -> Callable[..., Any]:
    """负责人第 N 次进入 ``team_wait`` 时 set ``signals["team_wait_N"]``，再同步走到等待点；触发器据此放行成员，
    成员交回一定落在负责人开始等之后，帧序才稳定。"""
    from app.agent.team import wait_tool

    original = wait_tool.wait_for_events
    entered = itertools.count(1)

    async def wait_for_events(run: Any, seconds: int) -> Any:
        ctx.signals[_wait_signal(next(entered))].set()
        return await original(run, seconds)

    return wait_for_events


def _wait_signal(number: int) -> str:
    return f"team_wait_{number}"


async def _close_team(ctx: RunContext) -> None:
    from app.agent.team import team_runs

    for lane in (READER, DOER):
        if lane in ctx.dab.lanes:
            await settle_lane(ctx, lane)
    for run in list(team_runs._runs.values()):
        await team_runs.close_run(run)


def _member_commits(ctx: RunContext) -> list[dict[str, Any]]:
    """成员写回实例记忆的参数，``state`` 换成真正落库的形状（``encode_checkpoint``：B7 白名单 + 消息编码），
    按成员排序后比。"""
    from app.agent.subagent_store import encode_checkpoint

    store = ctx.notes[0]
    commits = [
        {**call.kwargs, "state": encode_checkpoint(call.kwargs["state"])} for call in store.commit.await_args_list
    ]
    return sorted(commits, key=lambda kwargs: str(kwargs.get("instance_id")))


def _member_turns(member: str) -> list[DabTurn]:
    submit = {"done": True, "summary": f"{member} 做完了", "files": []}
    return [DabTurn(calls((f"call_submit_{member}", "submit_task", submit)), hold_after=0), DabTurn(reply("已交。"))]


def _assign(*members: str) -> DabTurn:
    return DabTurn(calls(*((f"call_assign_{m}", "team_member", {"member": m, "task": "读一下报告"}) for m in members)))


def _wait_turn(index: int) -> DabTurn:
    return DabTurn(calls((f"call_wait_{index}", "team_wait", {"seconds": TEAM_WAIT_SECONDS})))


def _one_member() -> dict[str, list[DabTurn]]:
    return {MAIN: [_assign(READER), _wait_turn(1), DabTurn(reply("读者交回了。"))], READER: _member_turns(READER)}


def _two_members() -> dict[str, list[DabTurn]]:
    lead = [_assign(READER, DOER), _wait_turn(1), _wait_turn(2), DabTurn(reply("两人都交回了。"))]
    return {MAIN: lead, READER: _member_turns(READER), DOER: _member_turns(DOER)}


async def _release_after_wait(ctx: RunContext, member: str, wait_number: int) -> None:
    await ctx.dab.turn(member, 0).reached_hold.wait()
    await ctx.signals[_wait_signal(wait_number)].wait()
    ctx.dab.turn(member, 0).release.set()


async def _one_member_trigger(ctx: RunContext) -> None:
    await _release_after_wait(ctx, READER, 1)


async def _two_member_trigger(ctx: RunContext) -> None:
    # 两人都已在跑（真并行）后，第一次 team_wait 放读者，第二次 team_wait 放执行者。
    await ctx.dab.turn(DOER, 0).reached_hold.wait()
    await _release_after_wait(ctx, READER, 1)
    await _release_after_wait(ctx, DOER, 2)


def _team_scenario(name: str, script: Callable[[], dict[str, list[DabTurn]]], trigger: Any) -> Scenario:
    return scenario(
        name,
        script,
        graph=_team_graph,
        state_factory=_team_state,
        router=_TEAM_ROUTER,
        patches=_team_patches,
        trigger=trigger,
        verify=_close_team,
        extra=_member_commits,
        stream_id=PARITY_STREAM_ID,
        # 成员在后台跑，它们的帧 / 事件与负责人的交错先后看调度（批 1 r4），按道分开比。
        lanes=True,
    )


SCENARIOS: Final[list[Scenario]] = [
    _team_scenario("s15_team_member_commit", _one_member, _one_member_trigger),
    _team_scenario("s24_team_members_parallel", _two_members, _two_member_trigger),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", SCENARIOS, ids=lambda case: case.name)
async def test_team_parity(case: Scenario) -> None:
    await assert_parity(case)
