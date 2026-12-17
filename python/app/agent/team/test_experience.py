from __future__ import annotations

import json
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.agent.team import experience
from app.agent.team.conftest import OFFICE_THREAD, FakeHost
from app.agent.team.constants import SUBMIT_TASK_TOOL_NAME
from app.agent.team.experience import PendingLesson, record_experience, remember_lesson, take_lesson
from app.agent.team.task_tool import create_team_task_tool
from app.agent.team.test_member_tool import _office, _team
from app.primitives.messages import AIMessage, HumanMessage

LESSON = {"title": "改登录要跑 auth 测试", "detail": "上次漏了被打回", "keywords": ["登录", "auth"]}
META = {"metadata": {"team": {"lead": {"id": "lead", "name": "组长"}, "members": [{"id": "reader", "name": "读者"}]}}}


@pytest.fixture(autouse=True)
def _clean_pending() -> None:
    experience._pending.clear()


def _delivered(lesson: dict[str, Any] | None) -> dict:
    args = {"done": True, "summary": "好了", "files": [], "lesson": lesson}
    call = {"name": SUBMIT_TASK_TOOL_NAME, "id": "s1", "args": args}
    return {"messages": [HumanMessage(content="任务"), AIMessage(content="", tool_calls=[call])], "iteration": 2}


def _engine(reply: str) -> MagicMock:
    llm = MagicMock()
    llm.ainvoke = AsyncMock(return_value=AIMessage(content=reply))
    engine = MagicMock()
    engine.get_model = AsyncMock(return_value=llm)
    return engine


def _pending(**overrides: Any) -> PendingLesson:
    fields = {"role_id": "reader", "model_key": "vendor/reader", **LESSON, **overrides}
    return PendingLesson(**fields)


@pytest.mark.asyncio
async def test_lesson_is_kept_until_accept_and_attached_on_the_next_similar_task(office: FakeHost) -> None:
    with _office(AsyncMock(return_value=_delivered(LESSON))) as run:
        await run.call({"member": "reader", "task": "改一下登录页"}, {"team": _team()})
        events = await run.events()
        assert "lesson" not in events[0]
        assert not office.experience.entries.get("reader")
        await create_team_task_tool(MagicMock()).ainvoke({"action": "accept", "task_id": "task-1"}, config=META)
        assert [e["title"] for e in office.experience.entries["reader"]] == [LESSON["title"]]
        await run.call({"member": "reader", "task": "登录接口加限流"}, {"team": _team()})
        await run.events()
    task = run.consume.await_args.args[1]["messages"][-1].content
    assert "## 你以前做类似任务的经验\n- 改登录要跑 auth 测试：上次漏了被打回" in task
    assert task.endswith("## 这次的任务\n登录接口加限流")
    looked = [payload for _, payload in office.experience.calls if payload.get("mark_used")]
    assert looked and looked[-1]["text"] == "登录接口加限流"


@pytest.mark.asyncio
async def test_rejected_delivery_drops_the_lesson_and_retry_asks_for_one(office: FakeHost) -> None:
    with _office(AsyncMock(return_value=_delivered(LESSON))) as run:
        await run.call({"member": "reader", "task": "写摘要"}, {"team": _team()})
        await run.events()
        reason = {"action": "reject", "task_id": "task-1", "reason": "太短"}
        await create_team_task_tool(MagicMock()).ainvoke(reason, config=META)
        assert take_lesson(OFFICE_THREAD, "task-1") is None
        await run.call({"member": "reader", "task": "再写长一点", "task_id": "task-1"}, {"team": _team()})
        await run.events()
    assert "lesson" in run.consume.await_args.args[1]["messages"][-1].content


@pytest.mark.asyncio
async def test_direct_delivery_records_the_lesson_right_away(office: FakeHost) -> None:
    with _office(AsyncMock(return_value=_delivered(LESSON))) as run:
        await run.call({"member": "reader", "task": "x"}, {"team": _team(direct_member_ids=["reader"])})
        await run.events()
    assert office.tasks["task-1"]["status"] == "accepted"
    assert len(office.experience.entries["reader"]) == 1


@pytest.mark.asyncio
async def test_similar_lessons_merge_skip_or_fall_back_to_add(office: FakeHost) -> None:
    old = {"id": "exp-9", "title": "登录相关", "body": "旧", "keywords": ["登录"], "verified": 1}
    office.experience.entries["reader"] = [old]
    merge = {"decision": "merge", "id": "exp-9", "title": "登录改动要跑 auth", "body": "合并", "keywords": ["登录"]}
    assert await record_experience(_engine(json.dumps(merge)), OFFICE_THREAD, _pending()) == "merged"
    assert old["verified"] == 2 and old["title"] == "登录改动要跑 auth"
    skip = _engine('好的：{"decision": "skip", "id": "exp-9"}')
    assert await record_experience(skip, OFFICE_THREAD, _pending()) == "skipped"
    assert (
        await record_experience(
            _engine('{"decision": "merge", "id": "ghost", "title": "x"}'), OFFICE_THREAD, _pending()
        )
        == "added"
    )
    broken = _engine("")
    broken.get_model = AsyncMock(side_effect=RuntimeError("no model"))
    assert await record_experience(broken, OFFICE_THREAD, _pending()) == "added"
    assert len(office.experience.entries["reader"]) == 3


@pytest.mark.asyncio
async def test_first_lesson_skips_the_model_and_pending_is_bounded(office: FakeHost) -> None:
    engine = _engine("")
    assert await record_experience(engine, OFFICE_THREAD, _pending()) == "added"
    engine.get_model.assert_not_awaited()
    for index in range(experience.EXPERIENCE_PENDING_MAX + 3):
        remember_lesson(OFFICE_THREAD, f"t{index}", "reader", "m", LESSON)
    assert len(experience._pending) == experience.EXPERIENCE_PENDING_MAX
    assert take_lesson(OFFICE_THREAD, "t0") is None
