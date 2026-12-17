"""插件工作区高频写入 / 只读并发回归。

锁四件事：
- 只有 `plugin_workspace` 的 get_context / list 是 parallel-safe，invoke_action 仍串行；
- Gateway 的结构化错误体（限流 / snapshot 未更新）原样透传给模型，并带下一步指引；
- invoke_action 的 Sidecar HTTP 超时大于 Host 生效窗口；
- plugin_workspace description 含合并写入指引（已从 binding prompt 迁出）。
"""

from __future__ import annotations

import json

import httpx
import pytest

from app.agent.nodes.tool_execution import partition_tool_calls
from app.agent.prompts.modes import ModePromptContext
from app.agent.prompts.plugin_binding import build_plugin_binding_section
from app.agent.services.tool_protocol import is_parallel_safe_tool_call
from app.runtime.context import reset_agent_request_context, set_agent_request_context
from app.security_proxy import plugin as plugin_proxy
from app.tools.plugin_workspace_constants import (
    PLUGIN_WORKSPACE_RATE_LIMITED,
    PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED,
    PLUGIN_WORKSPACE_TOOL_NAME,
)
from app.tools.plugin_workspace_tool import plugin_workspace

_BINDING = {
    "instance_id": "instance-1",
    "plugin_id": "plugin-1",
    "plugin_version": "1.0.0",
    "workspace_id": "workspace-1",
    "snapshot_version": 3,
    "skill_name": "plugin.plugin-1",
}

# Host 生效窗口（routes/plugin_workspace.rs ACTION_APPLY_WINDOW = 50ms × 160）。
_HOST_APPLY_WINDOW_SECONDS = 8.0


def _call(action: str, call_id: str, instance_id: str = "instance-1") -> dict:
    return {"name": PLUGIN_WORKSPACE_TOOL_NAME, "id": call_id, "args": {"action": action, "instance_id": instance_id}}


def test_only_readonly_plugin_workspace_actions_are_parallel_safe() -> None:
    assert is_parallel_safe_tool_call(PLUGIN_WORKSPACE_TOOL_NAME, {"action": "get_context"})
    assert is_parallel_safe_tool_call(PLUGIN_WORKSPACE_TOOL_NAME, {"action": "list"})
    assert is_parallel_safe_tool_call(PLUGIN_WORKSPACE_TOOL_NAME, {"action": "worker_errors"})
    for action in ("invoke_action", "open", "close", "attach_file", "attach_image", "capture_view"):
        assert not is_parallel_safe_tool_call(PLUGIN_WORKSPACE_TOOL_NAME, {"action": action}), action


def test_partition_runs_multi_instance_reads_together_but_writes_serially() -> None:
    groups = partition_tool_calls(
        [
            _call("get_context", "r1", "instance-1"),
            _call("get_context", "r2", "instance-2"),
            _call("invoke_action", "w1"),
            _call("invoke_action", "w2"),
            _call("get_context", "r3"),
        ]
    )
    shapes = [(parallel, [c["id"] for c in calls]) for parallel, calls in groups]
    assert shapes == [(True, ["r1", "r2"]), (False, ["w1", "w2"]), (True, ["r3"])]


def _http_error(status: int, body: dict) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://gateway/secure/plugin/workspace/action")
    response = httpx.Response(status, json=body, request=request)
    return httpx.HTTPStatusError(f"{status}", request=request, response=response)


@pytest.mark.asyncio
async def test_rate_limited_gateway_error_is_structured_and_retryable(monkeypatch) -> None:
    async def fake_invoke(self, binding: dict, event: str, payload: dict) -> dict:
        raise _http_error(
            429,
            {
                "code": PLUGIN_WORKSPACE_RATE_LIMITED,
                "message": "插件工作区上下文发布过于频繁，请稍后重试并合并写入",
                "retryable": True,
                "details": {"scope": "publish"},
            },
        )

    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_invoke_action",
        fake_invoke,
    )
    tokens = set_agent_request_context(thread_id="t", turn_id=None, stream_id=None, plugin_bindings=[_BINDING])
    try:
        output = await plugin_workspace.ainvoke(
            {"action": "invoke_action", "action_name": "写入", "event": "nodes.apply", "payload": {}}
        )
    finally:
        reset_agent_request_context(tokens)

    error = json.loads(output)["error"]
    assert error["code"] == PLUGIN_WORKSPACE_RATE_LIMITED
    assert error["retryable"] is True
    assert error["http_status"] == 429
    assert error["details"] == {"scope": "publish"}
    assert "合并" in error["hint"]
    # 结构化错误里没有 applied=true，plugin_guard 不会误判成功。
    assert "applied" not in json.loads(output)


@pytest.mark.asyncio
async def test_snapshot_not_updated_error_tells_the_model_to_verify_before_retrying(monkeypatch) -> None:
    async def fake_invoke(self, binding: dict, event: str, payload: dict) -> dict:
        raise _http_error(
            422,
            {
                "code": PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED,
                "message": "动作已投递，但插件在生效窗口内未发布新的 snapshot",
                "retryable": False,
                "details": {"applyWindowMs": 8000},
            },
        )

    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_invoke_action",
        fake_invoke,
    )
    tokens = set_agent_request_context(thread_id="t", turn_id=None, stream_id=None, plugin_bindings=[_BINDING])
    try:
        output = await plugin_workspace.ainvoke(
            {"action": "invoke_action", "action_name": "写入", "event": "nodes.apply", "payload": {}}
        )
    finally:
        reset_agent_request_context(tokens)

    error = json.loads(output)["error"]
    assert error["code"] == PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED
    assert error["retryable"] is False
    assert "get_context" in error["hint"]


@pytest.mark.asyncio
async def test_unstructured_failures_keep_the_legacy_text_form(monkeypatch) -> None:
    async def fake_action(self, payload: dict) -> dict:
        raise RuntimeError("connection reset")

    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_action",
        fake_action,
    )
    output = await plugin_workspace.ainvoke({"action": "list"})
    assert output.startswith("Error: plugin workspace action failed: connection reset")


def test_invoke_timeout_exceeds_host_apply_window() -> None:
    # Host 等 8s 抬 version；Sidecar 若先超时，模型拿不到 Host 的专用错误码。
    assert plugin_proxy.PLUGIN_WORKSPACE_INVOKE_TIMEOUT_SECONDS > _HOST_APPLY_WINDOW_SECONDS + 2
    assert plugin_proxy.PLUGIN_WORKSPACE_ACTION_TIMEOUT_SECONDS <= plugin_proxy.PLUGIN_WORKSPACE_INVOKE_TIMEOUT_SECONDS


@pytest.mark.asyncio
async def test_invoke_action_uses_the_longer_timeout(monkeypatch) -> None:
    seen: list[float] = []

    async def fake_post(self, route: str, payload: dict, timeout: float) -> dict:
        seen.append(timeout)
        return {"applied": True}

    class Proxy(plugin_proxy.PluginMixin):
        _post_json = fake_post

    proxy = Proxy()
    await proxy.plugin_workspace_get_context(dict(_BINDING))
    await proxy.plugin_workspace_invoke_action(dict(_BINDING), "nodes.apply", {})
    assert seen == [
        plugin_proxy.PLUGIN_WORKSPACE_ACTION_TIMEOUT_SECONDS,
        plugin_proxy.PLUGIN_WORKSPACE_INVOKE_TIMEOUT_SECONDS,
    ]


#: 合并写入指引：一个目标状态一次 invoke_action（优先批量 event）、之后只读一次快照、写入串行、限流时加大批量。
_BATCHED_WRITE_MARKERS = (
    "one invoke_action",
    "batch event",
    "read the snapshot once",
    "invoke_action is always serial",
    "batch more",
    PLUGIN_WORKSPACE_RATE_LIMITED,
    PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED,
)


def test_binding_prompt_guides_batched_writes() -> None:
    """合并写入指引在 plugin_workspace description 里，不再随绑定进 binding prompt。"""
    ctx = ModePromptContext(
        state={"plugin_bindings": [_BINDING]},  # type: ignore[typeddict-item]
        tools=[],
        skill_registry=None,
        build_skill_catalog=lambda _exclude: "",
        engine=None,
        system_prompt_override=None,
    )
    text = build_plugin_binding_section(ctx)
    for marker in _BATCHED_WRITE_MARKERS:
        assert marker in plugin_workspace.description
        assert marker not in text
