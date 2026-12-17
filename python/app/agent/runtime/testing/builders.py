"""拼场景的小工具：大多数场景 = 真实主图 + 若干假工具 + 一份 DAB 脚本 + 一份 initial_state。"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any, Final

from app.agent.runtime.testing.env import CONTEXT_WINDOW, build_agent
from app.agent.runtime.testing.parity import DEFAULT_THREAD, RunContext, Scenario
from app.agent.runtime.testing.scripted_dab import Script
from app.agent.runtime.testing.states import DEFAULT_CONTENT, turn_state

ToolsFactory = Callable[[RunContext], list[Any]]
NO_TOOLS: Final[ToolsFactory] = lambda _ctx: []  # noqa: E731
#: 子代理 / 团队场景的流 id（登记到取消表，后台活据此找父流）。
PARITY_STREAM_ID: Final = "stream-parity"
#: 轮询后台活的间隔与上限（只用于收尾等待，不影响比较内容）。
POLL_SECONDS: Final = 0.01
SETTLE_SECONDS: Final = 0.2
WAIT_LIMIT_SECONDS: Final = 30.0


def main_graph(tools: ToolsFactory = NO_TOOLS, **kwargs: Any) -> Callable[..., Any]:
    """``Scenario.build_graph``：每次运行新造工具（阻塞类工具要绑本次运行的信号）和主图。"""
    return lambda ctx: build_agent(tools(ctx), **kwargs)


def scenario(
    name: str,
    script: Callable[[], Script],
    *,
    tools: ToolsFactory = NO_TOOLS,
    content: str = DEFAULT_CONTENT,
    state: dict[str, Any] | None = None,
    state_factory: Callable[[str], dict[str, Any]] | None = None,
    multimodal: bool = False,
    context_window: int = CONTEXT_WINDOW,
    thread_id: str = DEFAULT_THREAD,
    graph: Callable[[RunContext], Any] | None = None,
    **fields: Any,
) -> Scenario:
    """*state* 是对 ``turn_state`` 的覆盖；要整份自定义（如历史消息）时给 *state_factory(thread_id)*。

    主图要带特殊装配（子代理工具、技能注册表、团队工具）时给 *graph*，
    此时 *tools* / *multimodal* / *context_window* 不生效。
    """

    def initial() -> dict[str, Any]:
        if state_factory is not None:
            return state_factory(thread_id)
        return turn_state(content, thread_id=thread_id, **dict(state or {}))

    return Scenario(
        name=name,
        build_graph=graph or main_graph(tools, multimodal=multimodal, context_window=context_window),
        initial_state=initial,
        dab_turns=script,
        thread_id=thread_id,
        **fields,
    )


async def until(predicate: Callable[[], bool]) -> None:
    async def poll() -> None:
        while not predicate():
            await asyncio.sleep(POLL_SECONDS)

    await asyncio.wait_for(poll(), WAIT_LIMIT_SECONDS)


def lane_count(ctx: RunContext, lane: str) -> int:
    return sum(1 for call in ctx.dab.calls if call.lane == lane)


async def settle_lane(ctx: RunContext, lane: str) -> None:
    """等某一道已发出的回合都收尾、且一段时间内没有新请求（后台子图跑完）。"""
    while True:
        seen = lane_count(ctx, lane)
        await until(lambda seen=seen: all(turn.closed for turn in ctx.dab.lanes[lane][:seen]))
        await asyncio.sleep(SETTLE_SECONDS)
        if lane_count(ctx, lane) == seen:
            return


async def settle_background(ctx: RunContext, lane: str) -> None:
    """等这次运行派出的后台子代理全部跑完（看登记表里它们的 task），再等 *lane* 道已发的回合都收尾。

    不能靠「一段时间没有新请求」来猜（``settle_lane``）：机器忙时子代理还没发出首个请求就被判成收尾，
    本次运行带着没跑完的后台子代理退场，它后面的请求打到下一次运行的 ``ScriptedDab`` 上（批 1 r5 的 s27：
    第二遍子代理道的首个请求就带着 todo_write）。登记表由 ``parity_env`` 每次换新，只含本次运行的。
    """
    from app.tools import delegate_background as bg

    tasks = [job.task for thread in list(bg._threads) for job in bg.jobs_of(thread) if job.task is not None]
    assert tasks, f"没有登记的后台子代理；DAB：{ctx.dab.progress()}"
    _, pending = await asyncio.wait(tasks, timeout=WAIT_LIMIT_SECONDS)
    assert not pending, f"后台子代理 {WAIT_LIMIT_SECONDS}s 内没跑完；DAB：{ctx.dab.progress()}"
    sent = lane_count(ctx, lane)
    await until(lambda: all(turn.closed for turn in ctx.dab.lanes[lane][:sent]))
