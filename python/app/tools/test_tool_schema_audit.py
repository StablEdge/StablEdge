"""审计所有注册工具实际发送给模型的 OpenAI tool schema。"""

from __future__ import annotations

import json
from typing import Any

from app.agent.services.mode_policy import MODE_CHAT, filter_tools_by_mode, filter_tools_by_vision
from app.agent.services.tool_protocol import LEGACY_MERGED_TOOL_NAMES
from app.agent.subagents import create_default_registry
from app.api.agent.deps import _get_base_tools, _get_operator_tools, _get_research_tools
from app.llm.proxy.tool_schema import normalize_and_validate_tools
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.tools import BaseTool
from app.skills.registry import get_shared_registry
from app.tools.delegate import create_subagent_tool
from app.tools.skill_tool import create_skill_tool

FORBIDDEN_SCHEMA_FIELDS = frozenset({"config", "callbacks", "metadata", "run_id"})
FORBIDDEN_SCHEMA_TOKENS = ("RunnableConfig",)
EXPECTED_DOMAIN_ACTIONS = {
    "browser": {
        "open",
        "navigate",
        "click",
        "type",
        "press_key",
        "scroll",
        "text",
        "js",
        "screenshot",
        "tabs",
        "switch_tab",
        "close_tab",
        "close",
        "set_login_sharing",
        "login",
        "fill_generated_password",
    },
    "text_file": {"read", "search", "create", "modify"},
    "memory": {"read", "search", "get", "append", "update", "forget"},
    "terminal": {"execute", "wait", "read", "write", "kill"},
    "conversation": {"search", "get", "status", "send", "reply", "create"},
    "office": {
        "read_content",
        "read_range",
        "inspect_layout",
        "create_blank",
        "apply_changes",
        "checkpoint",
        "list_versions",
        "restore_version",
    },
    "rule_proposal": {"propose", "revert"},
}


def _all_registered_tools() -> list[BaseTool]:
    """复现 deps 中主图编译前的完整工具集合，不发起任何模型请求。"""
    base_tools = _get_base_tools()
    skill_registry = get_shared_registry()
    subagent_registry = create_default_registry(
        _get_research_tools(base_tools),
        _get_operator_tools(base_tools),
    )
    return [
        *base_tools,
        create_subagent_tool(object(), subagent_registry, base_tools, skill_registry),
        create_skill_tool(skill_registry),
    ]


def _forbidden_field_paths(value: Any, path: str = "$") -> list[str]:
    offenders: list[str] = []
    if isinstance(value, dict):
        for key, child in value.items():
            child_path = f"{path}.{key}"
            if key in FORBIDDEN_SCHEMA_FIELDS:
                offenders.append(child_path)
            offenders.extend(_forbidden_field_paths(child, child_path))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            offenders.extend(_forbidden_field_paths(child, f"{path}[{index}]"))
    return offenders


def test_registered_tool_schemas_do_not_expose_runtime_internals() -> None:
    offenders: list[str] = []
    for tool in _all_registered_tools():
        wire_schema = convert_to_tool_schema(tool)
        for path in _forbidden_field_paths(wire_schema):
            offenders.append(f"{tool.name}: forbidden field {path}")
        serialized = json.dumps(wire_schema, ensure_ascii=False, sort_keys=True)
        for token in FORBIDDEN_SCHEMA_TOKENS:
            if token in serialized:
                offenders.append(f"{tool.name}: forbidden token {token}")

    assert not offenders, "工具 schema 泄漏了仅供运行时注入的内部参数：\n" + "\n".join(offenders)


def test_all_registered_tool_schemas_pass_outbound_validation() -> None:
    normalized = normalize_and_validate_tools([convert_to_tool_schema(tool) for tool in _all_registered_tools()])
    assert all(item["function"]["parameters"]["type"] == "object" for item in normalized)
    assert all(isinstance(item["function"]["parameters"]["properties"], dict) for item in normalized)


def test_model_registry_contains_expected_consolidated_domain_tools() -> None:
    tools = _all_registered_tools()
    names = [tool.name for tool in tools]
    assert not (set(names) & LEGACY_MERGED_TOOL_NAMES)
    assert names.count("creative_image") == 1
    assert names.count("list_image_model_capabilities") == 1
    assert names.count("get_image_model_capability_detail") == 1
    for name in EXPECTED_DOMAIN_ACTIONS:
        assert names.count(name) == 1


def test_plugin_studio_setting_controls_model_tool_surface() -> None:
    disabled = filter_tools_by_mode(_all_registered_tools(), "agent")
    enabled = filter_tools_by_mode(
        _all_registered_tools(),
        "agent",
        plugin_studio_enabled=True,
    )
    # 含 question_ask / question_list / question_resolve：完整注册集合，按轮 question_scope 再过滤。
    # mcpcli 新增 mcp_install（0f96641b4）、cli_install（03e3a363d）；0.4.5 新增 sleep（定时唤醒）、
    # transcribe_media（音视频转写）；046 主题新增 theme_inspect_current / theme_pack / theme_open_preview
    assert len(disabled) == 41
    assert "plugin_pack" not in {tool.name for tool in disabled}
    assert len(enabled) == 42
    assert "plugin_pack" in {tool.name for tool in enabled}
    assert not ({tool.name for tool in enabled} & LEGACY_MERGED_TOOL_NAMES)


def test_creative_image_is_agent_only() -> None:
    chat = filter_tools_by_mode(_all_registered_tools(), MODE_CHAT)
    chat_names = {tool.name for tool in chat}
    assert "creative_image" not in chat_names
    assert "list_image_model_capabilities" not in chat_names
    assert "get_image_model_capability_detail" not in chat_names


def test_vision_capability_selects_exactly_one_image_tool_family() -> None:
    """注册表同时含 view_image 与 analyze_image(s)；bind 前按模型能力只留一侧。"""
    agent_tools = filter_tools_by_mode(_all_registered_tools(), "agent")
    registered = {tool.name for tool in agent_tools}
    assert {"view_image", "analyze_image", "analyze_images"} <= registered

    multimodal = {tool.name for tool in filter_tools_by_vision(agent_tools, supports_multimodal=True)}
    assert "view_image" in multimodal
    assert not ({"analyze_image", "analyze_images"} & multimodal)

    text_only = {tool.name for tool in filter_tools_by_vision(agent_tools, supports_multimodal=False)}
    assert "view_image" not in text_only
    assert {"analyze_image", "analyze_images"} <= text_only


def test_domain_tools_are_top_level_discriminated_unions() -> None:
    by_name = {tool.name: tool for tool in _all_registered_tools()}
    for name, expected_actions in EXPECTED_DOMAIN_ACTIONS.items():
        parameters = normalize_and_validate_tools([convert_to_tool_schema(by_name[name])])[0]["function"]["parameters"]
        assert parameters["type"] == "object"
        assert parameters.get("discriminator", {}).get("propertyName") == "action", name
        branches = parameters.get("oneOf")
        assert isinstance(branches, list), f"{name} action 联合不在参数顶层"
        actual_actions: set[str] = set()
        for branch in branches:
            properties = branch.get("properties", {})
            action = properties.get("action", {}).get("const")
            assert action, f"{name} 存在无 action const 的分支"
            assert branch.get("additionalProperties") is False, f"{name}.{action} 允许无关字段"
            assert "action" in branch.get("required", []), f"{name}.{action} 未要求 action"
            actual_actions.add(action)
        assert actual_actions == expected_actions


def _wire_actions(tool: BaseTool) -> set[str]:
    parameters = convert_to_tool_schema(tool)["function"]["parameters"]
    return {branch["properties"]["action"]["const"] for branch in parameters.get("oneOf", [])}


def test_restricted_surfaces_do_not_reexpose_write_actions() -> None:
    base_tools = _get_base_tools()
    chat = {tool.name: tool for tool in filter_tools_by_mode(base_tools, MODE_CHAT)}
    assert _wire_actions(chat["text_file"]) == {"read", "search"}
    assert _wire_actions(chat["memory"]) == {"read", "search", "get"}
    assert _wire_actions(chat["office"]) == {
        "read_content",
        "read_range",
        "inspect_layout",
        "list_versions",
    }

    researcher = {tool.name: tool for tool in _get_research_tools(base_tools)}
    assert _wire_actions(researcher["text_file"]) == {"read", "search"}
    assert _wire_actions(researcher["memory"]) == {"read", "search", "get"}
    assert _wire_actions(researcher["browser"]) == EXPECTED_DOMAIN_ACTIONS["browser"]
    assert "rule_proposal" not in researcher

    operator = {tool.name: tool for tool in _get_operator_tools(base_tools)}
    assert _wire_actions(operator["terminal"]) == {"execute"}
    assert _wire_actions(operator["text_file"]) == EXPECTED_DOMAIN_ACTIONS["text_file"]
    assert "rule_proposal" not in operator
