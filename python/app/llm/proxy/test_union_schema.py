"""根联合工具 schema 出站时把分支字段提到顶层（``union_schema.lift_union_fields``）。

11-13 现场：根上只有 ``oneOf`` + 空 ``properties`` 时，glm-5.3-flashx 只看顶层，连发 ``terminal({})``。
用户定（0.4.5）：顶层要能看出 ``action`` 必填、各分支还要哪些字段；Anthropic 路径展平结果不能变差。
"""

from __future__ import annotations

import copy
from typing import Any

import pytest

from app.llm.proxy.required_tool_args import ACTION_FIELD, json_schema_required_args, resolve_local_ref
from app.llm.proxy.tool_schema import normalize_and_validate_tools, normalize_tool_input_schema
from app.llm.proxy.union_schema import (
    REQUIRED_SUMMARY_BRANCH,
    REQUIRED_SUMMARY_NONE,
    lift_union_fields,
)
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.tools import BaseTool
from app.tools.browser_tool import browser
from app.tools.conversation_tools import conversation
from app.tools.file_ops import text_file
from app.tools.memory_tools import memory
from app.tools.office_tool import office
from app.tools.shell_tool import terminal

UNION_TOOLS: tuple[BaseTool, ...] = (browser, conversation, memory, office, terminal, text_file)
TERMINAL_ACTIONS = ["execute", "kill", "read", "wait", "write"]
ANNOTATION_KEYS = frozenset({"title", "description", "default", "examples"})


def _parameters(tool: BaseTool) -> dict[str, Any]:
    return normalize_and_validate_tools([convert_to_tool_schema(tool)])[0]["function"]["parameters"]


def _shape(schema: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in schema.items() if key not in ANNOTATION_KEYS}


def _literals(schema: dict[str, Any]) -> set[str]:
    values = set(schema.get("enum") or [])
    if "const" in schema:
        values.add(schema["const"])
    return values


def _union(branches: list[dict[str, Any]], **root: Any) -> dict[str, Any]:
    return {"discriminator": {"propertyName": ACTION_FIELD}, "oneOf": branches, **root}


def _branch(action: str, required: list[str], **fields: dict[str, Any]) -> dict[str, Any]:
    properties = {ACTION_FIELD: {"const": action, "title": "Action", "type": "string"}, **fields}
    return {"type": "object", "properties": properties, "required": [ACTION_FIELD, *required]}


def test_terminal_top_level_shows_action_and_branch_fields() -> None:
    parameters = _parameters(terminal)

    assert parameters["required"] == [ACTION_FIELD]
    assert parameters["properties"][ACTION_FIELD] == {"type": "string", "enum": TERMINAL_ACTIONS}
    assert {"command", "script_path", "shell_id", "pattern", "input"} <= set(parameters["properties"])
    description = parameters["description"]
    assert REQUIRED_SUMMARY_BRANCH.format(label="execute", fields="action_name") in description
    assert REQUIRED_SUMMARY_BRANCH.format(label="wait", fields="shell_id") in description


def test_terminal_branches_and_discriminator_are_kept() -> None:
    raw = convert_to_tool_schema(terminal)
    before = copy.deepcopy(raw["function"]["parameters"])

    parameters = normalize_tool_input_schema(raw)["function"]["parameters"]

    assert parameters["oneOf"] == before["oneOf"]
    # 只去掉悬空的 mapping（$defs 已被 langchain 删掉），propertyName 原样保留。
    assert parameters["discriminator"] == {
        key: value for key, value in before["discriminator"].items() if key != "mapping"
    }


@pytest.mark.parametrize("tool", UNION_TOOLS, ids=lambda tool: tool.name)
def test_union_tools_require_action_at_top_level(tool: BaseTool) -> None:
    parameters = _parameters(tool)

    assert parameters["required"][0] == ACTION_FIELD
    assert set(parameters["properties"][ACTION_FIELD]["enum"]) == {
        branch["properties"][ACTION_FIELD]["const"] for branch in parameters["oneOf"]
    }
    assert json_schema_required_args(parameters).key == (ACTION_FIELD,)


@pytest.mark.parametrize("tool", UNION_TOOLS, ids=lambda tool: tool.name)
def test_lifted_fields_come_from_branches(tool: BaseTool) -> None:
    """Anthropic 路径（model-hub）按分支合并字段、取共同必填；顶层只能有分支里的字段，必填不能超出交集。"""
    parameters = _parameters(tool)
    branches = [resolve_local_ref(parameters, branch) for branch in parameters["oneOf"]]
    common = set.intersection(*(set(branch.get("required", [])) for branch in branches))
    branch_fields = set().union(*(set(branch["properties"]) for branch in branches))

    assert set(parameters["required"]) <= common
    assert set(parameters["properties"]) <= branch_fields
    for field, lifted in parameters["properties"].items():
        schemas = [branch["properties"][field] for branch in branches if field in branch["properties"]]
        if "enum" in lifted and all(_literals(schema) for schema in schemas):
            assert set(lifted["enum"]) >= set().union(*(_literals(schema) for schema in schemas))


def test_real_tools_widen_nullable_and_bounds() -> None:
    """text_file 的 path（read 可空、其余必为字符串）、limit（下限 0 / 1）都要提到顶层。"""
    properties = _parameters(text_file)["properties"]

    assert _shape(properties["path"]) == {"anyOf": [{"type": "string"}, {"type": "null"}]}
    assert _shape(properties["limit"]) == {"type": "integer", "minimum": 0}


def test_terminal_timeout_int_and_nullable_int_is_not_lifted() -> None:
    """terminal.timeout：execute 是 ``integer``、wait 是 ``integer | null``。

    model-hub（生产 f18bf28）分支合并时把它合成 ``anyOf`` 并集，再拿根上的同名字段严格比对；根上若放了
    ``integer | null``，Anthropic 模型调 terminal 会 400（conflicting schemas for property 'timeout'）。
    """
    parameters = _parameters(terminal)

    assert "timeout" not in parameters["properties"]
    assert {"command", "action_name"} <= set(parameters["properties"])


def test_string_or_array_field_is_not_lifted() -> None:
    """conversation.thread_id：status 可传字符串或数组，其余只传字符串，合不成一份。"""
    parameters = _parameters(conversation)

    assert "thread_id" not in parameters["properties"]
    assert "thread_id" in parameters["description"]


def test_nullable_and_plain_string_merge_to_nullable() -> None:
    nullable = {"anyOf": [{"type": "string"}, {"type": "null"}], "default": None}
    parameters = _union([_branch("a", [], s={"type": "string", "default": "x"}), _branch("b", [], s=nullable)])

    lift_union_fields(parameters)

    assert parameters["properties"]["s"] == {"anyOf": [{"type": "string"}, {"type": "null"}]}


@pytest.mark.parametrize("base_type", ["integer", "number", "boolean", "array", "object"])
def test_nullable_and_plain_non_string_are_not_lifted(base_type: str) -> None:
    """只有 ``string | null`` 能和 ``string`` 合并；其他类型 model-hub 严格合并不认，提上去会 400。"""
    nullable = {"anyOf": [{"type": base_type}, {"type": "null"}], "default": None}
    parameters = _union([_branch("a", [], n={"type": base_type}), _branch("b", [], n=nullable)])

    lift_union_fields(parameters)

    assert "n" not in parameters["properties"]
    assert parameters["properties"][ACTION_FIELD]["enum"] == ["a", "b"]


def test_bounds_widen_and_one_sided_bounds_drop() -> None:
    parameters = _union(
        [
            _branch("a", [], n={"type": "integer", "minimum": 1, "maximum": 5}),
            _branch("b", [], n={"type": "integer", "minimum": 0, "maximum": 9, "maxLength": 3}),
        ]
    )

    lift_union_fields(parameters)

    assert parameters["properties"]["n"] == {"type": "integer", "minimum": 0, "maximum": 9}


def test_conflicting_field_is_not_lifted() -> None:
    parameters = _union(
        [
            _branch("execute", [], timeout={"type": "integer", "default": 60}),
            _branch("wait", [], timeout={"type": "string"}),
        ]
    )

    lift_union_fields(parameters)

    assert "timeout" not in parameters["properties"]
    assert parameters["properties"][ACTION_FIELD]["enum"] == ["execute", "wait"]


def test_differing_defaults_are_dropped_and_same_defaults_kept() -> None:
    parameters = _union(
        [
            _branch("a", [], mode={"type": "string", "default": "x"}, label={"type": "string", "default": ""}),
            _branch("b", [], mode={"type": "string", "default": "y"}, label={"type": "string", "default": ""}),
        ]
    )

    lift_union_fields(parameters)

    assert parameters["properties"]["mode"] == {"type": "string"}
    assert parameters["properties"]["label"] == {"type": "string", "default": ""}


def test_ref_branches_are_resolved() -> None:
    parameters = _union(
        [{"$ref": "#/$defs/Read"}, {"$ref": "#/$defs/Write"}],
        **{
            "$defs": {
                "Read": _branch("read", ["path"], path={"type": "string"}),
                "Write": _branch("write", ["path", "text"], path={"type": "string"}, text={"type": "string"}),
            }
        },
    )

    lift_union_fields(parameters)

    assert set(parameters["properties"]) == {ACTION_FIELD, "path", "text"}
    assert parameters["required"] == [ACTION_FIELD, "path"]
    assert parameters["description"] == "Required fields by action: read: path; write: path, text."


def test_summary_is_skipped_when_branches_only_need_action() -> None:
    parameters = _union([_branch("list", []), _branch("clear", [])])

    lift_union_fields(parameters)

    assert "description" not in parameters


def test_branch_with_only_action_shows_none_in_summary() -> None:
    parameters = _union([_branch("read", ["path"], path={"type": "string"}), _branch("list", [])])

    lift_union_fields(parameters)

    assert REQUIRED_SUMMARY_BRANCH.format(label="list", fields=REQUIRED_SUMMARY_NONE) in parameters["description"]


def test_existing_root_fields_win() -> None:
    root_action = {"type": "string", "description": "pick one"}
    parameters = _union(
        [_branch("read", ["path"], path={"type": "string"}), _branch("list", [])],
        properties={ACTION_FIELD: root_action},
        required=[ACTION_FIELD],
        description="Own text.",
    )

    lift_union_fields(parameters)

    assert parameters["properties"][ACTION_FIELD] == root_action
    assert parameters["required"] == [ACTION_FIELD]
    assert parameters["description"] == "Own text."


def test_branches_without_properties_only_get_empty_root() -> None:
    parameters = {"type": "object", "oneOf": [{"required": [ACTION_FIELD]}]}

    normalized = normalize_tool_input_schema({"type": "function", "function": {"name": "t", "parameters": parameters}})

    assert normalized["function"]["parameters"]["properties"] == {}
    assert "required" not in normalized["function"]["parameters"]


def test_normalize_is_idempotent() -> None:
    once = normalize_tool_input_schema(convert_to_tool_schema(terminal))

    assert normalize_tool_input_schema(once) == once


def test_plain_schema_is_untouched() -> None:
    parameters = {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}
    before = copy.deepcopy(parameters)

    lift_union_fields(parameters)

    assert parameters == before
