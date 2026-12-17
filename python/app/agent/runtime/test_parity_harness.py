"""差分对黄金文件：Complex 模式与压缩——harness 规划 / 评审 / 收尾，自动压缩（REMOVE_ALL 重写历史），手动压缩。

场景编号对应对齐稿 §7.2 的 S5～S7。harness 全链太贵，按调研报告的最小替代拆成三段：
start（planner → agent）、续跑评审通过（review → end）、续跑评审不过（review → agent）。
这几条都是顺序调用，DAB 只用一道，按发出顺序回放。
"""

from __future__ import annotations

import json
from typing import Any, Final

import pytest

from app.agent.runtime.testing.builders import scenario
from app.agent.runtime.testing.parity import Scenario, assert_parity
from app.agent.runtime.testing.scripted_dab import DabTurn, reply
from app.agent.runtime.testing.states import turn_state

PLAN_ID: Final = "plan-parity"
TODO_ID: Final = "todo-1"
SUBMISSION_ID: Final = "sub-1"
#: 远端渠道不走后台压缩（``background_compact_eligible``），超线时在本轮里同步压缩、发 REMOVE_ALL；
#: 本地渠道会先起后台任务，先后不定，不适合差分。
REMOTE_SURFACE: Final = "remote"
#: 自动压缩：窗口压到 4000（触发线 3400 token，只算消息），四条各约 1000 token 的历史就会触发。
#: 桌面首轮若报超出脚本 / 压缩失败，先调这两个数（切割式压缩的尾部预算也按窗口算）。
SMALL_WINDOW: Final = 4000
LONG_TEXT: Final = "parity " * 600
HISTORY_ROUNDS: Final = 2
SUMMARY: Final = "<handoff_state>用户在读一份长文档，已经看过前两段，结论待定。</handoff_state>"
_PLAN: Final = {
    "title": "整理报表",
    "summary": "按三步整理报表",
    "todos": [
        {"id": "todo-1", "content": "收集数据", "status": "pending"},
        {"id": "todo-2", "content": "生成报表", "status": "pending"},
        {"id": "todo-3", "content": "核对数据", "status": "pending"},
    ],
}


def _verdict(verdict: str, reason: str, feedback: str = "") -> DabTurn:
    return DabTurn(reply(json.dumps({"verdict": verdict, "reason": reason, "feedback": feedback}, ensure_ascii=False)))


def _resumed_state(thread_id: str) -> dict[str, Any]:
    """续跑：唯一的 todo 已提交、等评审（``route_entry`` 直进 harness_review）。"""
    from app.primitives.messages import AIMessage, HumanMessage

    submission = {
        "submission_id": SUBMISSION_ID,
        "plan_id": PLAN_ID,
        "todo_id": TODO_ID,
        "review_attempt": 1,
        "summary": "生成了 output.xlsx",
        "evidence": {"files_changed": [{"path": "output.xlsx"}]},
    }
    result = {
        "tool_call_id": "tc-1",
        "tool_name": "file_create",
        "tool_input": {},
        "output": "created output.xlsx",
        "success": True,
        "duration_ms": 5,
    }
    messages = [HumanMessage(content="做报表", id="m-1"), AIMessage(content="已完成：生成了 output.xlsx", id="m-2")]
    todo = {"id": TODO_ID, "content": "生成报表", "status": "awaiting_review", "submission_id": SUBMISSION_ID}
    return turn_state(
        "做报表",
        thread_id=thread_id,
        messages=messages,
        harness=True,
        harness_resumed=True,
        tool_results=[result],
        plan_id=PLAN_ID,
        plan_todos=[todo],
        task_brief="# 任务说明书",
        current_todo_index=0,
        review_feedback="",
        review_retry_count=0,
        reviewed_tool_results_count=0,
        current_evidence_manifest={"schema_version": 1, "todo_id": TODO_ID},
        todo_submissions={TODO_ID: [submission]},
        review_history={},
    )


def _long_history(content: str) -> list[Any]:
    from app.primitives.messages import AIMessage, HumanMessage

    history: list[Any] = []
    for index in range(HISTORY_ROUNDS):
        history.append(HumanMessage(content=f"第 {index + 1} 段：{LONG_TEXT}", id=f"h-{index}"))
        history.append(AIMessage(content=f"第 {index + 1} 段读完：{LONG_TEXT}", id=f"a-{index}"))
    return [*history, HumanMessage(content=content, id="h-now")]


def _auto_compact_state(thread_id: str) -> dict[str, Any]:
    content = "接着读第三段"
    request = {"surface": REMOTE_SURFACE}
    return turn_state(content, thread_id=thread_id, messages=_long_history(content), request=request)


def _manual_compact_state(thread_id: str) -> dict[str, Any]:
    content = "压缩一下上下文"
    return turn_state(content, thread_id=thread_id, messages=_long_history(content), request={"compact_only": True})


SCENARIOS: Final[list[Scenario]] = [
    scenario(
        "s05_harness_start_plan",
        lambda: [DabTurn(reply(json.dumps(_PLAN, ensure_ascii=False))), DabTurn(reply("先收集数据。"))],
        content="整理一份报表",
        state={"harness": True},
    ),
    scenario(
        "s05b_harness_review_pass_end",
        lambda: [_verdict("pass", "证据齐全"), DabTurn(reply("报表已完成。"))],
        state_factory=_resumed_state,
        no_token_reason="评审与收尾都是隐藏的模型调用，结果走 harness_summary 帧，不出流式帧",
    ),
    scenario(
        "s05c_harness_review_fail_rework",
        lambda: [_verdict("fail", "缺少产物", "请先创建 output.xlsx"), DabTurn(reply("我去补上 output.xlsx。"))],
        state_factory=_resumed_state,
    ),
    scenario(
        "s06_auto_compact_remove_all",
        lambda: [DabTurn(reply(SUMMARY)), DabTurn(reply("第三段讲的是结论。"))],
        state_factory=_auto_compact_state,
        context_window=SMALL_WINDOW,
    ),
    scenario(
        "s07_manual_compact",
        lambda: [DabTurn(reply(SUMMARY))],
        state_factory=_manual_compact_state,
        no_token_reason="只有一次压缩摘要调用（隐藏），结果走 compact 帧，不出流式帧",
    ),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", SCENARIOS, ids=lambda case: case.name)
async def test_harness_parity(case: Scenario) -> None:
    await assert_parity(case)
