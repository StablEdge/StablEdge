import json

import pytest

from app.runtime.context import reset_agent_request_context, set_agent_request_context
from app.tools.plugin_worker_constants import PLUGIN_NOT_BOUND_MESSAGE
from app.tools.plugin_worker_tool import PluginWorkerInput, _plugin_worker

_BINDING = {
    "instance_id": "instance-1",
    "plugin_id": "example.ocr-ui",
    "plugin_version": "1.0.0",
    "workspace_id": "main",
    "snapshot_version": 2,
    "skill_name": "plugin.example.ocr-ui",
}


async def _capture_payload(monkeypatch, **kwargs):
    captured = {}

    async def fake_invoke(self, payload):
        captured.update(payload)
        return {"request_id": "req-policy", "result_json": "{}"}

    monkeypatch.setattr("app.tools.plugin_worker_tool.RustSecurityProxy.plugin_worker_invoke", fake_invoke)
    tokens = set_agent_request_context(
        thread_id="thread-1", turn_id=None, stream_id="stream-1", plugin_bindings=[_BINDING]
    )
    try:
        await _plugin_worker(worker_id="main", service_id=None, method="sample", **kwargs)
    finally:
        reset_agent_request_context(tokens)
    return captured


def test_policy_is_optional_in_tool_schema():
    parsed = PluginWorkerInput(worker_id="main", method="sample")
    assert parsed.policy is None
    assert "manifest" in PluginWorkerInput.model_fields["policy"].description


@pytest.mark.asyncio
async def test_omitted_policy_is_left_to_host_derivation(monkeypatch):
    captured = await _capture_payload(monkeypatch)
    assert captured["method"] == "sample"
    assert "policy" not in captured


@pytest.mark.asyncio
@pytest.mark.parametrize("policy", ["sandbox", "trusted", "unrestricted"])
async def test_explicit_policy_is_passed_through(monkeypatch, policy):
    captured = await _capture_payload(monkeypatch, policy=policy)
    assert captured["policy"] == policy


@pytest.mark.asyncio
async def test_worker_uses_only_host_binding(monkeypatch):
    captured = {}

    async def fake_invoke(self, payload):
        captured.update(payload)
        return {"request_id": "req-1", "result_json": '{"text":"ok"}'}

    monkeypatch.setattr(
        "app.tools.plugin_worker_tool.RustSecurityProxy.plugin_worker_invoke",
        fake_invoke,
    )
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id="stream-1",
        plugin_bindings=[
            {
                "instance_id": "instance-1",
                "plugin_id": "example.ocr-ui",
                "plugin_version": "1.0.0",
                "workspace_id": "main",
                "snapshot_version": 2,
                "skill_name": "plugin.example.ocr-ui",
            }
        ],
    )
    try:
        raw = await _plugin_worker(
            worker_id="default",
            service_id="stabledge.ocr",
            method="ocr.extract",
            params={"file_token": "token"},
        )
    finally:
        reset_agent_request_context(tokens)
    assert json.loads(raw)["request_id"] == "req-1"
    assert captured["caller"]["plugin_id"] == "example.ocr-ui"
    assert captured["caller"]["plugin_version"] == "1.0.0"
    assert captured["caller"]["thread_id"] == "thread-1"


@pytest.mark.asyncio
async def test_worker_rejects_unbound_call():
    result = await _plugin_worker(
        worker_id="default",
        service_id="stabledge.ocr",
        method="ocr.extract",
    )
    assert result == PLUGIN_NOT_BOUND_MESSAGE
    assert "顶栏『插件』菜单" in result
    assert "host-bound" not in result


@pytest.mark.asyncio
async def test_worker_uses_activation_binding_without_workspace_session(monkeypatch):
    captured = {}

    async def fake_invoke(self, payload):
        captured.update(payload)
        return {"request_id": "req-activation", "result_json": '{"ok":true}'}

    monkeypatch.setattr(
        "app.tools.plugin_worker_tool.RustSecurityProxy.plugin_worker_invoke",
        fake_invoke,
    )
    tokens = set_agent_request_context(
        thread_id="thread-activation",
        turn_id=None,
        stream_id="stream-activation",
        plugin_bindings=[
            {
                "kind": "activation",
                "instance_id": "activation:example.background",
                "plugin_id": "example.background",
                "plugin_version": "1.0.0",
                "workspace_id": None,
                "snapshot_version": None,
                "skill_name": "plugin.example.background",
            }
        ],
    )
    try:
        raw = await _plugin_worker(
            worker_id="sync",
            service_id=None,
            method="sync.incremental",
            params={"cursor": "next"},
        )
    finally:
        reset_agent_request_context(tokens)
    assert json.loads(raw)["request_id"] == "req-activation"
    assert captured["caller"]["worker_instance_id"] == "activation:example.background"
    assert captured["caller"]["workspace_id"] is None
    assert captured["caller"]["workspace_instance_id"] is None
    assert captured["caller"]["snapshot_version"] is None
