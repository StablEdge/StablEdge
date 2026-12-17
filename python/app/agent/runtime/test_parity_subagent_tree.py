"""差分对黄金文件（阶段2 加的 S26、S27）：子代理子树的 custom 事件怎么进主流。

放到 ``python/app/agent/runtime/test_parity_subagent_tree.py``（对齐稿 §7.2、A5、B3）：

- S26 前台子代理（wait=true）在子图里依次 ``todo_write`` → 写文件（弹审批卡，批准）→ ``ask_user``（作答）
  → 收尾。锁的是子树 custom 事件转发到主流的顺序、``todo_update`` 改名成 ``worker_todo_update``、
  转发时附加的 worker 字段（worker_id / instance_thread_id / role / capability），以及子图模型和工具帧不漏进主流。
- S27 后台子代理（wait=false）派出后主 Agent 继续说话：主 Agent 第二个回合发出首个分片后挂住，
  等后台子代理把 ``todo_write`` 和收尾都跑完再放行。锁的是后台子图的模型 / 工具帧（含 usage）不漏进主流，
  ``worker_*`` 事件在本轮还活着时照常进主流（对齐稿 §4.3、V2-2）。

都用真实 ``build_agent_graph`` + ``create_subagent_tool``；子图请求按 ``purpose`` 分道（同 S13/S14）。
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, Final

import pytest

from app.agent.runtime.test_parity_delegate import (
    _SUB_ROUTER,
    BACKGROUND_SUB_TURNS,
    MAIN,
    SUB,
    _approve,
    _delegate,
    _subagent_patches,
)
from app.agent.runtime.testing.builders import PARITY_STREAM_ID, scenario, settle_background
from app.agent.runtime.testing.env import ParityEngine
from app.agent.runtime.testing.parity import RunContext, Scenario, assert_parity
from app.agent.runtime.testing.scripted_dab import DabTurn, calls, reply
from app.agent.runtime.testing.tools import READER_TOOL, echo_tool, write_tool

TEXT_FILE: Final = "text_file"
FRAME_TYPE: Final = "type"
FRAME_ASK: Final = "ask_user_question"
ANSWER: Final = "用方案 A"
_TODOS: Final = {
    "todos": [
        {"id": "todo-1", "content": "查配置", "activeForm": "查配置中", "status": "in_progress"},
        {"id": "todo-2", "content": "写结论", "activeForm": "写结论中", "status": "pending"},
    ]
}
_WRITE_ARGS: Final = {"action": "create", "path": "notes.txt", "content": "hello"}
_ASK_ARGS: Final = {"question": "用哪个方案？", "options": [{"label": "方案 A"}, {"label": "方案 B"}]}


def _tree_graph(_ctx: RunContext) -> Any:
    """主图只有只读桩 + subagent_tool；子代理拿到只读桩、todo_write、ask_user、text_file（quick 在测试里回落 base）。"""
    from app.agent.graph import build_agent_graph
    from app.agent.subagents import create_default_registry
    from app.tools.ask_user_tool import ask_user
    from app.tools.delegate import create_subagent_tool
    from app.tools.todo_tool import todo_write

    engine = ParityEngine()
    sub_tools = [echo_tool(READER_TOOL), todo_write, ask_user, write_tool(TEXT_FILE)]
    subagent = create_subagent_tool(engine, create_default_registry(), sub_tools, None)
    return build_agent_graph(engine, [echo_tool(READER_TOOL), subagent])


def _approve_or_answer(ctx: RunContext, frame: dict[str, Any]) -> None:
    from app.tools.ask_user_tool import submit_answer

    _approve(ctx, frame)
    if frame.get(FRAME_TYPE) == FRAME_ASK:
        assert submit_answer(str(frame["question_id"]), ANSWER)


def _todo_turn(call_id: str) -> DabTurn:
    return DabTurn(calls((call_id, "todo_write", _TODOS)))


# ---- S26 前台子代理里的审批 + 提问 + 进度清单 ----


def _foreground_tree() -> dict[str, list[DabTurn]]:
    sub = [
        _todo_turn("call_sub_todo"),
        DabTurn(calls(("call_sub_write", TEXT_FILE, _WRITE_ARGS))),
        DabTurn(calls(("call_sub_ask", "ask_user", _ASK_ARGS))),
        DabTurn(reply("配置项是 42，已按方案 A 记下。")),
    ]
    return {MAIN: [_delegate(True), DabTurn(reply("子代理查到了。"))], SUB: sub}


# ---- S27 后台子代理与主 Agent 并行 ----


def _background_tree() -> dict[str, list[DabTurn]]:
    main = [_delegate(False), DabTurn(reply("已派出，我先继续。"), hold_after=0)]
    sub = [_todo_turn("call_bg_todo"), *(DabTurn(reply("后台结论")) for _ in range(BACKGROUND_SUB_TURNS))]
    return {MAIN: main, SUB: sub}


async def _release_main_after_background(ctx: RunContext) -> None:
    """主 Agent 第二回合挂住后，等后台子代理跑完（按登记表里的 task，见 ``settle_background``），再放行主 Agent。"""
    await ctx.dab.turn(MAIN, 1).reached_hold.wait()
    await settle_background(ctx, SUB)
    ctx.dab.turn(MAIN, 1).release.set()


def _tree_scenario(name: str, script: Callable[[], dict[str, list[DabTurn]]], **fields: Any) -> Scenario:
    return scenario(
        name,
        script,
        graph=_tree_graph,
        router=_SUB_ROUTER,
        patches=_subagent_patches,
        stream_id=PARITY_STREAM_ID,
        **fields,
    )


SCENARIOS: Final[list[Scenario]] = [
    _tree_scenario("s26_foreground_subagent_hitl_todo", _foreground_tree, on_frame=_approve_or_answer),
    _tree_scenario(
        "s27_background_subagent_parallel_turn",
        _background_tree,
        trigger=_release_main_after_background,
        verify=lambda ctx: settle_background(ctx, SUB),
        lanes=True,
    ),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", SCENARIOS, ids=lambda case: case.name)
async def test_subagent_tree_parity(case: Scenario) -> None:
    await assert_parity(case)
