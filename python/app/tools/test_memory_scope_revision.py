"""memory 按编号操作（get / update / forget）：scope 核对与修订号回执，三种范围各测一遍。"""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.memory_approval import (
    MEMORY_APPROVAL_METADATA_KEY,
    build_memory_attestation,
    memory_params_sha256,
)
from app.agent.services.tool_permissions import permission_manager
from app.tools.memory_constants import (
    MEMORY_SCOPE_PROJECT,
    MEMORY_SCOPE_THREAD,
    MEMORY_SCOPE_USER,
    MEMORY_SCOPES,
)
from app.tools.memory_error_constants import (
    MEMORY_ERROR_FIELD_CURRENT_REVISION,
    MEMORY_ERROR_FIELD_ENTRY_SCOPE,
    MEMORY_ERROR_FIELD_EXPECTED_REVISION,
    MEMORY_ERROR_FIELD_SCOPE,
)
from app.tools.memory_inputs import MEMORY_ACTION_FIELDS, MemoryInput
from app.tools.memory_schema_constants import MEMORY_TOOL_DESCRIPTION
from app.tools.memory_tools import memory
from app.tools.public_errors import MEMORY_REVISION_CONFLICT, MEMORY_REVISION_REQUIRED, MEMORY_SCOPE_MISMATCH
from app.tools.tool_errors import ToolArgumentError

THREAD = "thread-scope-rev"
REVISION = 4
IDS = {MEMORY_SCOPE_THREAD: "tm-0123456789ab", MEMORY_SCOPE_PROJECT: "mem-project-1", MEMORY_SCOPE_USER: "mem-user-1"}
OTHER = {
    MEMORY_SCOPE_THREAD: MEMORY_SCOPE_PROJECT,
    MEMORY_SCOPE_PROJECT: MEMORY_SCOPE_USER,
    MEMORY_SCOPE_USER: MEMORY_SCOPE_THREAD,
}


def _entry(scope: str) -> dict:
    return {"id": IDS[scope], "scope": scope, "kind": "deep", "text": "旧", "revision": REVISION}


def _input(action: str, entry_scope: str, /, **extra: object) -> dict:
    payload: dict = {"action": action, "memory_id": IDS[entry_scope], **extra}
    if action == "update":
        payload.setdefault("text", "新")
    return payload


def _config(tool_input: dict) -> dict:
    """长期记忆写入带上与真实确认流程同形的审批回执；读与会话级记忆不需要。"""
    attestation = build_memory_attestation(
        approval_id=f"{THREAD}:memory:test",
        decision_source="user",
        tool_name="memory",
        tool_input=tool_input,
        parent_thread_id=THREAD,
        tool_call_id="call-1",
    )
    return {"configurable": {"thread_id": THREAD}, "metadata": {MEMORY_APPROVAL_METADATA_KEY: attestation.to_dict()}}


def _proxy(scope: str) -> MagicMock:
    proxy = MagicMock()
    entry = _entry(scope)
    proxy.thread_memory_list = AsyncMock(return_value=[entry])
    proxy.thread_memory_update = AsyncMock(return_value={**entry, "revision": REVISION + 1})
    proxy.thread_memory_forget = AsyncMock(return_value={"success": True, "entry": entry})
    proxy.memory_get = AsyncMock(return_value=entry)
    proxy.memory_update = AsyncMock(return_value={**entry, "revision": REVISION + 1})
    proxy.memory_forget = AsyncMock(return_value={"success": True, "revision": REVISION + 1})
    return proxy


async def _invoke(tool_input: dict, proxy: MagicMock) -> str:
    with (
        patch("app.tools.memory_tools._proxy", return_value=proxy),
        patch("app.tools.thread_memory._proxy", return_value=proxy),
    ):
        return await memory.ainvoke(tool_input, config=_config(tool_input))


def _structured(result: str) -> dict:
    head, detail = result.split("\n", 1)
    error = json.loads(detail)["error"]
    assert head.startswith(f"Error: {error['code']}: ")
    return error


def _write_mock(proxy: MagicMock, scope: str, action: str) -> AsyncMock:
    prefix = "thread_memory_" if scope == MEMORY_SCOPE_THREAD else "memory_"
    return getattr(proxy, prefix + action)


SCOPES = (MEMORY_SCOPE_THREAD, MEMORY_SCOPE_PROJECT, MEMORY_SCOPE_USER)


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", SCOPES)
@pytest.mark.parametrize("action", ["get", "update", "forget"])
async def test_matching_scope_passes(scope: str, action: str) -> None:
    extra = {} if action == "get" else {"expected_revision": REVISION}
    proxy = _proxy(scope)
    result = await _invoke(_input(action, scope, scope=scope, **extra), proxy)

    assert not result.startswith("Error"), result
    if action == "get":
        assert json.loads(result)["id"] == IDS[scope]
    else:
        _write_mock(proxy, scope, action).assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", SCOPES)
@pytest.mark.parametrize("action", ["get", "update", "forget"])
async def test_mismatched_scope_fails_with_both_scopes_and_writes_nothing(scope: str, action: str) -> None:
    extra = {} if action == "get" else {"expected_revision": REVISION}
    wrong = OTHER[scope]
    proxy = _proxy(scope)
    result = await _invoke(_input(action, scope, scope=wrong, **extra), proxy)

    error = _structured(result)
    assert error["code"] == MEMORY_SCOPE_MISMATCH and error["retryable"] is False
    assert (error[MEMORY_ERROR_FIELD_ENTRY_SCOPE], error[MEMORY_ERROR_FIELD_SCOPE]) == (scope, wrong)
    assert f"该条目属于 {scope}，而你传入的是 {wrong}" in result
    if action != "get":
        assert error[MEMORY_ERROR_FIELD_CURRENT_REVISION] == REVISION
        _write_mock(proxy, scope, action).assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", SCOPES)
@pytest.mark.parametrize("action", ["update", "forget"])
async def test_missing_revision_returns_current_revision(scope: str, action: str) -> None:
    proxy = _proxy(scope)
    result = await _invoke(_input(action, scope), proxy)

    error = _structured(result)
    assert error["code"] == MEMORY_REVISION_REQUIRED and error["retryable"] is True
    assert error[MEMORY_ERROR_FIELD_CURRENT_REVISION] == REVISION
    assert f"expected_revision={REVISION}" in result
    _write_mock(proxy, scope, action).assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", SCOPES)
@pytest.mark.parametrize("action", ["update", "forget"])
async def test_revision_conflict_returns_current_revision(scope: str, action: str) -> None:
    proxy = _proxy(scope)
    raw = f'{{"error":"MEMORY_REVISION_CONFLICT: actual revision is {REVISION}"}}'
    _write_mock(proxy, scope, action).side_effect = RuntimeError(raw)
    result = await _invoke(_input(action, scope, scope=scope, expected_revision=REVISION - 1), proxy)

    error = _structured(result)
    assert error["code"] == MEMORY_REVISION_CONFLICT and error["retryable"] is True
    assert error[MEMORY_ERROR_FIELD_CURRENT_REVISION] == REVISION
    assert error[MEMORY_ERROR_FIELD_EXPECTED_REVISION] == REVISION - 1
    assert f"当前修订号为 {REVISION}" in result


@pytest.mark.asyncio
async def test_without_scope_behaviour_is_unchanged_and_skips_lookup() -> None:
    proxy = _proxy(MEMORY_SCOPE_PROJECT)
    result = await _invoke(_input("forget", MEMORY_SCOPE_PROJECT, expected_revision=REVISION), proxy)

    assert result == "Memory forgotten."
    proxy.memory_get.assert_not_awaited()


@pytest.mark.asyncio
async def test_unknown_scope_value_is_rejected() -> None:
    proxy = _proxy(MEMORY_SCOPE_USER)
    result = await _invoke(_input("get", MEMORY_SCOPE_USER, scope="project:D:\\x"), proxy)
    assert "Invalid scope 'project:D:\\x'" in result


def test_scope_does_not_change_approval_hash_for_by_id_actions() -> None:
    # Rust 网关的 update / forget 按空 scope 计算哈希（routes/memory.rs）；scope 只在 sidecar 核对。
    base = _input("forget", MEMORY_SCOPE_PROJECT, expected_revision=REVISION)
    assert memory_params_sha256("memory", {**base, "scope": MEMORY_SCOPE_PROJECT}) == memory_params_sha256(
        "memory", base
    )


def test_schema_declares_scope_per_action_and_lists_supported_fields() -> None:
    schema = MemoryInput.model_json_schema()
    for name in ("MemoryGetInput", "MemoryUpdateInput", "MemoryForgetInput"):
        properties = schema["$defs"][name]["properties"]
        assert properties["scope"]["enum"] == list(MEMORY_SCOPES)
        assert "scope" not in schema["$defs"][name].get("required", [])
    for action in ("get", "update", "forget"):
        assert "scope" in MEMORY_ACTION_FIELDS[action]
        assert f"{action}: memory_id" in MEMORY_TOOL_DESCRIPTION
    assert "expected_revision" not in MEMORY_ACTION_FIELDS["get"]


def test_unsupported_argument_error_lists_action_fields() -> None:
    with pytest.raises(ToolArgumentError) as caught:
        memory._parse_input({"action": "get", "memory_id": "mem-1", "query": "x"}, None)
    assert "不支持参数 get.query" in str(caught.value)
    assert "get 支持：memory_id, scope" in str(caught.value)


@pytest.mark.asyncio
async def test_mismatch_blocks_before_approval_card() -> None:
    async def unexpected(**_kwargs):
        raise AssertionError("a doomed write must not ask the user")

    proxy = _proxy(MEMORY_SCOPE_PROJECT)
    tool_input = _input("forget", MEMORY_SCOPE_PROJECT, scope=MEMORY_SCOPE_USER, expected_revision=REVISION)
    with (
        patch.object(permission_manager, "request_approval_outcome", unexpected),
        patch("app.tools.memory_tools._proxy", return_value=proxy),
    ):
        result = await confirm_before_run(
            "memory", tool_input, "call-1", {"thread_id": THREAD}, {"configurable": {"thread_id": THREAD}}
        )

    assert _structured(result.blocked_message)["code"] == MEMORY_SCOPE_MISMATCH
    assert result.memory_attestation is None
