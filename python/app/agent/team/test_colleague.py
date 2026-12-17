from __future__ import annotations

import asyncio
import json
from typing import Any
from unittest.mock import AsyncMock

import pytest

from app.agent.team import colleague, team_runs
from app.agent.team.colleague import colleague_tools
from app.agent.team.conftest import OFFICE_THREAD, FakeHost
from app.agent.team.constants import ASK_COLLEAGUE_TOOL_NAME, REPLY_COLLEAGUE_TOOL_NAME, SUBMIT_TASK_TOOL_NAME
from app.agent.team.group_log import build_group_log
from app.agent.team.inbox import with_inbox
from app.agent.team.team_runs import Consult, MemberJob
from app.agent.team.test_member_tool import _office, _submitted, _team
from app.agent.team.wait_tool import wait_for_events
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage
from app.primitives.tools import StructuredTool


def _tools_of(build: Any, name: str) -> dict[str, Any]:
    """成员子图装配时拿到的工具；按系统提示里的成员名认人，取最近一次。"""
    for call in reversed(build.call_args_list):
        if f"的成员「{name}」" in call.kwargs["system_prompt_override"]:
            return {tool.name: tool for tool in call.args[1]}
    raise AssertionError(name)


def _both_with_models() -> dict:
    team = _team()
    team["members"][1]["model"] = "vendor/doer"
    return team


def _job(member_id: str = "reader", name: str = "读者", task_id: str = "task-1") -> MemberJob:
    return MemberJob(member_id=member_id, name=name, task_id=task_id, worker_id=f"w-{member_id}")


def _ask_tool(job: MemberJob, answer_idle: Any = None) -> StructuredTool:
    team = _team()
    spec = next(m for m in team["members"] if m["id"] == job.member_id)
    return {t.name: t for t in colleague_tools(team, spec, job, OFFICE_THREAD, answer_idle or AsyncMock())}[
        ASK_COLLEAGUE_TOOL_NAME
    ]


@pytest.mark.asyncio
async def test_an_idle_colleague_answers_quietly_on_his_own_instance(office: FakeHost) -> None:
    answers: dict[str, Any] = {}

    async def _consume(graph: Any, state: dict, *_: Any, **__: Any) -> dict:
        task = state["messages"][-1].content
        if "同事提问" in task:
            return {"messages": [HumanMessage(content=task), AIMessage(content="用蓝色")], "iteration": 1}
        ask = _tools_of(run.build, "读者")[ASK_COLLEAGUE_TOOL_NAME]
        answers["out"] = json.loads(await ask.ainvoke({"member": "doer", "question": "主色用什么？"}))
        return _submitted("配好了")

    with _office(AsyncMock(side_effect=_consume)) as run:
        await run.call({"member": "reader", "task": "做海报"}, {"team": _both_with_models()})
        events = await run.events()
        consult_tools = _tools_of(run.build, "执行者")

    assert answers["out"] == {"ok": True, "member": "doer", "name": "执行者", "answer": "用蓝色"}
    assert [event["type"] for event in events] == ["consult", "delivered"]
    assert events[0] | {"question": "主色用什么？", "answer": "用蓝色", "from": "reader", "to": "doer"} == events[0]
    steps = [(p["kind"], p["text"], p.get("peer")) for p in office.actions("progress") if p["kind"] != "tool"]
    assert steps == [("consult", "主色用什么？", "doer"), ("consult_reply", "用蓝色", "doer")]
    assert not {SUBMIT_TASK_TOOL_NAME, "ask_lead", ASK_COLLEAGUE_TOOL_NAME, REPLY_COLLEAGUE_TOOL_NAME} & set(
        consult_tools
    )
    assert [sent["instance_id"] for sent in run.sent("worker_spawned")] == ["team:reader"]
    consulted = [c.kwargs for c in run.store.commit.await_args_list if c.kwargs["instance_id"] == "team:doer"]
    assert len(consulted) == 1 and "同事提问" in consulted[0]["routing"]["last_task"]
    assert len(office.tasks) == 1


@pytest.mark.asyncio
async def test_a_busy_colleague_sees_the_question_and_replies(office: FakeHost) -> None:
    gate = asyncio.Event()
    answers: dict[str, Any] = {}

    async def _consume(graph: Any, state: dict, *_: Any, **__: Any) -> dict:
        if "读一下" in state["messages"][-1].content:
            ask = _tools_of(run.build, "读者")[ASK_COLLEAGUE_TOOL_NAME]
            answers["out"] = json.loads(await ask.ainvoke({"member": "doer", "question": "数据在哪？"}))
            return _submitted("读完了")
        await gate.wait()
        return _submitted("改好了")

    with _office(AsyncMock(side_effect=_consume)) as run:
        await run.call({"member": "doer", "task": "改脚本"}, {"team": _both_with_models()})
        await run.call({"member": "reader", "task": "读一下"}, {"team": _both_with_models()})
        jobs = team_runs.find_run(OFFICE_THREAD).jobs
        while not jobs["doer"].questions:
            await asyncio.sleep(0)
        assert jobs["reader"].waiting_on == "doer"
        question = jobs["doer"].questions[0]
        reply = _tools_of(run.build, "执行者")[REPLY_COLLEAGUE_TOOL_NAME]
        missing = json.loads(await reply.ainvoke({"question_id": "nope", "answer": "x"}))
        assert missing["error"]["code"] == "question_not_found"
        await reply.ainvoke({"question_id": question.id, "answer": "在 data/ 下"})
        first = await run.events()
        gate.set()
        await run.events()

    assert answers["out"]["answer"] == "在 data/ 下"
    assert [event["type"] for event in first] == ["consult", "delivered"]
    assert not jobs.get("doer") or not jobs["doer"].questions


@pytest.mark.asyncio
async def test_a_question_left_unanswered_when_he_finishes_is_asked_again_while_idle(office: FakeHost) -> None:
    run = team_runs.current_run(OFFICE_THREAD)
    busy = _job("doer", "执行者", "task-2")
    run.jobs["doer"] = busy
    answer_idle = AsyncMock(return_value="后来答的")
    asking = asyncio.create_task(_ask_tool(_job(), answer_idle).ainvoke({"member": "doer", "question": "好了吗？"}))
    while not busy.questions:
        await asyncio.sleep(0)
    run.jobs.pop("doer")
    busy.drop_questions()
    out = json.loads(await asking)
    assert out["answer"] == "后来答的"
    assert answer_idle.await_args.args[1:] == (_team()["members"][1], "好了吗？", "读者")


@pytest.mark.asyncio
async def test_waiting_gives_up_after_the_limit(office: FakeHost, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(colleague, "CONSULT_WAIT_SECONDS", 0.01)
    run = team_runs.current_run(OFFICE_THREAD)
    busy = _job("doer", "执行者", "task-2")
    run.jobs["doer"] = busy
    out = json.loads(await _ask_tool(_job()).ainvoke({"member": "doer", "question": "好了吗？"}))
    assert out["ok"] is False and "分钟内没有回复" in out["note"]
    assert not busy.questions and not run.chatter
    assert (
        office.actions("progress")[-1] | {"kind": "consult_reply", "text": "", "peer": "doer"}
        == office.actions("progress")[-1]
    )


@pytest.mark.asyncio
async def test_limits_on_asking(office: FakeHost) -> None:
    run = team_runs.current_run(OFFICE_THREAD)
    job = _job()
    ask = _ask_tool(job)
    assert (
        json.loads(await ask.ainvoke({"member": "reader", "question": "x"}))["error"]["code"] == "colleague_not_found"
    )
    assert json.loads(await ask.ainvoke({"member": "lead", "question": "x"}))["error"]["code"] == "colleague_not_found"
    assert json.loads(await ask.ainvoke({"member": "doer", "question": " "}))["error"]["code"] == "question_required"
    run.jobs["doer"] = _job("doer", "执行者", "task-2")
    run.jobs["doer"].waiting_on = "reader"
    assert json.loads(await ask.ainvoke({"member": "doer", "question": "x"}))["error"]["code"] == "consult_deadlock"
    run.jobs["doer"].waiting_on, run.jobs["doer"].answering = "", True
    assert "正在回答别人的问题" in json.loads(await ask.ainvoke({"member": "doer", "question": "x"}))["note"]
    job.consults = 3
    assert json.loads(await ask.ainvoke({"member": "doer", "question": "x"}))["error"]["code"] == "consult_limit"
    alone = {**_team(), "members": _team()["members"][:1]}
    names = [t.name for t in colleague_tools(alone, alone["members"][0], job, OFFICE_THREAD, AsyncMock())]
    assert names == [REPLY_COLLEAGUE_TOOL_NAME]


@pytest.mark.asyncio
async def test_questions_ride_on_the_next_tool_result_once() -> None:
    job = _job("doer", "执行者", "")

    async def _read() -> str:
        return "文件内容"

    tool = with_inbox(StructuredTool.from_function(coroutine=_read, name="text_file", description="d"), job, "t")
    job.questions.append(Consult(id="q1", asker_id="reader", asker_name="读者", question="数据在哪？"))
    first = await tool.ainvoke({})
    assert first.startswith("文件内容") and "【同事提问】\n- [q1] 读者：数据在哪？" in first
    assert await tool.ainvoke({}) == "文件内容"


@pytest.mark.asyncio
async def test_consults_ride_along_without_waking_the_lead_and_reach_the_group_log() -> None:
    run = team_runs.TeamRun(thread_id="t", stream_id="s")
    run.jobs["doer"] = _job("doer", "执行者", "task-2")
    event = {"type": "consult", "from": "reader", "from_name": "读者", "to": "doer", "to_name": "执行者"}
    run.note({**event, "question": "数据在哪？", "answer": "在 data/ 下"})
    events, timed_out = await wait_for_events(run, 0.01)  # type: ignore[arg-type]
    assert timed_out and events[0]["answer"] == "在 data/ 下"
    wait = AIMessage(content="", tool_calls=[{"name": "team_wait", "id": "w1", "args": {}}])
    result = ToolMessage(content=json.dumps({"events": events}, ensure_ascii=False), tool_call_id="w1")
    log = build_group_log([HumanMessage(content="开始"), wait, result], _team())
    assert [(e["speaker"], e["member"], e["text"]) for e in log[1:]] == [
        ("读者", "reader", "@执行者 数据在哪？"),
        ("执行者", "doer", "在 data/ 下"),
    ]
