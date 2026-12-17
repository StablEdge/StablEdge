from __future__ import annotations

import asyncio
import json
from typing import Any
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.agent.team import team_runs
from app.agent.team.conftest import OFFICE_STREAM, OFFICE_THREAD, FakeHost
from app.agent.team.constants import SUBMIT_TASK_TOOL_NAME
from app.agent.team.inbox import describe_step, with_inbox
from app.agent.team.inbox_route import router
from app.agent.team.submit_tool import submission
from app.agent.team.task_tool import create_team_task_tool
from app.agent.team.team_runs import MemberJob, current_run, post_user_message
from app.agent.team.wait_tool import create_team_wait_tool
from app.api.agent import cancel_state
from app.primitives.messages import AIMessage, HumanMessage
from app.primitives.tools import StructuredTool

TEAM = {
    "lead": {"id": "lead", "name": "组长"},
    "members": [{"id": "reader", "name": "读者"}],
}
META = {"metadata": {"team": TEAM}}


async def _hang_job(run: team_runs.TeamRun) -> MemberJob:
    job = MemberJob(member_id="reader", name="读者", task_id="task-1", worker_id="w1", doing="text_file read a.md")
    job.task = asyncio.create_task(asyncio.Event().wait())
    await asyncio.sleep(0)
    run.jobs["reader"] = job
    return job


@pytest.mark.asyncio
async def test_user_message_wakes_the_wait_and_carries_open_cards(office: FakeHost) -> None:
    await office(OFFICE_THREAD, "create", member_id="reader", detail="查资料\n细节")
    await office(OFFICE_THREAD, "submit", task_id="task-1", ticked=True, summary="好了")
    run = current_run(OFFICE_THREAD)
    await _hang_job(run)
    asyncio.get_running_loop().call_later(0.05, post_user_message, OFFICE_THREAD, "顺便看下 B 公司")
    out = json.loads(await create_team_wait_tool().ainvoke({"seconds": 30}, config=META))
    assert out["events"] == [{"type": "user_message", "text": "顺便看下 B 公司"}]
    assert out["running"] == [{"task_id": "task-1", "member": "reader", "name": "读者", "doing": "text_file read a.md"}]
    assert [(card["task_id"], card["status"]) for card in out["unreviewed"]] == [("task-1", "待验收")]
    assert "1 张卡片没验收通过" in out["note"]


@pytest.mark.asyncio
async def test_wait_times_out_with_progress_and_returns_at_once_when_idle(office: FakeHost) -> None:
    run = current_run(OFFICE_THREAD)
    idle = json.loads(await create_team_wait_tool().ainvoke({"seconds": 10}, config=META))
    assert idle["events"] == [] and idle["running"] == [] and "没有成员在干活" in idle["note"]
    await _hang_job(run)

    async def _time_out(waiter: Any, timeout: float | None) -> None:
        waiter.close()
        raise TimeoutError

    with patch("app.agent.team.wait_tool.asyncio.wait_for", new=_time_out):
        out = json.loads(await create_team_wait_tool().ainvoke({"seconds": 10}, config=META))
    assert out["events"] == [] and out["running"][0]["doing"] == "text_file read a.md"
    assert "还没有人交回" in out["note"]


@pytest.mark.asyncio
async def test_user_messages_are_refused_on_direct_or_finished_turns(office: FakeHost) -> None:
    assert not post_user_message(OFFICE_THREAD, "没有这一轮")
    current_run(OFFICE_THREAD, direct=True)
    assert not post_user_message(OFFICE_THREAD, "直达轮次")
    team_runs._runs.clear()
    current_run(OFFICE_THREAD)
    cancel_state._stream_cancel_events[OFFICE_STREAM].set()
    assert not post_user_message(OFFICE_THREAD, "流已中止")


@pytest.mark.asyncio
async def test_members_do_not_outlive_the_turn(office: FakeHost) -> None:
    await office(OFFICE_THREAD, "create", member_id="reader", detail="查资料")
    with patch.object(team_runs, "RUN_WATCH_INTERVAL_SECONDS", 0.01):
        run = current_run(OFFICE_THREAD)
        job = await _hang_job(run)
        cancel_state._stream_cancel_events.pop(OFFICE_STREAM)
        await asyncio.wait_for(run.watcher, 1)
    assert job.task.cancelled()
    assert team_runs.find_run(OFFICE_THREAD) is None
    assert office.tasks["task-1"]["status"] == "interrupted"


@pytest.mark.asyncio
async def test_lead_accepts_and_rejects_cards(office: FakeHost) -> None:
    tool = create_team_task_tool()
    for detail in ("写摘要", "画图"):
        created = await office(OFFICE_THREAD, "create", member_id="reader", detail=detail)
        await office(OFFICE_THREAD, "submit", task_id=created["task"]["id"], ticked=True, summary="好了")
    no_reason = await tool.ainvoke({"action": "reject", "task_id": "task-1"}, config=META)
    assert "原因" in no_reason
    rejected = json.loads(await tool.ainvoke({"action": "reject", "task_id": "task-1", "reason": "太短"}, config=META))
    assert rejected["status"] == "未通过" and "task_id" in rejected["note"]
    assert office.tasks["task-1"]["rejectReason"] == "太短"
    await office(OFFICE_THREAD, "redispatch", task_id="task-1", note="", worker_id="w2")
    await office(OFFICE_THREAD, "submit", task_id="task-1", ticked=True, summary="改好了")
    await tool.ainvoke({"action": "accept", "task_id": "task-1"}, config=META)
    done = json.loads(await tool.ainvoke({"action": "accept", "task_id": "task-2"}, config=META))
    assert done["unreviewed"] == [] and "可以回复用户" in done["note"]
    again = await tool.ainvoke({"action": "accept", "task_id": "task-2"}, config=META)
    assert again.startswith("Error:") and "TEAM_TASK_STATE" in again
    listed = json.loads(await tool.ainvoke({"action": "list"}, config=META))
    assert [(card["title"], card["status"], card["attempt"]) for card in listed["tasks"]] == [
        ("写摘要", "已验收", 2),
        ("画图", "已验收", 1),
    ]


@pytest.mark.asyncio
async def test_inbox_records_the_step_and_appends_steer_notes() -> None:
    async def _read(path: str = "", config: Any = None) -> str:
        return f"内容 {path}"

    base = StructuredTool.from_function(coroutine=_read, name="text_file", description="读文件")
    job = MemberJob(member_id="reader", name="读者", task_id="task-1", worker_id="w1")
    steps: list[tuple[str, str, str]] = []
    tool = with_inbox(base, job, OFFICE_THREAD, record=lambda *step: steps.append(step))
    assert await tool.ainvoke({"path": "a.md"}) == "内容 a.md"
    job.inbox.append("只看第二章")
    out = await tool.ainvoke({"path": "b.md"})
    assert out.startswith("内容 b.md") and "【负责人补充要求】\n- 只看第二章" in out
    assert job.inbox == [] and job.doing == "text_file b.md"
    assert steps == [(OFFICE_THREAD, "task-1", "text_file a.md"), (OFFICE_THREAD, "task-1", "text_file b.md")]
    assert describe_step("terminal", {"command": "x" * 500}).startswith("terminal x")


def test_submission_takes_the_last_submit_of_this_run() -> None:
    def _submit(done: bool, summary: str) -> AIMessage:
        call = {"name": SUBMIT_TASK_TOOL_NAME, "id": summary, "args": {"done": done, "summary": summary}}
        return AIMessage(content="", tool_calls=[call])

    old = [HumanMessage(content="上一轮"), _submit(True, "旧的")]
    assert submission([*old, HumanMessage(content="这一轮"), AIMessage(content="没交")]) is None
    messages = [*old, HumanMessage(content="这一轮"), _submit(False, "一半"), _submit(True, " 全部 ")]
    assert submission(messages) == {"ticked": True, "summary": "全部", "files": [], "lesson": None}


@pytest.mark.asyncio
async def test_lead_message_route_reports_whether_the_lead_took_it(office: FakeHost) -> None:
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    body = {"thread_id": OFFICE_THREAD, "text": " 加一条 "}
    assert client.post("/team/lead-message", json=body).json() == {"accepted": False}
    run = current_run(OFFICE_THREAD)
    assert client.post("/team/lead-message", json=body).json() == {"accepted": True}
    assert run.events == [{"type": "user_message", "text": "加一条"}]
    assert client.post("/team/lead-message", json={**body, "text": ""}).status_code == 422
