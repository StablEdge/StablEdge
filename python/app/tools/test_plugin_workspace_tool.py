from __future__ import annotations

import pytest

from app.agent.services.file_approval import requires_agent_safety_confirmation
from app.runtime.context import reset_agent_request_context, set_agent_request_context
from app.tools.plugin_workspace_tool import plugin_workspace

_BINDING = {
    "instance_id": "instance-1",
    "plugin_id": "plugin-1",
    "plugin_version": "1.0.0",
    "workspace_id": "workspace-1",
    "snapshot_version": 3,
    "skill_name": "plugin.plugin-1",
}

_SECOND_BINDING = {
    "instance_id": "instance-2",
    "plugin_id": "plugin-2",
    "plugin_version": "2.0.0",
    "workspace_id": "workspace-2",
    "snapshot_version": 8,
    "skill_name": "plugin.plugin-2",
}


@pytest.mark.asyncio
async def test_plugin_workspace_list_uses_host_gateway(monkeypatch) -> None:
    captured: dict = {}

    async def fake_action(self, payload: dict) -> dict:
        captured.update(payload)
        return {"workspaces": []}

    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_action",
        fake_action,
    )
    result = await plugin_workspace.ainvoke({"action": "list"})
    assert captured == {"action": "list"}
    assert '"workspaces": []' in result


@pytest.mark.asyncio
async def test_bound_actions_use_context_binding_and_security_proxy(monkeypatch) -> None:
    captured: list[tuple[str, dict, dict | None]] = []

    async def fake_context(self, binding: dict) -> dict:
        captured.append(("get_context", binding, None))
        return {"snapshot": {"title": "Board"}}

    async def fake_invoke(self, binding: dict, event: str, payload: dict) -> dict:
        captured.append(("invoke_action", binding, {"event": event, "payload": payload}))
        return {"accepted": True, "applied": True, "snapshot_version": 4}

    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_get_context",
        fake_context,
    )
    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_invoke_action",
        fake_invoke,
    )
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id=None,
        plugin_bindings=[_BINDING],
    )
    try:
        context_result = await plugin_workspace.ainvoke({"action": "get_context"})
        invoke_result = await plugin_workspace.ainvoke(
            {
                "action": "invoke_action",
                "action_name": "新增卡片",
                "event": "add_task",
                "payload": {"title": "Todo"},
            }
        )
    finally:
        reset_agent_request_context(tokens)

    assert '"title": "Board"' in context_result
    assert '"applied": true' in invoke_result
    scoped_binding = {**_BINDING, "thread_id": "thread-1", "stream_id": None}
    assert captured == [
        ("get_context", scoped_binding, None),
        (
            "invoke_action",
            scoped_binding,
            {"event": "add_task", "payload": {"title": "Todo"}},
        ),
    ]


@pytest.mark.asyncio
async def test_instance_id_addresses_a_non_primary_binding(monkeypatch) -> None:
    """多绑定：缺省命中 primary；instance_id 可寻址其余绑定；未签发的报错。"""
    captured: list[dict] = []

    async def fake_context(self, binding: dict) -> dict:
        captured.append(binding)
        return {"snapshot": {}}

    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_get_context",
        fake_context,
    )
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id=None,
        plugin_bindings=[_BINDING, _SECOND_BINDING],
    )
    try:
        await plugin_workspace.ainvoke({"action": "get_context"})
        await plugin_workspace.ainvoke({"action": "get_context", "instance_id": "instance-2"})
        forged = await plugin_workspace.ainvoke({"action": "get_context", "instance_id": "instance-forged"})
    finally:
        reset_agent_request_context(tokens)

    assert [b["instance_id"] for b in captured] == ["instance-1", "instance-2"]
    assert captured[1]["plugin_id"] == "plugin-2"
    assert "not among the host-issued bindings" in forged
    assert "instance-1" in forged and "instance-2" in forged


@pytest.mark.asyncio
async def test_bound_actions_reject_missing_or_forged_binding() -> None:
    missing = await plugin_workspace.ainvoke({"action": "get_context"})
    assert "requires a host-bound plugin request" in missing

    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id=None,
        plugin_bindings=[
            {
                "instance_id": "trusted",
                "plugin_id": "plugin",
                "plugin_version": "1.0.0",
                "workspace_id": "workspace",
                "snapshot_version": 1,
                "skill_name": "act",
            }
        ],
    )
    try:
        forged = await plugin_workspace.ainvoke(
            {
                "action": "invoke_action",
                "action_name": "执行动作",
                "event": "add_task",
                "payload": {"instance_id": "attacker"},
            }
        )
    finally:
        reset_agent_request_context(tokens)
    assert "cannot override the host plugin binding" in forged


@pytest.mark.asyncio
async def test_bound_request_may_open_but_not_close_workspaces(monkeypatch) -> None:
    """多工作区：绑定期间允许顺手 open 其它工作区；close 仍被封锁。"""
    captured: dict = {}

    async def fake_action(self, payload: dict) -> dict:
        captured.update(payload)
        return {"instance_id": "instance-new"}

    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_action",
        fake_action,
    )
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id=None,
        plugin_bindings=[_BINDING],
    )
    try:
        opened = await plugin_workspace.ainvoke(
            {
                "action": "open",
                "plugin_id": "plugin-2",
                "workspace_id": "workspace-2",
                "placement": "replace_editor",
            }
        )
        closed = await plugin_workspace.ainvoke({"action": "close"})
    finally:
        reset_agent_request_context(tokens)
    assert captured["action"] == "open"
    # 新开的插件锚定到发起打开的对话，UI 只随该对话签发它。
    assert captured["thread_id"] == "thread-1"
    assert '"instance_id": "instance-new"' in opened
    assert "cannot close a workspace" in closed


def test_plugin_workspace_open_and_invoke_require_confirmation() -> None:
    assert requires_agent_safety_confirmation("plugin_workspace", {"action": "open"}, True)
    assert requires_agent_safety_confirmation("plugin_workspace", {"action": "invoke_action"}, True)
    assert requires_agent_safety_confirmation("plugin_workspace", {"action": "attach_file"}, True)
    assert requires_agent_safety_confirmation("plugin_workspace", {"action": "attach_image"}, True)
    assert not requires_agent_safety_confirmation("plugin_workspace", {"action": "list"}, True)
    assert not requires_agent_safety_confirmation("plugin_workspace", {"action": "close"}, True)
    assert not requires_agent_safety_confirmation("plugin_workspace", {"action": "get_context"}, True)
    assert not requires_agent_safety_confirmation("plugin_workspace", {"action": "capture_view"}, True)


@pytest.mark.asyncio
async def test_capture_view_uses_host_binding_and_provider(monkeypatch) -> None:
    captured: dict = {}

    async def fake_capture(self, binding: dict, provider_id: str) -> dict:
        captured.update({"binding": binding, "provider_id": provider_id})
        return {"captured": True, "path": "thread-1/in/plugin-capture.png"}

    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_capture_view",
        fake_capture,
    )
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id="stream-1",
        plugin_bindings=[_BINDING],
    )
    try:
        result = await plugin_workspace.ainvoke({"action": "capture_view", "provider_id": "canvas"})
    finally:
        reset_agent_request_context(tokens)

    assert captured["provider_id"] == "canvas"
    assert captured["binding"]["instance_id"] == "instance-1"
    assert captured["binding"]["thread_id"] == "thread-1"
    assert '"captured": true' in result


@pytest.mark.asyncio
async def test_attach_image_sends_only_the_path_and_never_returns_bytes(monkeypatch) -> None:
    """图片字节必须留在宿主侧：工具只递路径，回来的也只有地址和元数据。

    这条正是日志里 Agent 用 `python -c` 转 base64、再 `file_read` 读回来把上下文
    撑爆的替代路径，一旦回归成「把字节塞进返回值」就会重演。
    """
    captured: dict = {}

    async def fake_attach(self, binding: dict, path: str) -> dict:
        captured["binding"] = binding
        captured["path"] = path
        return {
            "blob_id": "0123456789abcdef0123456789abcdef",
            "src": "__blob/0123456789abcdef0123456789abcdef",
            "media_type": "image/jpeg",
            "size_bytes": 2_400_000,
            "filename": "beigaofeng.jpg",
            "created_at": 1,
        }

    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_attach_blob",
        fake_attach,
    )
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id=None,
        plugin_bindings=[_BINDING],
    )
    try:
        result = await plugin_workspace.ainvoke({"action": "attach_image", "path": r"D:\photos\beigaofeng.jpg"})
    finally:
        reset_agent_request_context(tokens)

    assert captured["path"] == r"D:\photos\beigaofeng.jpg"
    assert captured["binding"]["instance_id"] == "instance-1"
    assert "__blob/0123456789abcdef0123456789abcdef" in result
    # 2.4 MB 的图片走这条路只回 200 字节量级的元数据。
    assert len(result) < 400
    assert "base64" not in result


@pytest.mark.asyncio
async def test_attach_image_requires_a_path() -> None:
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id=None,
        plugin_bindings=[_BINDING],
    )
    try:
        result = await plugin_workspace.ainvoke({"action": "attach_image"})
    finally:
        reset_agent_request_context(tokens)
    assert "path is required" in result


@pytest.mark.asyncio
async def test_attach_file_uses_bound_workspace_drop_policy(monkeypatch) -> None:
    captured: dict = {}

    async def fake_attach_files(self, binding: dict, paths: list[str]) -> dict:
        captured["binding"] = binding
        captured["paths"] = paths
        return {
            "files": [
                {
                    "blob_id": "audio-blob",
                    "src": "__blob/audio-blob",
                    "media_type": "audio/wav",
                    "size_bytes": 1024,
                    "filename": "meeting.wav",
                    "created_at": 1,
                }
            ]
        }

    monkeypatch.setattr(
        "app.tools.plugin_workspace_tool.RustSecurityProxy.plugin_workspace_attach_files",
        fake_attach_files,
    )
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id="stream-1",
        plugin_bindings=[_BINDING],
    )
    try:
        result = await plugin_workspace.ainvoke({"action": "attach_file", "path": r"D:\audio\meeting.wav"})
    finally:
        reset_agent_request_context(tokens)

    assert captured["paths"] == [r"D:\audio\meeting.wav"]
    assert captured["binding"]["instance_id"] == "instance-1"
    assert captured["binding"]["workspace_id"] == "workspace-1"
    assert '"audio-blob"' in result
