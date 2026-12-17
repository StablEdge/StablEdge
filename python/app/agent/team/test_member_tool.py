from __future__ import annotations

import asyncio
import json
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agent.team import team_runs
from app.agent.team.conftest import OFFICE_THREAD, FakeHost
from app.agent.team.constants import ASK_LEAD_TOOL_NAME, SUBMIT_TASK_TOOL_NAME
from app.agent.team.contracts import TeamTurnContext
from app.agent.team.member_run import member_instance_id, member_thread_id
from app.agent.team.member_tool import create_team_member_tool
from app.agent.team.wait_tool import wait_for_events
from app.primitives.messages import AIMessage, HumanMessage


def _role(role_id: str, name: str, capability: str = "readonly", model: str | None = None) -> dict:
    return {
        "id": role_id,
        "name": name,
        "description": "",
        "capability": capability,
        "model": model,
        "tools": ["text_file"],
        "role_prompt": f"你是{name}",
    }


def _team(**overrides: Any) -> dict:
    return TeamTurnContext.model_validate(
        {
            "team_id": "team-1",
            "team_name": "调研组",
            "budget_tokens": 200000,
            "lead": _role("lead", "组长"),
            "members": [_role("reader", "读者", model="vendor/reader"), _role("doer", "执行者", "operable")],
            **overrides,
        }
    ).to_state("用户的原话")


def _store() -> MagicMock:
    store = MagicMock()
    store.acquire = AsyncMock(return_value={"revision": 2, "state": None})
    store.commit = AsyncMock(return_value={"revision": 3, "status": "idle"})
    store.release = AsyncMock()
    return store


def _submitted(summary: str, done: bool = True, files: list[str] | None = None) -> dict:
    call = {"name": SUBMIT_TASK_TOOL_NAME, "id": "s1", "args": {"done": done, "summary": summary, "files": files or []}}
    return {"messages": [HumanMessage(content="任务"), AIMessage(content="", tool_calls=[call])], "iteration": 3}


class Office:
    def __init__(self, store: MagicMock, consume: AsyncMock, dispatch: AsyncMock, build: MagicMock) -> None:
        self.store, self.consume, self.dispatch, self.build = store, consume, dispatch, build
        self.tool = create_team_member_tool(MagicMock(), [], MagicMock())
        self._calls = 0

    async def call(self, args: dict, meta: dict) -> dict:
        self._calls += 1
        config = {"metadata": {"tool_call_id": f"call-{self._calls}", **meta}}
        return json.loads(await self.tool.ainvoke(args, config=config))

    async def events(self) -> list[dict]:
        events, _ = await wait_for_events(team_runs.find_run(OFFICE_THREAD), 30)
        return events

    def sent(self, name: str) -> list[dict]:
        return [call.args[1] for call in self.dispatch.await_args_list if call.args[0] == name]


@contextmanager
def _office(consume: AsyncMock, store: MagicMock | None = None) -> Iterator[Office]:
    store = store or _store()
    dispatch = AsyncMock()
    with (
        patch("app.agent.team.member_tool.SubagentStore", return_value=store),
        patch("app.agent.graph.build_agent_graph", return_value=MagicMock()) as build,
        patch("app.agent.team.member_run.consume_subagent_events", new=consume),
        patch("app.agent.team.member_run.dispatch", new=dispatch),
        patch("app.agent.team.member_run._resolve_subagent_vision", new=AsyncMock(return_value=False)),
        patch("app.agent.team.member_run.record_subagent_run"),
    ):
        yield Office(store, consume, dispatch, build)


@pytest.mark.asyncio
async def test_dispatch_returns_at_once_and_the_delivery_arrives_as_an_event(office: FakeHost) -> None:
    with _office(AsyncMock(return_value=_submitted("结论", files=["a.md"]))) as run:
        out = await run.call({"member": "reader", "task": "读一下报告"}, {"team": _team(), "model_config": {}})
        assert out["ok"] and out["status"] == "running" and out["task_id"] == "task-1"
        events = await run.events()

    assert events[0]["type"] == "delivered" and events[0]["ticked"] is True
    assert (events[0]["summary"], events[0]["files"], events[0]["task_id"]) == ("结论", ["a.md"], "task-1")
    assert "team_task" in events[0]["note"]
    assert office.tasks["task-1"]["status"] == "review"
    acquire = run.store.acquire.await_args.kwargs
    assert acquire["instance_id"] == member_instance_id("reader") == "team:reader"
    assert acquire["child_thread_id"] == member_thread_id(OFFICE_THREAD, "reader")
    assert acquire["model_key"] == "vendor/reader"
    assert run.store.commit.await_args.kwargs["expected_revision"] == 2
    assert "团队「调研组」的成员「读者」" in run.build.call_args.kwargs["system_prompt_override"]
    assert run.sent("worker_spawned")[0]["instance_id"] == "team:reader"
    assert run.consume.await_args.args[1]["messages"][-1].content == "读一下报告"
    assert run.consume.await_args.args[1]["subagent_label"] == "team:reader"
    assert run.consume.await_args.args[2]["metadata"]["subagent_label"] == "team:reader"


@pytest.mark.asyncio
async def test_finishing_without_submit_counts_as_not_ticked(office: FakeHost) -> None:
    result = {"messages": [HumanMessage(content="x"), AIMessage(content="我做了一半")], "iteration": 1}
    with _office(AsyncMock(return_value=result)) as run:
        await run.call({"member": "reader", "task": "x"}, {"team": _team()})
        events = await run.events()
    assert events[0]["ticked"] is False and events[0]["summary"] == "我做了一半"
    assert "submit_task" in events[0]["note"]
    assert office.tasks["task-1"]["status"] == "rejected"


@pytest.mark.asyncio
async def test_a_busy_member_is_told_to_steer_and_steer_reaches_his_inbox(office: FakeHost) -> None:
    gate = asyncio.Event()

    async def _slow(*_: Any, **__: Any) -> dict:
        await gate.wait()
        return _submitted("好了")

    with _office(AsyncMock(side_effect=_slow)) as run:
        await run.call({"member": "reader", "task": "查资料"}, {"team": _team()})
        busy = await run.call({"member": "reader", "task": "再查一个"}, {"team": _team()})
        assert busy["error"]["code"] == "member_busy"
        steered = await run.call({"action": "steer", "member": "reader", "task": "只看 2025 年"}, {"team": _team()})
        assert steered["ok"] and steered["task_id"] == "task-1"
        assert team_runs.find_run(OFFICE_THREAD).jobs["reader"].inbox == ["只看 2025 年"]
        gate.set()
        events = await run.events()
    assert events[0]["unread_steer"] == ["只看 2025 年"]
    assert office.actions("progress")[-1] == {"task_id": "task-1", "kind": "steer", "text": "只看 2025 年"}
    idle = await run.call({"action": "steer", "member": "doer", "task": "x"}, {"team": _team()})
    assert idle["error"]["code"] == "member_idle"


@pytest.mark.asyncio
async def test_redispatching_a_rejected_card_carries_the_reason(office: FakeHost) -> None:
    with _office(AsyncMock(return_value=_submitted("初稿"))) as run:
        await run.call({"member": "reader", "task": "写摘要"}, {"team": _team()})
        await run.events()
        await office(OFFICE_THREAD, "review", task_id="task-1", accept=False, reason="少了数据来源")
        out = await run.call({"member": "reader", "task": "补上来源", "task_id": "task-1"}, {"team": _team()})
        assert out["task_id"] == "task-1" and out["attempt"] == 2
        await run.events()
    task = run.consume.await_args.args[1]["messages"][-1].content
    assert "## 上次交付被负责人打回\n少了数据来源" in task and task.endswith("## 这次的任务\n补上来源")
    other = await run.call({"member": "doer", "task": "x", "task_id": "task-1"}, {"team": _team()})
    assert other["error"]["code"] == "TEAM_TASK_STATE"


@pytest.mark.asyncio
async def test_direct_task_overrides_lead_wording_and_is_accepted_on_delivery(office: FakeHost) -> None:
    with _office(AsyncMock(return_value=_submitted("好了"))) as run:
        out = await run.call(
            {"member": "doer", "task": "负责人改写过的任务"}, {"team": _team(direct_member_ids=["reader"])}
        )
        assert out["member"] == "reader" and "直接 @" in out["note"]
        await run.events()
    assert run.consume.await_args.args[1]["messages"][-1].content == "用户的原话"
    assert office.tasks["task-1"]["status"] == "accepted"


@pytest.mark.asyncio
async def test_member_gets_group_news_since_its_last_task(office: FakeHost) -> None:
    store = _store()
    store.acquire = AsyncMock(return_value={"revision": 2, "state": None, "routing": {"group_seen_id": "m1"}})
    log = [
        {"id": "m1", "speaker": "用户", "member": "", "to": "", "text": "旧消息"},
        {"id": "m2", "speaker": "执行者", "member": "doer", "to": "", "text": "我改完了"},
    ]
    with _office(AsyncMock(return_value=_submitted("好了")), store) as run:
        await run.call({"member": "reader", "task": "检查一下"}, {"team": {**_team(), "group_log": log}})
        await run.events()
    task = run.consume.await_args.args[1]["messages"][-1].content
    assert "执行者：我改完了" in task and "旧消息" not in task
    assert task.endswith("## 这次的任务\n检查一下")
    assert store.commit.await_args.kwargs["routing"]["group_seen_id"] == "m2"


@pytest.mark.asyncio
async def test_question_to_the_lead_comes_back_as_an_event(office: FakeHost) -> None:
    asked = AIMessage(
        content="", tool_calls=[{"name": ASK_LEAD_TOOL_NAME, "id": "q1", "args": {"question": "面向谁？"}}]
    )
    result = {"messages": [HumanMessage(content="写文案"), asked, AIMessage(content="等组长回复")], "iteration": 2}
    with _office(AsyncMock(return_value=result)) as run:
        await run.call({"member": "reader", "task": "写文案"}, {"team": _team()})
        events = await run.events()
    assert events[0]["type"] == "question" and events[0]["question"] == "面向谁？"
    assert "task_id" in events[0]["note"]
    assert office.tasks["task-1"]["status"] == "todo"
    assert run.sent("worker_done")[-1]["asks_lead"] is True


@pytest.mark.asyncio
async def test_rejections_happen_before_any_card_or_instance(office: FakeHost) -> None:
    cases = [
        ({"member": "reader", "task": "x"}, {}, "team_required"),
        ({"member": "ghost", "task": "x"}, {"team": _team()}, "member_not_found"),
        ({"member": "reader", "task": "  "}, {"team": _team()}, "task_required"),
        ({"member": "doer", "task": "x"}, {"team": _team(), "chat_mode": "chat"}, "operable_attended_local_only"),
        ({"member": "doer", "task": "x"}, {"team": _team(), "unattended": True}, "operable_attended_local_only"),
    ]
    with _office(AsyncMock()) as run:
        for args, meta, code in cases:
            assert (await run.call(args, meta))["error"]["code"] == code
    run.store.acquire.assert_not_awaited()
    assert not office.tasks


@pytest.mark.asyncio
async def test_failure_releases_the_instance_and_interrupts_the_card(office: FakeHost) -> None:
    with _office(AsyncMock(side_effect=RuntimeError("boom"))) as run:
        await run.call({"member": "reader", "task": "x"}, {"team": _team()})
        events = await run.events()
    assert events[0]["type"] == "failed" and events[0]["error"] == "boom"
    run.store.release.assert_awaited_once()
    run.store.commit.assert_not_awaited()
    assert run.sent("worker_done")[-1]["success"] is False
    assert office.tasks["task-1"]["status"] == "interrupted"


@pytest.mark.asyncio
async def test_acquire_failure_closes_the_new_card(office: FakeHost) -> None:
    store = _store()
    store.acquire = AsyncMock(side_effect=RuntimeError("instance busy"))
    with _office(AsyncMock(), store) as run:
        out = await run.call({"member": "reader", "task": "x"}, {"team": _team()})
    assert out["error"]["code"] == "member_busy"
    assert office.tasks["task-1"]["status"] == "interrupted"
    assert not team_runs.find_run(OFFICE_THREAD).jobs
