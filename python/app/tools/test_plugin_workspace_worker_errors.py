"""plugin_workspace(action="worker_errors")：只读失败记录入口。

锁五件事：界面绑定把四个身份字段交给宿主；activation 绑定只交 plugin_id 且不再被拒；
插件返回的路径 / token 不进模型输出；空结果是 ``{"errors": []}``；未绑定、越权寻址照旧报错，
且这个动作不弹审批、无人值守放行。
"""

from __future__ import annotations

import json

import pytest

from app.agent.services.file_approval import requires_agent_safety_confirmation
from app.agent.services.unattended_policy import UNATTENDED_PROFILE_READ_ONLY, is_tool_allowed_unattended
from app.runtime.context import reset_agent_request_context, set_agent_request_context
from app.tools import test_plugin_workspace_tool as base
from app.tools.plugin_workspace_constants import PLUGIN_WORKSPACE_TOOL_NAME, PLUGIN_WORKSPACE_WORKER_ERRORS_ACTION
from app.tools.plugin_workspace_tool import plugin_workspace
from app.tools.plugin_workspace_worker_errors import WORKER_ERRORS_DATA_NOTE

_PROXY_METHOD = "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_worker_errors"
_ACTIVATION_BINDING = {
    "kind": "activation",
    "instance_id": "activation:example.background",
    "plugin_id": "example.background",
    "plugin_version": "1.0.0",
    "workspace_id": None,
    "snapshot_version": None,
    "skill_name": "plugin.example.background",
}
_SECRET_PATH = r"C:\Users\alice\secret-project\notes.md"
_SECRET_TOKEN = "Bearer abcdefghijklmnopqrstuvwxyz0123456789"
#: 2025-01-02T03:04:05.678Z
_CREATED_AT_MS = 1735787045678
_REMOTE_ROW = {
    "created_at": _CREATED_AT_MS,
    "worker_id": "sync",
    "service_id": None,
    "method": "sync.incremental",
    "policy": "sandbox",
    "error": f"PLUGIN_WORKER_REMOTE_ERROR:-32000:open {_SECRET_PATH} failed with {_SECRET_TOKEN}",
    "duration_ms": 42,
    "request_id": "req-secret-1",
}
_HOST_ROW = {
    "created_at": _CREATED_AT_MS - 1,
    "worker_id": "main",
    "service_id": "indexer",
    "method": "index.rebuild",
    "policy": "trusted",
    "error": "PLUGIN_WORKER_TIMEOUT",
    "duration_ms": 30000,
    "request_id": "req-2",
}


async def _invoke(monkeypatch, bindings: list[dict] | None, result: dict, **args) -> tuple[str, list[tuple]]:
    captured: list[tuple] = []

    async def fake_worker_errors(self, identity: dict, limit: int | None = None) -> dict:
        captured.append((identity, limit))
        return result

    monkeypatch.setattr(_PROXY_METHOD, fake_worker_errors)
    tokens = set_agent_request_context(thread_id="thread-1", turn_id=None, stream_id=None, plugin_bindings=bindings)
    try:
        raw = await plugin_workspace.ainvoke({"action": PLUGIN_WORKSPACE_WORKER_ERRORS_ACTION, **args})
    finally:
        reset_agent_request_context(tokens)
    return raw, captured


@pytest.mark.asyncio
async def test_surface_binding_sends_identity_and_formats_records(monkeypatch) -> None:
    raw, captured = await _invoke(monkeypatch, [base._BINDING], {"errors": [_REMOTE_ROW, _HOST_ROW]}, limit=5)
    assert captured == [
        (
            {
                "plugin_id": "plugin-1",
                "instance_id": "instance-1",
                "workspace_id": "workspace-1",
                "snapshot_version": 3,
                "skill_name": "plugin.plugin-1",
            },
            5,
        )
    ]
    output = json.loads(raw)
    assert output["plugin_id"] == "plugin-1"
    assert output["note"] == WORKER_ERRORS_DATA_NOTE
    first, second = output["errors"]
    assert first["time"] == "2025-01-02T03:04:05.678+00:00"
    assert first["code"] == "PLUGIN_WORKER_REMOTE_ERROR"
    assert first["rpc_code"] == -32000
    assert (first["worker_id"], first["service_id"], first["method"]) == ("sync", None, "sync.incremental")
    assert (first["policy"], first["duration_ms"]) == ("sandbox", 42)
    assert second["code"] == "PLUGIN_WORKER_TIMEOUT"
    assert second["service_id"] == "indexer"
    assert set(first) == {
        "time",
        "worker_id",
        "service_id",
        "method",
        "policy",
        "code",
        "rpc_code",
        "summary",
        "duration_ms",
    }


@pytest.mark.asyncio
async def test_plugin_supplied_paths_and_tokens_never_reach_the_model(monkeypatch) -> None:
    raw, _ = await _invoke(monkeypatch, [base._BINDING], {"errors": [_REMOTE_ROW]})
    assert "alice" not in raw
    assert "secret-project" not in raw
    assert "abcdefghijklmnopqrstuvwxyz0123456789" not in raw
    assert "req-secret-1" not in raw
    assert "open" in json.loads(raw)["errors"][0]["summary"]


@pytest.mark.asyncio
async def test_activation_binding_is_allowed_and_sends_only_plugin_id(monkeypatch) -> None:
    raw, captured = await _invoke(monkeypatch, [_ACTIVATION_BINDING], {"errors": [_HOST_ROW]})
    assert captured == [({"plugin_id": "example.background"}, None)]
    assert json.loads(raw)["errors"][0]["code"] == "PLUGIN_WORKER_TIMEOUT"


@pytest.mark.asyncio
async def test_activation_binding_still_rejects_ui_actions() -> None:
    tokens = set_agent_request_context(
        thread_id="thread-1", turn_id=None, stream_id=None, plugin_bindings=[_ACTIVATION_BINDING]
    )
    try:
        raw = await plugin_workspace.ainvoke({"action": "get_context"})
    finally:
        reset_agent_request_context(tokens)
    assert raw.startswith("Error: activation binding has no UI workspace/context")


@pytest.mark.asyncio
async def test_empty_or_malformed_host_result_is_an_empty_list(monkeypatch) -> None:
    raw, _ = await _invoke(monkeypatch, [base._BINDING], {"errors": []})
    assert json.loads(raw) == {"plugin_id": "plugin-1", "errors": []}
    raw, _ = await _invoke(monkeypatch, [base._BINDING], {})
    assert json.loads(raw) == {"plugin_id": "plugin-1", "errors": []}


@pytest.mark.asyncio
async def test_unbound_request_and_unknown_instance_are_rejected(monkeypatch) -> None:
    raw, captured = await _invoke(monkeypatch, None, {"errors": []})
    assert raw == "Error: plugin workspace action requires a host-bound plugin request"
    raw, captured = await _invoke(monkeypatch, [base._BINDING], {"errors": []}, instance_id="forged")
    assert "is not among the host-issued bindings" in raw
    assert captured == []


def test_worker_errors_needs_no_approval_and_runs_unattended_read_only() -> None:
    tool_input = {"action": PLUGIN_WORKSPACE_WORKER_ERRORS_ACTION}
    assert not requires_agent_safety_confirmation(PLUGIN_WORKSPACE_TOOL_NAME, tool_input, True)
    assert is_tool_allowed_unattended(PLUGIN_WORKSPACE_TOOL_NAME, UNATTENDED_PROFILE_READ_ONLY, None, tool_input)
