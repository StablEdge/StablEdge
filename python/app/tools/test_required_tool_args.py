"""``required_tool_args``：「参数不完整」统一判定的口径，以及登记表与真实工具 schema 一致。"""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.agent.services.tool_protocol import LEGACY_MERGED_TOOL_NAMES
from app.api.agent.deps import _get_base_tools
from app.llm.proxy.required_tool_args import (
    ACTION_FIELD,
    INPUT_WRAPPER_KEY,
    TOOL_REQUIRED_ARG_FIELDS,
    RequiredArgs,
    effective_args,
    json_schema_required_args,
    json_schema_required_fields,
    missing_required_args,
    required_fields_by_tool,
)
from app.llm.proxy.tool_call_guard import CRITICAL_TOOL_REQUIRED_FIELDS
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.tools import BaseTool
from app.tools.tool_errors import TOOLS_REQUIRING_ARGS

_LIVE_TOOLS = sorted(name for name in TOOL_REQUIRED_ARG_FIELDS if name not in LEGACY_MERGED_TOOL_NAMES)
#: 维护者点名「至少这些」要从 schema 自动推出 action 的工具。
_UNION_TOOLS = ("terminal", "text_file", "browser", "conversation", "memory")
_UNION_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {},
    "discriminator": {"propertyName": "action"},
    "oneOf": [{"$ref": "#/$defs/Read"}, {"$ref": "#/$defs/Write"}],
    "$defs": {
        "Read": {"type": "object", "properties": {"action": {}, "path": {}}, "required": ["action", "path"]},
        "Write": {"type": "object", "properties": {"action": {}, "path": {}, "text": {}}, "required": ["path", "text"]},
    },
}
_UNION_KEYS = ("oneOf", "anyOf")
_REF_PREFIX = "#/$defs/"


def _registered() -> dict[str, BaseTool]:
    return {tool.name: tool for tool in _get_base_tools()}


def _resolve(node: dict[str, Any], root: dict[str, Any]) -> dict[str, Any]:
    ref = node.get("$ref")
    if isinstance(ref, str) and ref.startswith(_REF_PREFIX):
        return root.get("$defs", {}).get(ref[len(_REF_PREFIX) :], {})
    return node


def _branch_required(parameters: dict[str, Any]) -> list[set[str]]:
    """每个参数分支（判别联合的各 action；平铺工具只有一支）各自的必填字段。"""
    for key in _UNION_KEYS:
        branches = parameters.get(key)
        if branches:
            return [set(_resolve(branch, parameters).get("required") or []) for branch in branches]
    return [set(parameters.get("required") or [])]


def test_old_names_point_at_the_single_source() -> None:
    assert CRITICAL_TOOL_REQUIRED_FIELDS is TOOL_REQUIRED_ARG_FIELDS
    assert frozenset(TOOL_REQUIRED_ARG_FIELDS) == TOOLS_REQUIRING_ARGS


@pytest.mark.parametrize("name", _LIVE_TOOLS)
def test_registered_fields_are_required_by_every_branch_of_the_real_schema(name: str) -> None:
    """登记的字段必须是真实 schema 每个分支都必填的——多登记一个就会把合法调用误判为不完整。"""
    tool = _registered().get(name)
    assert tool is not None, f"{name} 已不是注册工具，请从 TOOL_REQUIRED_ARG_FIELDS 移除"
    parameters = convert_to_tool_schema(tool)["function"]["parameters"]
    for required in _branch_required(parameters):
        assert set(TOOL_REQUIRED_ARG_FIELDS[name]) <= required, (name, sorted(required))


@pytest.mark.parametrize(
    ("args", "expected"),
    [
        ({}, ("action",)),
        (None, ("action",)),
        ("{}", ("action",)),
        ({"command": "git status"}, ("action",)),
        ({"action": "execute"}, ()),
        ({INPUT_WRAPPER_KEY: json.dumps({"action": "read"})}, ()),
        ({INPUT_WRAPPER_KEY: {"action": "read"}}, ()),
        ({INPUT_WRAPPER_KEY: "not json"}, ("action",)),
        ({INPUT_WRAPPER_KEY: "{}"}, ("action",)),
        ({INPUT_WRAPPER_KEY: json.dumps({"action": "read"}), "extra": 1}, ("action",)),
    ],
    ids=[
        "empty",
        "none",
        "non_mapping",
        "missing_action",
        "complete",
        "wrapped_json",
        "wrapped_object",
        "wrapped_garbage",
        "wrapped_empty",
        "wrapper_with_siblings",
    ],
)
def test_terminal_missing_fields(args: object, expected: tuple[str, ...]) -> None:
    assert missing_required_args("terminal", args) == expected


def test_flat_and_legacy_tools_report_every_missing_field_in_order() -> None:
    assert missing_required_args("pdf_read", {}) == ("path",)
    assert missing_required_args("view_image", {"path": "a.png"}) == ("paths",)
    assert missing_required_args("file_modify", {"path": "a"}) == ("old_text", "new_text")


def test_tools_without_schema_or_registration_are_not_judged() -> None:
    assert missing_required_args("browser_close", {}) == ()
    assert missing_required_args("", {}) == ()


# ---- 从 schema 自动推导 ----


def test_union_schema_yields_discriminator_and_fields_common_to_every_branch() -> None:
    assert json_schema_required_args(_UNION_SCHEMA) == RequiredArgs(fields=("action", "path"), key=("action",))
    assert json_schema_required_fields(_UNION_SCHEMA) == ("action", "path")


def test_flat_any_of_and_malformed_schemas() -> None:
    assert json_schema_required_fields({"type": "object", "required": ["q"]}) == ("q",)
    any_of = {"anyOf": [{"required": ["a", "b"]}, {"required": ["b"]}]}
    assert json_schema_required_args(any_of) == RequiredArgs(fields=("b",), key=("b",))
    assert json_schema_required_fields({"type": "object", "properties": {}}) == ()
    assert json_schema_required_fields(None) == ()
    assert json_schema_required_fields({"oneOf": [{"$ref": "#/$defs/Missing"}]}) == ()


def test_self_referencing_ref_terminates() -> None:
    looped = {"oneOf": [{"$ref": "#/$defs/A"}], "$defs": {"A": {"$ref": "#/$defs/A"}}}
    assert json_schema_required_fields(looped) == ()


def test_required_fields_by_tool_reads_openai_and_anthropic_shapes() -> None:
    tools = [
        {"type": "function", "function": {"name": "union_tool", "parameters": _UNION_SCHEMA}},
        {"name": "flat_tool", "input_schema": {"type": "object", "required": ["q"]}},
        {"type": "function", "function": {"name": "optional_tool", "parameters": {"type": "object"}}},
        "not a tool",
        {"type": "function", "function": {"parameters": _UNION_SCHEMA}},
    ]
    assert required_fields_by_tool(tools) == {
        "union_tool": RequiredArgs(fields=("action", "path"), key=("action",)),
        "flat_tool": RequiredArgs(fields=("q",)),
    }
    assert required_fields_by_tool(None) == {}


def test_empty_args_miss_every_derived_field_but_given_args_only_the_key() -> None:
    """空参数缺全部推导字段；给了参数只看判别字段，少写普通字段交给 schema 校验。"""
    derived = required_fields_by_tool(
        [
            {"type": "function", "function": {"name": "union_tool", "parameters": _UNION_SCHEMA}},
            {"type": "function", "function": {"name": "flat_tool", "parameters": {"required": ["q"]}}},
        ]
    )
    assert missing_required_args("union_tool", {}, derived) == ("action", "path")
    assert missing_required_args("union_tool", {"path": "a"}, derived) == ("action",)
    assert missing_required_args("union_tool", {"action": "read"}, derived) == ()
    assert missing_required_args("flat_tool", {}, derived) == ("q",)
    assert missing_required_args("flat_tool", {"other": 1}, derived) == ()


def test_fallback_fields_always_count_and_merge_with_derived() -> None:
    derived = {"terminal": RequiredArgs(fields=(ACTION_FIELD,), key=(ACTION_FIELD,))}
    assert missing_required_args("terminal", {}, derived) == (ACTION_FIELD,)
    assert missing_required_args("pdf_read", {"pages": "1"}, derived) == ("path",)
    assert missing_required_args("file_modify", {"path": "a"}) == ("old_text", "new_text")


def test_real_bound_tools_derive_action_for_union_tools() -> None:
    """不靠手写清单：真实工具发往上游的 schema 自己就能推出判别联合工具的 ``action``。"""
    derived = required_fields_by_tool([convert_to_tool_schema(tool) for tool in _get_base_tools()])
    for name in _UNION_TOOLS:
        assert ACTION_FIELD in derived[name].key, (name, derived.get(name))


@pytest.mark.parametrize("name", _LIVE_TOOLS)
def test_derivation_covers_every_fallback_entry(name: str) -> None:
    """兜底登记的字段都能从真实 schema 推出来；将来删掉兜底也不会漏。"""
    tool = _registered()[name]
    derived = json_schema_required_fields(convert_to_tool_schema(tool)["function"]["parameters"])
    assert set(TOOL_REQUIRED_ARG_FIELDS[name]) <= set(derived), (name, derived)


def test_effective_args_unwraps_only_a_lone_non_empty_object() -> None:
    assert effective_args({INPUT_WRAPPER_KEY: '{"action": "read"}'}) == {ACTION_FIELD: "read"}
    assert effective_args({INPUT_WRAPPER_KEY: "[]"}) == {INPUT_WRAPPER_KEY: "[]"}
    assert effective_args([1, 2]) == {}
