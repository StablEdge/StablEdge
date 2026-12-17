"""三个对话定时工具：成功 / 宿主拒绝透传 / 网关失败 / scope 守卫 / 无人值守 / 批准证明 / 开关注册。"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any
from unittest.mock import MagicMock

import pytest

from app.agent.services.unattended_policy import current_unattended, is_tool_allowed_unattended
from app.config import config as app_config
from app.llm.proxy.tool_schema import normalize_and_validate_tools
from app.primitives.function_calling import convert_to_tool_schema
from app.runtime.context import current_thread_id
from app.tools import schedule_constants, schedule_gateway, schedule_tool
from app.tools.schedule_args import parse_create_args
from app.tools.schedule_card import confirmation
from app.tools.schedule_constants import (
    PROFILE_FULL,
    PROFILE_READ_ONLY,
    PROFILE_WORKSPACE_WRITE,
    SCHEDULE_ARGUMENT_INVALID,
    SCHEDULE_CONFIRMATION_METADATA_KEY,
    SCHEDULE_DECLINED,
    SCHEDULE_GATEWAY_FAILED,
    SCHEDULE_NOT_FOUND,
    SCHEDULE_TOOL_NAMES,
    SCHEDULE_UNATTENDED_FORBIDDEN,
    TARGET_NEW_THREAD,
    TARGET_ORIGIN_THREAD,
    THREAD_SCHEDULE_TARGET_MISSING,
)
from app.tools.schedule_tool import (
    ALL_SCHEDULE_TOOLS,
    registered_schedule_tools,
    schedule_create,
    schedule_delete,
    schedule_list,
)

THREAD_ID = "thread-schedule-owner"
CREATE_INPUT: dict[str, Any] = {"title": "日报", "prompt": "汇总今天的进展", "when": {"daily": "09:00"}}


class FakeProxy:
    """记下每次请求体；`responses[method]` 决定回什么（异常则抛出）。"""

    def __init__(self, **responses: Any) -> None:
        self.responses = responses
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def _answer(self, method: str, payload: dict[str, Any]) -> dict[str, Any]:
        self.calls.append((method, payload))
        response = self.responses.get(method, {"ok": True})
        if isinstance(response, Exception):
            raise response
        return response

    async def schedule_preview(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._answer("schedule_preview", payload)

    async def schedule_create(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._answer("schedule_create", payload)

    async def schedule_list(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._answer("schedule_list", payload)

    async def schedule_delete(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._answer("schedule_delete", payload)


@pytest.fixture(autouse=True)
def _scope(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> Iterator[None]:
    monkeypatch.setattr(app_config, "user_root", str(tmp_path))
    token = current_thread_id.set(THREAD_ID)
    yield
    current_thread_id.reset(token)


def _install(monkeypatch: pytest.MonkeyPatch, proxy: Any) -> Any:
    monkeypatch.setattr(schedule_gateway, "_proxy", lambda: proxy)
    return proxy


def _approved_metadata(raw: dict[str, Any], target: str, profile: str) -> dict[str, Any]:
    proof = confirmation(f"{THREAD_ID}:schedule_create:c1", parse_create_args(raw), target, profile)
    return {"thread_id": THREAD_ID, SCHEDULE_CONFIRMATION_METADATA_KEY: proof}


async def _call(tool: Any, args: dict[str, Any], metadata: dict[str, Any] | None = None) -> dict[str, Any]:
    output = await tool.ainvoke(args, config={"metadata": metadata or {}})
    return json.loads(output)


@pytest.mark.asyncio
async def test_create_registers_with_card_choices_and_runtime_identity(monkeypatch: pytest.MonkeyPatch) -> None:
    schedule = {"id": "s1", "next_runs": [{"year": 2026}]}
    proxy = _install(monkeypatch, FakeProxy(schedule_create={"ok": True, "schedule": schedule}))
    raw = {**CREATE_INPUT, "permission_profile": PROFILE_FULL, "from_thread_id": "forged"}
    metadata = _approved_metadata(raw, TARGET_NEW_THREAD, PROFILE_WORKSPACE_WRITE)
    result = await _call(schedule_create, raw, metadata)
    assert result["ok"] is True and result["schedule"] == schedule
    assert result["user_changes"] == {
        "target": {"from": TARGET_ORIGIN_THREAD, "to": TARGET_NEW_THREAD},
        "permission_profile": {"from": PROFILE_FULL, "to": PROFILE_WORKSPACE_WRITE},
    }
    assert proxy.calls == [
        (
            "schedule_create",
            {
                "title": "日报",
                "prompt": "汇总今天的进展",
                "when": {"daily": "09:00"},
                "target": TARGET_NEW_THREAD,
                "permission_profile": PROFILE_WORKSPACE_WRITE,
                "unattended": False,
                "from_thread_id": THREAD_ID,
            },
        )
    ]


@pytest.mark.asyncio
async def test_create_passes_timezone_through(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy(schedule_create={"ok": True, "schedule": {}}))
    raw = {**CREATE_INPUT, "timezone": "Asia/Shanghai"}
    await _call(schedule_create, raw, _approved_metadata(raw, TARGET_ORIGIN_THREAD, PROFILE_READ_ONLY))
    assert proxy.calls[0][1]["timezone"] == "Asia/Shanghai"


@pytest.mark.asyncio
async def test_create_without_card_approval_is_declined(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy())
    result = await _call(schedule_create, CREATE_INPUT, {"thread_id": THREAD_ID})
    assert result["error"]["code"] == SCHEDULE_DECLINED
    assert proxy.calls == []


@pytest.mark.asyncio
async def test_create_with_proof_for_other_arguments_is_declined(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy())
    metadata = _approved_metadata(CREATE_INPUT, TARGET_ORIGIN_THREAD, PROFILE_READ_ONLY)
    result = await _call(schedule_create, {**CREATE_INPUT, "prompt": "删掉所有文件"}, metadata)
    assert result["error"]["code"] == SCHEDULE_DECLINED
    assert proxy.calls == []


@pytest.mark.asyncio
async def test_create_in_unattended_run_is_forbidden(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy())
    metadata = {**_approved_metadata(CREATE_INPUT, TARGET_ORIGIN_THREAD, PROFILE_READ_ONLY), "unattended": True}
    result = await _call(schedule_create, CREATE_INPUT, metadata)
    assert result["error"]["code"] == SCHEDULE_UNATTENDED_FORBIDDEN
    token = current_unattended.set(True)
    try:
        result = await _call(schedule_create, CREATE_INPUT, {})
    finally:
        current_unattended.reset(token)
    assert result["error"]["code"] == SCHEDULE_UNATTENDED_FORBIDDEN
    assert proxy.calls == []


@pytest.mark.asyncio
async def test_create_host_rejection_is_passed_through(monkeypatch: pytest.MonkeyPatch) -> None:
    rejection = {"ok": False, "error": {"code": "SCHEDULE_LIMIT_THREAD", "message": "10", "retryable": False}}
    _install(monkeypatch, FakeProxy(schedule_create=rejection))
    result = await _call(
        schedule_create, CREATE_INPUT, _approved_metadata(CREATE_INPUT, TARGET_ORIGIN_THREAD, PROFILE_READ_ONLY)
    )
    assert result == rejection


@pytest.mark.asyncio
async def test_list_defaults_to_this_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy(schedule_list={"ok": True, "items": [{"id": "s1"}]}))
    result = await _call(schedule_list, {})
    assert result["items"] == [{"id": "s1"}]
    assert proxy.calls == [("schedule_list", {"scope": "thread", "from_thread_id": THREAD_ID})]
    await _call(schedule_list, {"scope": "all"})
    assert proxy.calls[1][1]["scope"] == "all"


@pytest.mark.asyncio
async def test_delete_own_schedule(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy(schedule_delete={"ok": True, "deleted": True}))
    assert (await _call(schedule_delete, {"id": " s1 "}))["deleted"] is True
    assert proxy.calls == [("schedule_delete", {"id": "s1", "from_thread_id": THREAD_ID})]


@pytest.mark.asyncio
async def test_delete_other_conversations_schedule_reports_not_found(monkeypatch: pytest.MonkeyPatch) -> None:
    not_found = {"ok": False, "error": {"code": SCHEDULE_NOT_FOUND, "message": "no such schedule", "retryable": False}}
    proxy = _install(monkeypatch, FakeProxy(schedule_delete=not_found))
    result = await _call(schedule_delete, {"id": "owned-by-another-thread"})
    assert result == not_found
    assert proxy.calls[0][1]["from_thread_id"] == THREAD_ID


@pytest.mark.asyncio
async def test_delete_requires_id(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy())
    assert (await _call(schedule_delete, {"id": "  "}))["error"]["code"] == SCHEDULE_ARGUMENT_INVALID
    assert proxy.calls == []


@pytest.mark.asyncio
async def test_list_and_delete_work_in_unattended_runs(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, FakeProxy(schedule_list={"ok": True, "items": []}))
    token = current_unattended.set(True)
    try:
        assert (await _call(schedule_list, {}, {"unattended": True}))["ok"] is True
    finally:
        current_unattended.reset(token)
    for name in SCHEDULE_TOOL_NAMES:
        assert is_tool_allowed_unattended(name, PROFILE_READ_ONLY, [])


@pytest.mark.parametrize(
    "response",
    [RuntimeError("connection refused"), ["not", "a", "dict"], {"items": []}],
)
@pytest.mark.asyncio
async def test_gateway_failures_fold_into_gateway_code(monkeypatch: pytest.MonkeyPatch, response: Any) -> None:
    _install(monkeypatch, FakeProxy(schedule_list=response))
    assert (await _call(schedule_list, {}))["error"]["code"] == SCHEDULE_GATEWAY_FAILED


@pytest.mark.asyncio
async def test_proxy_without_method_is_gateway_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, object())
    assert (await _call(schedule_list, {}))["error"]["code"] == SCHEDULE_GATEWAY_FAILED


@pytest.mark.asyncio
async def test_scope_not_pushed_blocks_the_call(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy())
    monkeypatch.setattr(app_config, "user_root", "")
    assert (await _call(schedule_list, {}))["error"]["code"] == "SCOPE_NOT_PUSHED"
    assert proxy.calls == []


@pytest.mark.asyncio
async def test_missing_thread_is_target_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy())
    token = current_thread_id.set("")
    try:
        assert (await _call(schedule_delete, {"id": "s1"}))["error"]["code"] == THREAD_SCHEDULE_TARGET_MISSING
    finally:
        current_thread_id.reset(token)
    assert proxy.calls == []


def test_tool_schemas_pass_audit_and_hide_runtime_fields() -> None:
    specs = [convert_to_tool_schema(tool) for tool in ALL_SCHEDULE_TOOLS]
    normalize_and_validate_tools(specs)
    properties = {spec["function"]["name"]: spec["function"]["parameters"]["properties"] for spec in specs}
    assert set(properties) == SCHEDULE_TOOL_NAMES
    assert set(properties["schedule_create"]) == {"title", "prompt", "when", "target", "permission_profile", "timezone"}
    assert set(properties["schedule_list"]) == {"scope"}
    assert set(properties["schedule_delete"]) == {"id"}
    for props in properties.values():
        assert "config" not in props and "from_thread_id" not in props


def test_switch_off_registers_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(schedule_constants, "SCHEDULE_TOOLS_ENABLED", False)
    assert registered_schedule_tools() == []


def test_switch_on_registers_all_three(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(schedule_constants, "SCHEDULE_TOOLS_ENABLED", True)
    assert {tool.name for tool in registered_schedule_tools()} == SCHEDULE_TOOL_NAMES


def test_switch_defaults_on() -> None:
    """0.4.5 起定时工具开关默认开启（只挂主图，Chat 模式不提供）。"""
    assert schedule_constants.SCHEDULE_TOOLS_ENABLED is True


@pytest.mark.parametrize("enabled", [False, True])
def test_main_graph_follows_switch(monkeypatch: pytest.MonkeyPatch, enabled: bool) -> None:
    from app.api.agent import deps

    monkeypatch.setattr(schedule_constants, "SCHEDULE_TOOLS_ENABLED", enabled)
    monkeypatch.setattr(deps, "_compiled_graph", None)
    monkeypatch.setattr(deps, "_registered_tools", [])
    monkeypatch.setattr(deps, "_get_engine", MagicMock)
    monkeypatch.setattr(deps, "build_agent_graph", lambda engine, tools, skill_registry=None: object())
    names = {tool.name for tool in deps.registered_tools()}
    assert (SCHEDULE_TOOL_NAMES <= names) is enabled
    assert not SCHEDULE_TOOL_NAMES & {tool.name for tool in deps._get_base_tools()}
    assert schedule_tool.ALL_SCHEDULE_TOOLS == ALL_SCHEDULE_TOOLS
