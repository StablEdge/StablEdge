"""模型侧领域工具协议与历史细粒度工具名的统一身份解析。"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from app.knowledge.constants import (
    ACTION_RENAME,
    ACTION_UPDATE,
    KNOWLEDGE_READ_ACTIONS,
    KNOWLEDGE_TOOL_NAME,
)
from app.knowledge.drive_constants import DRIVE_CLOUD_WRITE_ACTIONS
from app.mcp.allowlist import matches_mcp_allowlist
from app.tools.cicd_constants import CICD_READ_ACTIONS, CICD_TOOL_NAME
from app.tools.deferred_tool_constants import (
    CALL_DEFERRED_TOOL_NAME,
    DEFERRED_ARGUMENTS_ARG,
    DEFERRED_CALL_KEY,
    DEFERRED_META_TOOL_NAMES,
    DEFERRED_NAME_ARG,
)
from app.tools.delegate_constants import SUBAGENT_ACTION_INTEGRATION_APPLY, SUBAGENT_TOOL_NAME
from app.tools.plugin_workspace_constants import (
    PLUGIN_WORKSPACE_READONLY_ACTIONS,
    PLUGIN_WORKSPACE_TOOL_NAME,
)

BROWSER_TOOL = "browser"
TEXT_FILE_TOOL = "text_file"
MEMORY_TOOL = "memory"
TERMINAL_TOOL = "terminal"
CONVERSATION_TOOL = "conversation"
OFFICE_TOOL = "office"

MERGED_TOOL_NAMES = frozenset(
    {
        BROWSER_TOOL,
        TEXT_FILE_TOOL,
        MEMORY_TOOL,
        TERMINAL_TOOL,
        CONVERSATION_TOOL,
        OFFICE_TOOL,
    }
)

# 仅用于历史回放、未完成旧调用恢复和策略迁移；旧名不得重新 bind 给模型。
LEGACY_TOOL_IDENTITIES: dict[str, tuple[str, str]] = {
    "browser_open": (BROWSER_TOOL, "open"),
    "browser_navigate": (BROWSER_TOOL, "navigate"),
    "browser_click": (BROWSER_TOOL, "click"),
    "browser_type": (BROWSER_TOOL, "type"),
    "browser_get_text": (BROWSER_TOOL, "text"),
    "browser_execute_js": (BROWSER_TOOL, "js"),
    "browser_screenshot": (BROWSER_TOOL, "screenshot"),
    "browser_close": (BROWSER_TOOL, "close"),
    "file_create": (TEXT_FILE_TOOL, "create"),
    "file_modify": (TEXT_FILE_TOOL, "modify"),
    "read": (TEXT_FILE_TOOL, "read"),
    "grep": (TEXT_FILE_TOOL, "search"),
    "memory_read": (MEMORY_TOOL, "read"),
    "memory_search": (MEMORY_TOOL, "search"),
    "memory_get": (MEMORY_TOOL, "get"),
    "memory_append": (MEMORY_TOOL, "append"),
    "memory_update": (MEMORY_TOOL, "update"),
    "memory_forget": (MEMORY_TOOL, "forget"),
    "shell_execute": (TERMINAL_TOOL, "execute"),
    "shell_read": (TERMINAL_TOOL, "read"),
    "shell_wait": (TERMINAL_TOOL, "wait"),
    "shell_write": (TERMINAL_TOOL, "write"),
    "shell_kill": (TERMINAL_TOOL, "kill"),
    "conversation_search": (CONVERSATION_TOOL, "search"),
    "conversation_get": (CONVERSATION_TOOL, "get"),
    "conversation_status": (CONVERSATION_TOOL, "status"),
    "office_read": (OFFICE_TOOL, "read_content"),
    "office_docx": (OFFICE_TOOL, ""),
    "office_pptx": (OFFICE_TOOL, ""),
    "office_version": (OFFICE_TOOL, ""),
}

LEGACY_MERGED_TOOL_NAMES = frozenset(LEGACY_TOOL_IDENTITIES)

READONLY_ACTIONS: dict[str, frozenset[str]] = {
    BROWSER_TOOL: frozenset({"text", "screenshot", "tabs"}),
    TEXT_FILE_TOOL: frozenset({"read", "search"}),
    MEMORY_TOOL: frozenset({"read", "search", "get"}),
    TERMINAL_TOOL: frozenset({"read", "wait"}),
    CONVERSATION_TOOL: frozenset({"search", "get", "status"}),
    OFFICE_TOOL: frozenset({"read_content", "read_range", "inspect_layout", "list_versions"}),
    # cicd 不在 READONLY_TOOLS（Chat / researcher / 无人值守只读档看不到它），这里只供团队只读角色等
    # 按 action 收窄的场景使用。
    CICD_TOOL_NAME: CICD_READ_ACTIONS,
    # knowledge 同样不在 READONLY_TOOLS：只读面要开放时按动作级拆分，不整体并入。
    KNOWLEDGE_TOOL_NAME: KNOWLEDGE_READ_ACTIONS,
}

PARALLEL_SAFE_ACTIONS: dict[str, frozenset[str]] = {
    TEXT_FILE_TOOL: frozenset({"read", "search"}),
    MEMORY_TOOL: frozenset({"read", "search", "get"}),
    CONVERSATION_TOOL: frozenset({"search", "get", "status"}),
    OFFICE_TOOL: frozenset({"read_content", "read_range", "inspect_layout", "list_versions"}),
    # 只放开插件工作区的只读 action：多实例写前读可并行。`invoke_action` 仍串行——
    # 同实例 snapshot 必须按顺序演进，plugin_guard 的写前读 / applied / 写后读证据链
    # 也依赖这个顺序。
    PLUGIN_WORKSPACE_TOOL_NAME: PLUGIN_WORKSPACE_READONLY_ACTIONS,
    CICD_TOOL_NAME: CICD_READ_ACTIONS,
    KNOWLEDGE_TOOL_NAME: KNOWLEDGE_READ_ACTIONS,
}
MEMORY_WRITE_ACTIONS: frozenset[str] = frozenset({"append", "update", "forget"})
# 知识库需要逐次确认的写动作；create 不在此列（接入方案 §4.2）。
KNOWLEDGE_WRITE_ACTIONS: frozenset[str] = frozenset({ACTION_UPDATE, ACTION_RENAME})
# ---- 云盘写动作（0.4.5 十四 B）：与 update / rename 同一条单次确认通路，无人值守一律拒绝 ----
KNOWLEDGE_DRIVE_WRITE_ACTIONS: frozenset[str] = DRIVE_CLOUD_WRITE_ACTIONS
KNOWLEDGE_WRITE_ACTIONS = KNOWLEDGE_WRITE_ACTIONS | KNOWLEDGE_DRIVE_WRITE_ACTIONS
# ---- 云盘写动作 end ----


def _string_action(tool_input: Mapping[str, Any] | None) -> str:
    return str((tool_input or {}).get("action") or "").strip()


def is_knowledge_write(tool_name: str, tool_input: Mapping[str, Any] | None) -> bool:
    canonical_name, canonical_action = canonical_tool_identity(tool_name, tool_input)
    return canonical_name == KNOWLEDGE_TOOL_NAME and canonical_action in KNOWLEDGE_WRITE_ACTIONS


def deferred_target(tool_input: Mapping[str, Any] | None) -> tuple[str, dict[str, Any]] | None:
    """``call_deferred_tool`` 的参数里取出真实工具名与参数；取不出时返回 None。

    ``arguments`` 偶尔被模型写成 JSON 字符串，这里一并解开。
    """
    if not isinstance(tool_input, Mapping):
        return None
    name = str(tool_input.get(DEFERRED_NAME_ARG) or "").strip()
    if not name or name in DEFERRED_META_TOOL_NAMES:
        return None
    raw = tool_input.get(DEFERRED_ARGUMENTS_ARG)
    if isinstance(raw, str):
        try:
            raw = json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            return None
    if raw is None:
        raw = {}
    if not isinstance(raw, Mapping):
        return None
    return name, dict(raw)


def unwrap_deferred_call(tool_call: Mapping[str, Any]) -> dict[str, Any]:
    """把 ``call_deferred_tool`` 改写成对真实工具的调用（保留调用 id）；其他调用原样复制。

    参数不合法时保持原样，由 ``call_deferred_tool`` 本身返回用法说明。
    """
    call = dict(tool_call)
    if call.get("name") != CALL_DEFERRED_TOOL_NAME:
        return call
    target = deferred_target(call.get("args"))
    if target is None:
        return call
    call["name"], call["args"] = target
    call[DEFERRED_CALL_KEY] = True
    return call


def canonical_tool_identity(
    tool_name: str,
    tool_input: Mapping[str, Any] | None = None,
) -> tuple[str, str]:
    """返回 ``(领域工具名, action)``，兼容旧顶层工具名与延迟调用。"""
    if tool_name == CALL_DEFERRED_TOOL_NAME and (target := deferred_target(tool_input)) is not None:
        return canonical_tool_identity(*target)
    legacy = LEGACY_TOOL_IDENTITIES.get(tool_name)
    if legacy is None:
        return tool_name, _string_action(tool_input)
    canonical_name, fixed_action = legacy
    if fixed_action:
        return canonical_name, fixed_action

    old_action = _string_action(tool_input)
    if tool_name in {"office_docx", "office_pptx"}:
        return canonical_name, {
            "inspect": "inspect_layout",
            "create_blank": "create_blank",
            "apply_changes": "apply_changes",
        }.get(old_action, old_action)
    if tool_name == "office_version":
        return canonical_name, {
            "checkpoint": "checkpoint",
            "list": "list_versions",
            "restore": "restore_version",
        }.get(old_action, old_action)
    return canonical_name, old_action


def normalize_legacy_tool_call(tool_call: Mapping[str, Any]) -> dict[str, Any]:
    """把未完成的旧工具调用改写为新领域协议；新协议调用原样复制。"""
    normalized = dict(tool_call)
    name = str(normalized.get("name") or "")
    if name not in LEGACY_TOOL_IDENTITIES:
        return normalized
    raw_args = normalized.get("args")
    args = dict(raw_args) if isinstance(raw_args, Mapping) else {}
    canonical_name, action = canonical_tool_identity(name, args)
    args["action"] = action
    if name in {"office_docx", "office_pptx"}:
        kind = name.removeprefix("office_")
        if action == "inspect_layout":
            args = {"action": action, "path": args.get("path", ""), "kind": kind}
        elif action == "create_blank":
            args = {
                "action": action,
                "path": args.get("path", ""),
                "kind": kind,
                "action_name": args.get("action_name", ""),
                "title": args.get("title", ""),
            }
        elif action == "apply_changes":
            raw_change_set = args.get("change_set", args.get("change_set_json", {}))
            if isinstance(raw_change_set, str):
                try:
                    raw_change_set = json.loads(raw_change_set)
                except json.JSONDecodeError:
                    raw_change_set = {}
            args = {
                "action": action,
                "path": args.get("path", ""),
                "kind": kind,
                "action_name": args.get("action_name", ""),
                "change_set": raw_change_set,
            }
    elif name == "office_version":
        keep = {"action": action, "path": args.get("path", "")}
        if action in {"checkpoint", "restore_version"}:
            keep["action_name"] = args.get("action_name", "")
        if action == "restore_version":
            keep["version_id"] = args.get("version_id", "")
        args = keep
    normalized["name"] = canonical_name
    normalized["args"] = args
    return normalized


def is_readonly_tool_call(tool_name: str, tool_input: Mapping[str, Any] | None = None) -> bool:
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    return action in READONLY_ACTIONS.get(canonical_name, frozenset())


def is_parallel_safe_tool_call(
    tool_name: str,
    tool_input: Mapping[str, Any] | None = None,
) -> bool:
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    return action in PARALLEL_SAFE_ACTIONS.get(canonical_name, frozenset())


def is_browser_login_sharing_toggle(tool_name: str, tool_input: Mapping[str, Any] | None = None) -> bool:
    """agent 请求切换「浏览器登录态共享」：改变用户 Cookie 是否对 agent 可见，必须确认。"""
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    return canonical_name == BROWSER_TOOL and action == "set_login_sharing"


def is_integration_commit(tool_name: str, tool_input: Mapping[str, Any] | None = None) -> bool:
    """主 Agent 要把集成分支直接提交到用户当前分支（方案 §2.4.3）：改用户的分支历史，必须确认。"""
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    return (
        canonical_name == SUBAGENT_TOOL_NAME
        and action == SUBAGENT_ACTION_INTEGRATION_APPLY
        # 宁可多问：模型传了字符串 "false" 也按要提交处理。
        and bool((tool_input or {}).get("commit"))
    )


def is_text_file_write(tool_name: str, tool_input: Mapping[str, Any] | None = None) -> bool:
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    return canonical_name == TEXT_FILE_TOOL and action in {"create", "modify"}


def is_terminal_execute(tool_name: str, tool_input: Mapping[str, Any] | None = None) -> bool:
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    return canonical_name == TERMINAL_TOOL and action == "execute"


def is_office_write(tool_name: str, tool_input: Mapping[str, Any] | None = None) -> bool:
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    return canonical_name == OFFICE_TOOL and action in {
        "create_blank",
        "apply_changes",
        "checkpoint",
        "restore_version",
    }


def tool_matches_allowlist(
    tool_name: str,
    tool_input: Mapping[str, Any] | None,
    allowed_names: list[str] | frozenset[str],
) -> bool:
    """兼容旧 Skill/无人值守配置中的细粒度工具名。"""
    if tool_name in allowed_names or matches_mcp_allowlist(tool_name, allowed_names):
        return True
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    for allowed_name in allowed_names:
        if allowed_name in MERGED_TOOL_NAMES and allowed_name == canonical_name:
            return True
        allowed_identity = canonical_tool_identity(allowed_name, {})
        if allowed_identity == (canonical_name, action):
            return True
        if canonical_name != OFFICE_TOOL:
            continue
        kind = str((tool_input or {}).get("kind") or "")
        if allowed_name == f"office_{kind}" and action in {
            "inspect_layout",
            "create_blank",
            "apply_changes",
        }:
            return True
        if allowed_name == "office_read" and action in {"read_content", "read_range"}:
            return True
        if allowed_name == "office_version" and action in {
            "checkpoint",
            "list_versions",
            "restore_version",
        }:
            return True
    return False


def render_tool_allowlist_name(name: str) -> str:
    """把持久化的旧工具名渲染成模型当前能调用的新协议。"""
    if name in {"office_docx", "office_pptx"}:
        return f"office(kind='{name.removeprefix('office_')}')"
    # 这个名字没有单一 action（见 tool_matches_allowlist 的 office_version 分支），
    # 落到下面的通用分支会渲染成裸 `office`——那是"整个 office 都给你"，比它实际
    # 授予的三个版本动作宽得多。
    if name == "office_version":
        return "office(action='checkpoint' | 'list_versions' | 'restore_version')"
    canonical_name, action = canonical_tool_identity(name, {})
    if canonical_name == name:
        return name
    return f"{canonical_name}(action='{action}')" if action else canonical_name
