"""``issue`` 工具：作用域取 thread、缺参本地拒绝、宿主错误原样回给模型、不进只读面。"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from app.agent.services.mode_policy import READONLY_TOOLS
from app.api.agent.deps import _get_base_tools, _get_operator_tools, _get_research_tools
from app.runtime.context import current_thread_id, fs_scope_override
from app.tools import issue_tool
from app.tools.deferred_tool_constants import DEFERRED_TOOL_SUMMARIES
from app.tools.issue_constants import ISSUE_TOOL_NAME

ISSUE = {
    "id": "iss-1",
    "title": "修登录页",
    "status": "running",
    "description": "按钮错位",
    "acceptance": "截图对齐",
    "question": None,
}
REJECTED = {"intake_id": "agt_0", "title": "重构登录", "reason": "不做", "rejected_at": 1}


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, dict[str, Any]]]:
    seen: list[tuple[str, dict[str, Any]]] = []

    async def _fake(thread_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        seen.append((thread_id, dict(payload)))
        if payload["action"] == "list_mine":
            return {"issues": [ISSUE]}
        if payload["action"] == "create":
            return {"todo": {"intake_id": "agt_1", "state": "pending", "rejected": [REJECTED]}}
        return {"issue": ISSUE}

    monkeypatch.setattr(issue_tool, "call_issue", _fake)
    return seen


def _invoke(args: dict[str, Any], thread: str | None = "thread-a") -> str:
    token = current_thread_id.set(thread)
    try:
        return asyncio.run(issue_tool.create_issue_tool().ainvoke(args))
    finally:
        current_thread_id.reset(token)


def test_list_and_get_render_issue_text(calls) -> None:
    listed = _invoke({"action": "list_mine"})
    detail = _invoke({"action": "get", "issue_id": "iss-1"})
    assert "[iss-1] 修登录页（状态：running）" in listed
    assert "验收标准：截图对齐" in detail
    assert calls == [("thread-a", {"action": "list_mine"}), ("thread-a", {"action": "get", "issue_id": "iss-1"})]


def test_payload_carries_only_action_fields(calls) -> None:
    _invoke({"action": "report_status", "issue_id": "iss-1", "status": "blocked", "text": "等依赖"})
    _invoke({"action": "review", "issue_id": "iss-1", "accept": False, "reason": "缺测试"})
    assert calls[0][1] == {"action": "report_status", "issue_id": "iss-1", "status": "blocked", "text": "等依赖"}
    assert calls[1][1] == {"action": "review", "issue_id": "iss-1", "accept": False, "reason": "缺测试"}


def test_worktree_scope_wins_over_thread(calls) -> None:
    with fs_scope_override("scope-wt"):
        _invoke({"action": "list_mine"})
    assert calls[0][0] == "scope-wt"


@pytest.mark.parametrize(
    "args",
    [
        {"action": "get"},
        {"action": "report_status", "issue_id": "iss-1"},
        {"action": "note", "issue_id": "iss-1"},
        {"action": "ask", "issue_id": "iss-1"},
        {"action": "review", "issue_id": "iss-1"},
        {"action": "review", "issue_id": "iss-1", "accept": False},
        {"action": "create"},
        {"action": "create", "title": "  "},
        {"action": "create", "title": "x", "assignee": "existingThread"},
        {"action": "create", "title": "x", "assignee": "existingThread", "assignee_thread_id": " "},
        {"action": "create", "title": "x", "reviewer": "agent"},
    ],
)
def test_missing_arguments_are_refused_locally(calls, args: dict[str, Any]) -> None:
    assert _invoke(args).startswith("Error:")
    assert calls == []


def test_no_thread_and_host_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    assert "对话" in _invoke({"action": "list_mine"}, thread=None)

    async def _denied(thread_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        raise issue_tool.IssueToolError("ISSUE_NOT_ASSIGNED: 不是派给你的任务")

    monkeypatch.setattr(issue_tool, "call_issue", _denied)
    assert _invoke({"action": "get", "issue_id": "x"}) == "Error: ISSUE_NOT_ASSIGNED: 不是派给你的任务"


def test_create_defaults_to_new_thread_and_renders_receipt(calls) -> None:
    out = _invoke({"action": "create", "title": " 补单测 ", "description": "登录失败分支"})
    assert calls[0] == (
        "thread-a",
        {
            "action": "create",
            "title": "补单测",
            "description": "登录失败分支",
            "acceptance": "",
            "assignee": "newThread",
        },
    )
    assert "agt_1" in out and "待接受" in out
    assert "重构登录（原因：不做）" in out


def test_create_passes_suggested_assignee_and_reviewer(calls) -> None:
    _invoke(
        {
            "action": "create",
            "title": "x",
            "priority": 2,
            "assignee": "existingThread",
            "assignee_thread_id": " t-peer ",
            "reviewer": "agent",
            "reviewer_thread_id": "t-review",
        }
    )
    _invoke({"action": "create", "title": "y", "assignee": "self", "assignee_thread_id": "ignored"})
    first, second = calls[0][1], calls[1][1]
    assert (first["assignee"], first["assignee_thread_id"], first["priority"]) == ("existingThread", "t-peer", 2)
    assert (first["reviewer"], first["reviewer_thread_id"]) == ("agent", "t-review")
    assert second["assignee"] == "self" and "assignee_thread_id" not in second


def test_create_forwards_sync_to_and_drops_blank(calls) -> None:
    _invoke({"action": "create", "title": "x", "sync_to": " github:acme/app "})
    _invoke({"action": "create", "title": "y", "sync_to": "  "})
    _invoke({"action": "create", "title": "z"})
    assert calls[0][1]["sync_to"] == "github:acme/app"
    assert "sync_to" not in calls[1][1] and "sync_to" not in calls[2][1]


def test_sync_to_only_rides_on_create(calls) -> None:
    _invoke({"action": "get", "issue_id": "iss-1", "sync_to": "builtin"})
    assert calls == [("thread-a", {"action": "get", "issue_id": "iss-1"})]


def test_sync_to_is_described_for_the_model() -> None:
    tool = issue_tool.create_issue_tool()
    schema = tool.args_schema.model_json_schema()  # type: ignore[union-attr]
    field = str(schema["properties"]["sync_to"])
    assert "builtin" in field and "platform:target" in field
    assert "builtin" in tool.description and "already connected" in tool.description
    assert "user's own identity" in tool.description and "follows the parent task" in tool.description


def test_list_mine_shows_rejected_todos(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _fake(thread_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return {"issues": [], "rejected_todos": [REJECTED]}

    monkeypatch.setattr(issue_tool, "call_issue", _fake)
    out = _invoke({"action": "list_mine"})
    assert "当前没有" in out and "重构登录" in out


def test_create_rate_limit_from_host_is_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _limited(thread_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        raise issue_tool.IssueToolError("ISSUE_INTAKE_RATE_LIMITED: 请稍后再建")

    monkeypatch.setattr(issue_tool, "call_issue", _limited)
    assert _invoke({"action": "create", "title": "x"}) == "Error: ISSUE_INTAKE_RATE_LIMITED: 请稍后再建"


def test_schema_has_no_mandate_or_delete_actions() -> None:
    schema = issue_tool.create_issue_tool().args_schema.model_json_schema()  # type: ignore[union-attr]
    actions = set(schema["properties"]["action"]["enum"])
    own = {"list_mine", "get", "report_status", "note", "ask", "submit", "review", "create"}
    # 同事三线 ②（维护者 11-19 转达、已获用户同意）：本人待办的三个只读列表，加四个只出确认卡的动作，
    # 本人点了确认才由前端按待办页同一套执行；sidecar 不发写请求，宿主也不新增写接口。
    inbox = {"list_inbox", "list_doing", "list_review", "accept", "decline", "approve", "return"}
    # 0.4.7 P7：按来源查人（只读、不落库）；P6：同意 / 拒绝外部审批（出卡，或由宿主按真值表无确认执行）。
    assert actions == own | inbox | {"lookup_person", "decide_external"}
    # 安全断言照旧：没有代派 / 授权 / 删除类动作。
    forbidden = {"mandate", "grant", "delete", "remove", "set_reviewer", "assign", "reassign"}
    assert not forbidden & actions
    assert not any("mandate" in action or "delete" in action for action in actions)
    assert "submitted" not in str(schema["properties"]["status"])
    assert not {"tier", "max_tier"} & set(schema["properties"])
    assert "newThread" in str(schema["properties"]["assignee"])


UNATTENDED_OPENED = ("list_mine", "get", "list_inbox", "report_status", "note", "ask", "submit", "review", "create")
NEEDS_A_PERSON = ("accept", "decline", "approve", "return")
#: 过档位门、是否直接执行由宿主按本轮记录判（0.4.7 P6）。
HOST_JUDGED = ("decide_external",)


def test_unattended_issue_actions_follow_the_profile() -> None:
    """11-23 用户定：可写工作区 / 完全档能读、回写进度、提交完成、验收、新建；只读档照旧拦。"""
    from app.agent.services.unattended_policy import (
        UNATTENDED_PROFILE_FULL,
        UNATTENDED_PROFILE_READ_ONLY,
        UNATTENDED_PROFILE_WORKSPACE_WRITE,
        is_tool_allowed_unattended,
    )

    def allowed(action: str, profile: str) -> bool:
        return is_tool_allowed_unattended(ISSUE_TOOL_NAME, profile, [], {"action": action})

    for action in UNATTENDED_OPENED + NEEDS_A_PERSON + HOST_JUDGED:
        assert allowed(action, UNATTENDED_PROFILE_WORKSPACE_WRITE), action
        assert allowed(action, UNATTENDED_PROFILE_FULL), action
        assert not allowed(action, UNATTENDED_PROFILE_READ_ONLY), action
    # 没登记的动作（删除、改派、改验收人之类，工具面上本来就没有）可写工作区档也不放行。
    for action in ("delete", "reassign", "set_reviewer", ""):
        assert not allowed(action, UNATTENDED_PROFILE_WORKSPACE_WRITE), action


@pytest.mark.parametrize("action", NEEDS_A_PERSON)
def test_unattended_card_actions_still_need_a_person(calls, action: str) -> None:
    """接受 / 拒收 / 通过 / 退回过了档位门，工具本体仍要在场的人点卡；无人值守直接回码、不发宿主请求。"""
    args = {"action": action, "item_key": "k-1", "issue_id": "iss-1", "reason": "不合适"}
    config = {"metadata": {"unattended": True, "unattended_profile": "workspace-write"}}
    token = current_thread_id.set("thread-a")
    try:
        result = asyncio.run(issue_tool.create_issue_tool().ainvoke(args, config=config))
    finally:
        current_thread_id.reset(token)
    assert "ISSUE_ACTION_NEEDS_CONFIRMATION" in result
    assert not calls


def test_registered_as_deferred_and_kept_off_subagent_surfaces() -> None:
    base = _get_base_tools()
    assert [t.name for t in base].count(ISSUE_TOOL_NAME) == 1
    assert ISSUE_TOOL_NAME in DEFERRED_TOOL_SUMMARIES
    assert ISSUE_TOOL_NAME not in READONLY_TOOLS
    assert ISSUE_TOOL_NAME not in {t.name for t in _get_research_tools(base)}
    assert ISSUE_TOOL_NAME not in {t.name for t in _get_operator_tools(base)}
