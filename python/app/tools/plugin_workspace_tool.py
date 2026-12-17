"""System tool for controlled Agent-to-Plugin Workspace interaction."""

from __future__ import annotations

import json
from typing import Any, Literal

import httpx
from pydantic import BaseModel, Field

from app.config import config
from app.primitives.tools import StructuredTool
from app.runtime.context import (
    current_plugin_bindings,
    current_stream_id,
    current_thread_id,
    resolve_plugin_binding,
)
from app.security_proxy import RustSecurityProxy
from app.tools.plugin_tool_guides import PLUGIN_OPERATING_RULES
from app.tools.plugin_workspace_constants import (
    PLUGIN_WORKSPACE_BRIDGE_TIMEOUT,
    PLUGIN_WORKSPACE_RATE_LIMITED,
    PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED,
    PLUGIN_WORKSPACE_TOOL_NAME,
    PLUGIN_WORKSPACE_WORKER_ERRORS_ACTION,
    PLUGIN_WORKSPACE_WORKER_ERRORS_MAX_LIMIT,
)
from app.tools.plugin_workspace_worker_errors import format_worker_errors, worker_errors_identity


class PluginWorkspaceInput(BaseModel):
    action: Literal[
        "list",
        "open",
        "close",
        "get_context",
        "invoke_action",
        "attach_file",
        "attach_image",
        "capture_view",
        "worker_errors",
    ] = Field(
        description=(
            "Operation: list/open/close manage workspaces; get_context reads the bound instance's snapshot; "
            "worker_errors lists the bound plugin's recent failed Worker calls (read-only, also for activation bindings); "
            "invoke_action calls a bound plugin action; attach_file stores a host file in the plugin's private storage per the plugin's drops declaration; "
            "attach_image is an image-only alias kept for older Skills. "
            "capture_view calls the screenshot Provider the plugin declares and returns a PNG path in the thread's input directory."
        )
    )
    instance_id: str | None = Field(
        default=None,
        description=(
            "Target instance for get_context/invoke_action/attach_file/attach_image/worker_errors; "
            "must come from the binding list issued by the host. "
            "Defaults to the primary instance the user currently focuses."
        ),
    )
    action_name: str | None = Field(
        default=None,
        description="Short label shown to the user, in the user's language, up to 15 Chinese characters or "
        "10 English words; not the plugin event name.",
    )
    event: str | None = Field(
        default=None,
        description="Exact event name for invoke_action; must come from the current plugin Skill or snapshot.",
    )
    plugin_id: str | None = Field(default=None, description="Target plugin ID.")
    workspace_id: str | None = Field(default=None, description="Target workspace ID.")
    placement: Literal["replace_files", "replace_editor", "replace_both"] | None = Field(
        default=None,
        description="Workspace placement mode used by open.",
    )
    payload: dict[str, Any] | None = Field(
        default=None,
        description="Structured action parameters for invoke_action; must not contain binding identity fields.",
    )
    path: str | None = Field(
        default=None,
        description=(
            "Host file path for attach_file/attach_image. The host reads the file itself and the file bytes never come back into the chat; "
            "do not convert it to base64 and read it back first."
        ),
    )
    provider_id: str | None = Field(
        default=None,
        description="Screenshot Provider ID for capture_view; must come from the plugin manifest/Skill declaration.",
    )
    limit: int | None = Field(
        default=None,
        ge=1,
        le=PLUGIN_WORKSPACE_WORKER_ERRORS_MAX_LIMIT,
        description="How many recent failures worker_errors returns (newest first); the host defaults to 10.",
    )


def _required(value: str | None, name: str) -> str:
    normalized = (value or "").strip()
    if not normalized:
        raise ValueError(f"{name} is required")
    return normalized


# 按错误码给模型的下一步指引：限流 → 稍等 + 合并写入；snapshot 未更新 → 先读版本再决定。
_ERROR_HINTS: dict[str, str] = {
    PLUGIN_WORKSPACE_RATE_LIMITED: (
        "触发限流：稍等几秒后重试。把多次变更合并进一次 invoke_action 的 payload（批量 mutation），"
        "减少 publish 次数；不要逐节点、逐字段连续写。"
    ),
    PLUGIN_WORKSPACE_SNAPSHOT_NOT_UPDATED: (
        "动作已投递但插件未在生效窗口内发布新 snapshot：先 get_context 核对 version 是否已增长，"
        "只有确认未生效才重发；不要宣称已完成。"
    ),
    PLUGIN_WORKSPACE_BRIDGE_TIMEOUT: ("等待宿主超时：先 get_context 核对 snapshot 是否已变化，再决定是否重发。"),
}


def _format_gateway_error(exc: Exception) -> str:
    """把 Gateway 的结构化错误体（code/message/retryable/details）原样透传给模型。

    曾一律拍成 `Error: plugin workspace action failed: <exception text>`，限流、
    snapshot 未更新、绑定失效在模型眼里没有区别，只会盲目重试把限流打得更满。
    非结构化异常（网络错误等）仍保留旧的纯文本形态。
    """
    if isinstance(exc, httpx.TimeoutException):
        error: dict[str, Any] = {
            "code": PLUGIN_WORKSPACE_BRIDGE_TIMEOUT,
            "message": f"plugin workspace request timed out: {exc.__class__.__name__}",
            "retryable": False,
        }
    elif isinstance(exc, httpx.HTTPStatusError):
        try:
            body = exc.response.json()
        except ValueError:
            body = None
        if not isinstance(body, dict) or not body.get("code"):
            return f"Error: plugin workspace action failed: {exc}"
        error = {
            "code": str(body["code"]),
            "message": str(body.get("message") or ""),
            "retryable": bool(body.get("retryable", False)),
            "http_status": exc.response.status_code,
        }
        if isinstance(body.get("details"), dict):
            error["details"] = body["details"]
    else:
        return f"Error: plugin workspace action failed: {exc}"
    hint = _ERROR_HINTS.get(error["code"])
    if hint:
        error["hint"] = hint
    return json.dumps({"error": error}, ensure_ascii=False)


async def _plugin_workspace(
    action: str,
    instance_id: str | None = None,
    action_name: str | None = None,
    event: str | None = None,
    plugin_id: str | None = None,
    workspace_id: str | None = None,
    placement: str | None = None,
    payload: dict[str, Any] | None = None,
    path: str | None = None,
    provider_id: str | None = None,
    limit: int | None = None,
) -> str:
    proxy = RustSecurityProxy(config.rust_security_url)
    # open 不再被绑定封锁：多工作区场景下允许顺手打开其它插件；新实例本轮
    # 不入绑定（身份由宿主下一轮签发）。close 仍禁——不允许在绑定期间拆掉
    # 宿主签发的身份。
    if action == "close" and current_plugin_bindings.get() is not None:
        return (
            "Error: cannot close a workspace during a host-bound plugin request; ask the user to close it from the UI"
        )
    request: dict[str, Any] = {"action": action}
    if action == "open":
        request.update(
            {
                "plugin_id": _required(plugin_id, "plugin_id"),
                "workspace_id": _required(workspace_id, "workspace_id"),
                "placement": _required(placement, "placement"),
                # 插件锚定到发起打开的对话，只随该对话的消息签发，不溢出到其它对话。
                "thread_id": current_thread_id.get(),
            }
        )
    elif action in {
        "get_context",
        "invoke_action",
        "attach_file",
        "attach_image",
        "capture_view",
        PLUGIN_WORKSPACE_WORKER_ERRORS_ACTION,
    }:
        if current_plugin_bindings.get() is None:
            return "Error: plugin workspace action requires a host-bound plugin request"
        binding = resolve_plugin_binding(instance_id)
        if binding is None:
            bound = ", ".join(b["instance_id"] for b in current_plugin_bindings.get() or ())
            return (
                f"Error: instance_id {instance_id!r} is not among the host-issued bindings "
                f"({bound}); identities cannot be constructed manually"
            )
        if action == PLUGIN_WORKSPACE_WORKER_ERRORS_ACTION:
            try:
                result = await proxy.plugin_workspace_worker_errors(worker_errors_identity(binding), limit)
            except Exception as exc:
                return _format_gateway_error(exc)
            return json.dumps(format_worker_errors(binding["plugin_id"], result), ensure_ascii=False)
        if binding.get("kind") == "activation":
            return "Error: activation binding has no UI workspace/context; load its Skill and use plugin_worker instead"
        scoped_binding = {
            **dict(binding),
            "thread_id": current_thread_id.get(),
            "stream_id": current_stream_id.get(),
        }
        try:
            if action == "get_context":
                result = await proxy.plugin_workspace_get_context(scoped_binding)
            elif action == "attach_file":
                result = await proxy.plugin_workspace_attach_files(
                    scoped_binding,
                    [_required(path, "path")],
                )
            elif action == "attach_image":
                result = await proxy.plugin_workspace_attach_blob(
                    scoped_binding,
                    _required(path, "path"),
                )
            elif action == "capture_view":
                result = await proxy.plugin_workspace_capture_view(
                    scoped_binding,
                    _required(provider_id, "provider_id"),
                )
            else:
                _required(action_name, "action_name")
                reserved = {
                    "instance_id",
                    "plugin_id",
                    "plugin_version",
                    "workspace_id",
                    "snapshot_version",
                    "skill_name",
                }
                if reserved.intersection(payload or {}):
                    return "Error: invoke_action payload cannot override the host plugin binding"
                result = await proxy.plugin_workspace_invoke_action(
                    scoped_binding,
                    _required(event, "event"),
                    payload or {},
                )
        except Exception as exc:
            return _format_gateway_error(exc)
        return json.dumps(result, ensure_ascii=False)
    elif action not in {"list", "close"}:
        return f"Error: unsupported action {action}"

    try:
        result = await proxy.plugin_workspace_action(request)
    except Exception as exc:
        return _format_gateway_error(exc)
    return json.dumps(result, ensure_ascii=False)


plugin_workspace = StructuredTool.from_function(
    coroutine=_plugin_workspace,
    name=PLUGIN_WORKSPACE_TOOL_NAME,
    description=(
        "Manage Plugin workspaces; read context or call structured actions in plugin requests the host binds. "
        "invoke_action's event must copy the machine event name from the Skill/snapshot exactly; action_name "
        "is only for user approval. The plugin identity for get_context/invoke_action can only come from host-issued bindings; "
        "when several workspaces are bound, pick the target with instance_id (defaults to the focused instance). "
        "Use attach_file to hand a user file to the plugin; the host runs that Workspace's drops, size, "
        "permission and binding checks and returns only a blob reference. The legacy image flow can still use attach_image. "
        "Use capture_view to look at the area the plugin currently declares; the host validates the Provider and returns a PNG path. "
        "Use worker_errors to see the bound plugin's recent failed Worker calls (redacted summaries).\n\n"
        + PLUGIN_OPERATING_RULES
    ),
    args_schema=PluginWorkspaceInput,
)

ALL_PLUGIN_WORKSPACE_TOOLS = [plugin_workspace]
