"""团队测试共用：内存里的任务卡片网关，以及一条「正在跑」的负责人流。"""

from __future__ import annotations

import asyncio
import itertools
from collections.abc import AsyncIterator
from typing import Any

import pytest
import pytest_asyncio

from app.agent.team import team_runs
from app.agent.team.task_client import TeamTaskError
from app.api.agent import cancel_state
from app.runtime.context import current_stream_id, current_thread_id

OFFICE_THREAD = "office-thread"
OFFICE_STREAM = "stream-1"


class FakeHost:
    """按宿主 ``team_task`` 的状态机推进卡片，只覆盖测试用到的规则。"""

    def __init__(self) -> None:
        self.tasks: dict[str, dict[str, Any]] = {}
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self._ids = itertools.count(1)
        self.experience = FakeExperience()

    def actions(self, action: str) -> list[dict[str, Any]]:
        return [fields for name, fields in self.calls if name == action]

    def _get(self, task_id: str) -> dict[str, Any]:
        if task_id not in self.tasks:
            raise TeamTaskError(f"Validation: TEAM_TASK_NOT_FOUND: {task_id}")
        return self.tasks[task_id]

    def _require(self, task: dict[str, Any], *statuses: str) -> None:
        if task["status"] not in statuses:
            raise TeamTaskError(f"Conflict: TEAM_TASK_STATE: {task['status']}")

    async def __call__(self, thread_id: str, action: str, **fields: Any) -> dict[str, Any]:
        self.calls.append((action, fields))
        if action == "list":
            return {"tasks": list(self.tasks.values())}
        if action == "interrupt_running":
            running = [task for task in self.tasks.values() if task["status"] == "running"]
            for task in running:
                task["status"] = "interrupted"
            return {"interrupted": len(running)}
        if action == "create":
            if any(t["memberId"] == fields["member_id"] and t["status"] == "running" for t in self.tasks.values()):
                raise TeamTaskError("Conflict: TEAM_TASK_MEMBER_BUSY")
            task_id = f"task-{next(self._ids)}"
            detail = str(fields["detail"])
            self.tasks[task_id] = {
                "id": task_id,
                "memberId": fields["member_id"],
                "title": detail.splitlines()[0][:80],
                "status": "running",
                "ticked": False,
                "rejectReason": "",
                "attempt": 1,
                "workerId": fields.get("worker_id", ""),
            }
            return {"task": self.tasks[task_id]}
        task = self._get(str(fields.get("task_id") or ""))
        if action == "redispatch":
            self._require(task, "todo", "rejected", "interrupted")
            task["attempt"] += 0 if task["status"] == "todo" else 1
            task.update(status="running", workerId=fields.get("worker_id", ""))
        elif action == "progress":
            self._require(task, "running")
        elif action == "submit":
            self._require(task, "running")
            ticked = bool(fields.get("ticked"))
            task.update(status="review" if ticked else "rejected", ticked=ticked, rejectReason="")
        elif action == "ask":
            self._require(task, "running")
            task["status"] = "todo"
        elif action == "end":
            self._require(task, "running")
            task["status"] = "interrupted"
        elif action == "review":
            self._require(task, "review")
            accept = bool(fields.get("accept"))
            task.update(status="accepted" if accept else "rejected", rejectReason="" if accept else fields["reason"])
        return {"task": task}


class FakeExperience:
    """宿主角色经验网关：``related`` 按关键词或标题出现在文本里来匹配。"""

    def __init__(self) -> None:
        self.entries: dict[str, list[dict[str, Any]]] = {}
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self._ids = itertools.count(1)

    async def __call__(self, thread_id: str, role_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        self.calls.append((role_id, dict(payload)))
        entries = self.entries.setdefault(role_id, [])
        action = payload["action"]
        if action == "related":
            text = str(payload["text"]).lower()
            hits = [e for e in entries if e["title"].lower() in text or any(k.lower() in text for k in e["keywords"])]
            return {"entries": hits[: int(payload.get("limit") or 5)]}
        if action == "add":
            entry = {
                "id": f"exp-{next(self._ids)}",
                "verified": 1,
                **{k: payload[k] for k in ("title", "body", "keywords")},
            }
            entries.append(entry)
            return {"entry": entry}
        entry = next(e for e in entries if e["id"] == payload["experience_id"])
        entry.update(title=payload["title"], body=payload["body"], keywords=payload["keywords"])
        entry["verified"] += 1
        return {"entry": entry}


@pytest.fixture
def host(monkeypatch: pytest.MonkeyPatch) -> FakeHost:
    fake = FakeHost()
    for module in ("task_client", "member_tool", "task_tool"):
        monkeypatch.setattr(f"app.agent.team.{module}.call_team_task", fake)
    monkeypatch.setattr("app.agent.team.experience.call_role_experience", fake.experience)
    return fake


@pytest_asyncio.fixture
async def office(host: FakeHost) -> AsyncIterator[FakeHost]:
    """负责人这一轮的流正在跑：线程、流 id 都已就位，结束时收掉遗留的后台成员。"""
    cancel_state._stream_cancel_events[OFFICE_STREAM] = asyncio.Event()
    tokens = (current_thread_id.set(OFFICE_THREAD), current_stream_id.set(OFFICE_STREAM))
    try:
        yield host
    finally:
        current_thread_id.reset(tokens[0])
        current_stream_id.reset(tokens[1])
        cancel_state._stream_cancel_events.pop(OFFICE_STREAM, None)
        for run in list(team_runs._runs.values()):
            await team_runs.close_run(run)
