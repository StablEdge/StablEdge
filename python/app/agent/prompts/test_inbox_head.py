"""head ``inbox`` 键（0.4.7 P7）：取值格式与省略、哪些轮次不出值、宿主拒绝 / 不可用时不出值、轮内重算条件。"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from app.agent.prompts.definition import DEFINITION_PROTOCOL, INBOX_PROTOCOL
from app.agent.prompts.definition_keys import HEAD_INBOX, HEAD_KEYS, HEAD_TASK, UNTRACKED_HEAD_KEYS
from app.agent.prompts.definition_providers import TOOL_RESULT, TURN_START, compute_values
from app.agent.prompts.inbox_head import (
    INBOX_HEAD_PROVIDER,
    INBOX_TOOL_RESULT_PROVIDER,
    inbox_applies,
    inbox_value,
)
from app.runtime.context import current_thread_id
from app.tools import issue_inbox_summary
from app.tools.issue_inbox_summary import InboxCounts, InboxSummaryUnavailable, fetch_counts, parse_counts


@pytest.fixture
def thread() -> Any:
    token = current_thread_id.set("thread-a")
    yield "thread-a"
    current_thread_id.reset(token)


def _fake_counts(monkeypatch: pytest.MonkeyPatch, result: InboxCounts | Exception) -> list[str]:
    seen: list[str] = []

    async def _fake(thread_id: str) -> InboxCounts:
        seen.append(thread_id)
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(issue_inbox_summary, "fetch_counts", _fake)
    return seen


def test_key_sits_after_task_and_is_tracked() -> None:
    assert HEAD_KEYS[HEAD_KEYS.index(HEAD_TASK) + 1] == HEAD_INBOX
    assert HEAD_INBOX not in UNTRACKED_HEAD_KEYS
    assert INBOX_PROTOCOL in DEFINITION_PROTOCOL and "not an instruction" in INBOX_PROTOCOL


def test_value_format_and_zero_omitted() -> None:
    assert inbox_value(0, 0) == ""
    assert inbox_value(2, 1) == "待接受 2 / 逾期 1"
    assert inbox_value(0, 3) == "待接受 0 / 逾期 3"


@pytest.mark.parametrize(
    "ctx",
    [
        {"surface": "remote"},
        {"unattended": True},
        {"team": True},
        {"task_builder": True},
    ],
)
def test_remote_unattended_team_turns_do_not_apply(thread: str, ctx: dict[str, Any]) -> None:
    assert not inbox_applies(ctx)


def test_local_turn_applies_only_with_thread(thread: str) -> None:
    assert inbox_applies({"surface": "local", "unattended": False})


def test_no_thread_does_not_apply() -> None:
    token = current_thread_id.set(None)
    try:
        assert not inbox_applies({})
    finally:
        current_thread_id.reset(token)


def test_turn_start_value_and_zero(monkeypatch: pytest.MonkeyPatch, thread: str) -> None:
    seen = _fake_counts(monkeypatch, InboxCounts(pending_accept=3, overdue=1))
    values = asyncio.run(compute_values([INBOX_HEAD_PROVIDER], TURN_START, {}))
    assert values == {HEAD_INBOX: "待接受 3 / 逾期 1"} and seen == ["thread-a"]
    _fake_counts(monkeypatch, InboxCounts(pending_accept=0, overdue=0))
    assert asyncio.run(compute_values([INBOX_HEAD_PROVIDER], TURN_START, {})) == {HEAD_INBOX: ""}


def test_host_denial_or_failure_emits_nothing(monkeypatch: pytest.MonkeyPatch, thread: str) -> None:
    """外部任务会话（宿主 ISSUE_AGENT_INBOX_DENIED）或宿主不可用：不出值，绝不写成计数归零。"""
    _fake_counts(monkeypatch, InboxSummaryUnavailable("ISSUE_AGENT_INBOX_DENIED"))
    assert asyncio.run(compute_values([INBOX_HEAD_PROVIDER], TURN_START, {})) == {}


def test_remote_turn_never_calls_host(monkeypatch: pytest.MonkeyPatch, thread: str) -> None:
    seen = _fake_counts(monkeypatch, InboxCounts(pending_accept=1, overdue=0))
    assert asyncio.run(compute_values([INBOX_HEAD_PROVIDER], TURN_START, {"surface": "remote"})) == {}
    assert asyncio.run(compute_values([INBOX_HEAD_PROVIDER], TURN_START, {"unattended": True})) == {}
    assert seen == []


def test_in_turn_recompute_only_after_issue_tool(monkeypatch: pytest.MonkeyPatch, thread: str) -> None:
    seen = _fake_counts(monkeypatch, InboxCounts(pending_accept=1, overdue=0))
    providers = [INBOX_TOOL_RESULT_PROVIDER]
    other = asyncio.run(compute_values(providers, TOOL_RESULT, {"tool_names": frozenset({"terminal"})}))
    assert other == {} and seen == []
    used = asyncio.run(compute_values(providers, TOOL_RESULT, {"tool_names": frozenset({"issue"})}))
    assert used == {HEAD_INBOX: "待接受 1 / 逾期 0"}
    remote = {"tool_names": frozenset({"issue"}), "surface": "remote"}
    assert asyncio.run(compute_values(providers, TOOL_RESULT, remote)) == {}
    assert INBOX_HEAD_PROVIDER.events == frozenset({TURN_START})


def test_parse_counts_rejects_bad_bodies() -> None:
    assert parse_counts({"pending_accept": 2, "overdue": 0}) == InboxCounts(2, 0)
    bad = (
        None,
        [],
        {"pending_accept": 1},
        {"pending_accept": -1, "overdue": 0},
        {"pending_accept": True, "overdue": 0},
    )
    for body in bad:
        with pytest.raises(InboxSummaryUnavailable):
            parse_counts(body)


class _Resp:
    def __init__(self, status: int, body: Any) -> None:
        self.status_code = status
        self.is_error = status >= 400
        self._body = body
        self.text = str(body)

    def json(self) -> Any:
        return self._body


class _Client:
    def __init__(self, resp: _Resp, calls: list[tuple[str, dict[str, Any]]]) -> None:
        self.resp = resp
        self.calls = calls

    async def __aenter__(self) -> _Client:
        return self

    async def __aexit__(self, *_: Any) -> None:
        return None

    async def post(self, url: str, json: dict[str, Any], timeout: float) -> _Resp:
        self.calls.append((url, json))
        return self.resp


def test_fetch_counts_posts_thread_and_maps_denial(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    monkeypatch.setattr(
        issue_inbox_summary, "loopback_client", lambda: _Client(_Resp(200, {"pending_accept": 1, "overdue": 2}), calls)
    )
    assert asyncio.run(fetch_counts("thread-a")) == InboxCounts(1, 2)
    assert calls[0][0].endswith("/secure/issue/inbox/summary") and calls[0][1] == {"thread_id": "thread-a"}
    message = "ISSUE_AGENT_INBOX_DENIED: 外部任务的会话不能读本人的待办"
    denied = _Resp(400, {"success": False, "error": {"message": message}})
    monkeypatch.setattr(issue_inbox_summary, "loopback_client", lambda: _Client(denied, calls))
    with pytest.raises(InboxSummaryUnavailable):
        asyncio.run(fetch_counts("thread-a"))
    with pytest.raises(InboxSummaryUnavailable):
        asyncio.run(fetch_counts(""))
