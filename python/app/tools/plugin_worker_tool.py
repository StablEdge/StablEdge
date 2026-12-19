"""Host-bound Agent tool for invoking declared Plugin Worker services."""

from __future__ import annotations

import json
import logging
import sys
import uuid
from typing import Any, Literal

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
from app.tools.linux_sandbox_guidance import worker_sandbox_unavailable_hint
from app.tools.plugin_activation_card import request_plugin_activation
from app.tools.plugin_tool_guides import PLUGIN_WORKER_RULES
from app.tools.plugin_worker_constants import (
    HOST_ONLY_METHOD_HINT,
    PLUGIN_NOT_BOUND_MESSAGE,
    PLUGIN_WORKER_HOST_ONLY_METHOD,
    WORKER_ERROR_LOG_MESSAGE,
)
from app.tools.plugin_worker_errors import summarize_worker_exception

PLUGIN_WORKER_TOOL_NAME = "plugin_worker"

logger = logging.getLogger(__name__)


class PluginWorkerInput(BaseModel):
    worker_id: str = Field(description="Worker ID declared in the plugin manifest's workers[].")
    service_id: str | None = Field(
        default=None,
        description="Service ID from required_services when calling a global service; leave empty for a plugin-level Worker.",
    )
    method: str = Field(description="Exact method name the service exposes.")
    params: dict[str, Any] = Field(default_factory=dict, description="Structured call parameters.")
    policy: Literal["sandbox", "trusted", "unrestricted"] | None = Field(
        default=None,
        description=(
            "Usually leave empty: the Host derives the policy from this Worker's manifest declaration. "
            "An explicit value is passed through unchanged; either way the Host checks the user's authorization."
        ),
    )
    timeout_ms: int | None = Field(default=None, ge=100, le=120000)
    instance_id: str | None = Field(
        default=None,
        description="Target workspace instance when several are bound; defaults to the focused instance.",
    )
    plugin_id: str | None = Field(
        default=None,
        description=(
            "Plugin ID stated by the plugin Skill (e.g. com.stabledge.pc-control). "
            "When that plugin is not attached to this chat yet, passing it lets the user get an "
            "'attach to this chat' card instead of a plain error; attachment takes effect from the next message."
        ),
    )


async def _plugin_worker(
    worker_id: str,
    service_id: str | None,
    method: str,
    params: dict[str, Any] | None = None,
    policy: str | None = None,
    timeout_ms: int | None = None,
    instance_id: str | None = None,
    plugin_id: str | None = None,
) -> str:
    """policy 不传则由宿主按插件声明推导（`worker_execution_policy`），显式值原样透传。"""
    bindings = current_plugin_bindings.get() or ()
    named = None
    if plugin_id:
        named = next((b for b in bindings if b.get("plugin_id") == plugin_id), None)
        if named is None:
            # Q314：目标插件未接入 → 「接入本对话」卡片（B 方案，下一条消息起生效）。
            return await request_plugin_activation(plugin_id)
    if not bindings:
        return PLUGIN_NOT_BOUND_MESSAGE
    binding = (
        resolve_plugin_binding(instance_id) if instance_id is not None else (named or resolve_plugin_binding(None))
    )
    if binding is None:
        return (
            f"Error: instance_id {instance_id!r} is not among the host-issued bindings; "
            "identities cannot be constructed manually"
        )
    if plugin_id and binding.get("plugin_id") != plugin_id:
        return f"Error: instance_id {instance_id!r} belongs to another plugin, not {plugin_id!r}"
    binding_kind = str(binding.get("kind") or "surface")
    workspace_id = binding.get("workspace_id") if binding_kind == "surface" else None
    snapshot_version = binding.get("snapshot_version") if binding_kind == "surface" else None
    payload = {
        "client_request_id": str(uuid.uuid4()),
        "caller": {
            "plugin_id": binding["plugin_id"],
            "plugin_version": str(binding.get("plugin_version") or ""),
            "worker_id": worker_id,
            "worker_instance_id": binding["instance_id"],
            "workspace_id": workspace_id,
            "workspace_instance_id": (binding["instance_id"] if binding_kind == "surface" else None),
            "snapshot_version": snapshot_version,
            "skill_name": binding["skill_name"],
            "thread_id": current_thread_id.get(),
            "stream_id": current_stream_id.get(),
        },
        "service_id": service_id,
        "method": method,
        "params_json": json.dumps(params or {}, ensure_ascii=False),
        "timeout_ms": timeout_ms,
    }
    if policy is not None:
        payload["policy"] = policy
    try:
        result = await RustSecurityProxy(config.rust_security_url).plugin_worker_invoke(payload)
    except Exception as exc:
        # 插件错误原文可能带凭据 / 路径 / 联系方式：模型与日志都只拿脱敏限长的结构化摘要。
        error = summarize_worker_exception(exc)
        logger.warning(
            WORKER_ERROR_LOG_MESSAGE, error.code, error.category, error.status, error.rpc_code, error.summary
        )
        output = error.to_tool_output()
        if error.code == PLUGIN_WORKER_HOST_ONLY_METHOD:
            output = f"{output}\n{HOST_ONLY_METHOD_HINT}"
        # Linux 上沙箱不可用：告诉模型这是本机环境的问题、到哪一页看、修复不归它做；别的平台和别的码不加。
        sandbox_hint = worker_sandbox_unavailable_hint(sys.platform, error.code)
        if sandbox_hint:
            output = f"{output}\n{sandbox_hint}"
        return output
    return json.dumps(result, ensure_ascii=False)


plugin_worker = StructuredTool.from_function(
    coroutine=_plugin_worker,
    name=PLUGIN_WORKER_TOOL_NAME,
    description=(
        "Call a Worker/global service declared in the manifest of the plugin the Host currently binds. "
        "Use only the worker_id, service_id and method the plugin Skill states explicitly; the return value is real execution evidence audited by the Host "
        "and must not be simulated in natural language. Pass plugin_id from the plugin Skill as well: "
        "if the plugin is not attached to this chat yet, the user gets an 'attach to this chat' card "
        "(effective from the next message) instead of a plain error.\n\n" + PLUGIN_WORKER_RULES
    ),
    args_schema=PluginWorkerInput,
)

ALL_PLUGIN_WORKER_TOOLS = [plugin_worker]
