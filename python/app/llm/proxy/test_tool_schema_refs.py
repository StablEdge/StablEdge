"""出站工具 schema 不留悬空的本地引用（``tool_schema.drop_dangling_refs``）。

现场：langchain ``convert_to_openai_tool`` 展开 ``$ref`` 后删掉了 ``$defs``，但 pydantic 判别联合的
``discriminator.mapping``（``#/$defs/BrowserOpenAction`` 等）还在，browser、terminal 发出去的 schema 里就有
指向不存在定义的引用。
"""

from __future__ import annotations

import copy
from typing import Any

import pytest

from app.api.agent.deps import _get_base_tools
from app.llm.proxy.required_tool_args import ACTION_FIELD
from app.llm.proxy.tool_schema import drop_dangling_refs, normalize_and_validate_tools, normalize_tool_input_schema
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.tools import BaseTool
from app.tools.browser_tool import browser
from app.tools.conversation_tools import conversation
from app.tools.file_ops import text_file
from app.tools.memory_tools import memory
from app.tools.office_tool import office
from app.tools.shell_tool import terminal

REF = "$ref"
DISCRIMINATOR = "discriminator"
MAPPING = "mapping"
LOCAL_PREFIX = "#"
SEPARATOR = "/"
#: 必须覆盖的判别联合工具（与 test_union_schema.UNION_TOOLS 同一批）。
UNION_TOOLS: tuple[BaseTool, ...] = (browser, conversation, memory, office, terminal, text_file)
#: 现场导出里确认带悬空 mapping 的工具。
KNOWN_DANGLING_TOOLS: tuple[BaseTool, ...] = (browser, terminal)


def _all_tools() -> list[BaseTool]:
    tools = {tool.name: tool for tool in _get_base_tools()}
    for tool in UNION_TOOLS:
        tools.setdefault(tool.name, tool)
    return list(tools.values())


def _resolves(root: dict[str, Any], ref: str) -> bool:
    node: Any = root
    for token in ref.removeprefix(LOCAL_PREFIX).strip(SEPARATOR).split(SEPARATOR):
        if not token:
            continue
        token = token.replace("~1", "/").replace("~0", "~")
        if isinstance(node, dict) and token in node:
            node = node[token]
        elif isinstance(node, list) and token.isdigit() and int(token) < len(node):
            node = node[int(token)]
        else:
            return False
    return True


def _dangling(root: dict[str, Any], node: Any = None, path: str = "$") -> list[str]:
    """独立于实现的检查：所有 ``$ref`` 与 ``discriminator.mapping`` 的本地引用都要能解析。"""
    node = root if node is None else node
    found: list[str] = []
    if isinstance(node, list):
        for index, item in enumerate(node):
            found += _dangling(root, item, f"{path}[{index}]")
        return found
    if not isinstance(node, dict):
        return found
    refs: list[tuple[str, Any]] = [(f"{path}.{REF}", node.get(REF))]
    discriminator = node.get(DISCRIMINATOR)
    if isinstance(discriminator, dict) and isinstance(discriminator.get(MAPPING), dict):
        refs += [(f"{path}.{DISCRIMINATOR}.{MAPPING}.{key}", value) for key, value in discriminator[MAPPING].items()]
    for ref_path, ref in refs:
        if isinstance(ref, str) and ref.startswith(LOCAL_PREFIX) and not _resolves(root, ref):
            found.append(f"{ref_path}={ref}")
    for key, value in node.items():
        if key not in {"const", "enum", "default", "examples"}:
            found += _dangling(root, value, f"{path}.{key}")
    return found


def _branch(action: str) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {ACTION_FIELD: {"const": action, "type": "string"}, "path": {"type": "string"}},
        "required": [ACTION_FIELD],
    }


def _dangling_union() -> dict[str, Any]:
    return {
        "type": "object",
        "description": "Pick an action.",
        "discriminator": {
            "propertyName": ACTION_FIELD,
            MAPPING: {"read": "#/$defs/ReadAction", "write": "#/$defs/WriteAction"},
        },
        "oneOf": [_branch("read"), _branch("write")],
        "properties": {ACTION_FIELD: {"type": "string", "enum": ["read", "write"]}},
        "required": [ACTION_FIELD],
    }


def test_dangling_mapping_is_removed_and_property_name_kept() -> None:
    parameters = _dangling_union()
    expected = copy.deepcopy(parameters)
    del expected[DISCRIMINATOR][MAPPING]

    drop_dangling_refs(parameters)

    assert parameters == expected
    assert parameters[DISCRIMINATOR] == {"propertyName": ACTION_FIELD}
    assert _dangling(parameters) == []


def test_partially_dangling_mapping_is_removed_whole() -> None:
    parameters = _dangling_union()
    parameters["$defs"] = {"ReadAction": _branch("read")}

    drop_dangling_refs(parameters)

    assert MAPPING not in parameters[DISCRIMINATOR]
    assert parameters["$defs"] == {"ReadAction": _branch("read")}


def test_dangling_ref_is_removed_and_siblings_kept() -> None:
    parameters = {
        "type": "object",
        "properties": {
            "items": {"type": "array", "items": {REF: "#/definitions/Item", "description": "one item"}},
            "other": {"anyOf": [{REF: "#/$defs/Missing"}, {"type": "null"}]},
        },
    }

    drop_dangling_refs(parameters)

    assert parameters == {
        "type": "object",
        "properties": {
            "items": {"type": "array", "items": {"description": "one item"}},
            "other": {"anyOf": [{}, {"type": "null"}]},
        },
    }


def test_resolvable_and_non_local_refs_are_untouched_and_idempotent() -> None:
    parameters = {
        "type": "object",
        "$defs": {"ReadAction": _branch("read"), "a/b": {"type": "string"}},
        "definitions": {"Legacy": {"type": "integer"}},
        "discriminator": {"propertyName": ACTION_FIELD, MAPPING: {"read": "#/$defs/ReadAction"}},
        "oneOf": [{REF: "#/$defs/ReadAction"}],
        "properties": {
            "escaped": {REF: "#/$defs/a~1b"},
            "legacy": {REF: "#/definitions/Legacy"},
            "remote": {REF: "https://example.com/schema.json#/$defs/X"},
            "first_branch": {REF: "#/oneOf/0"},
            "self": {REF: "#"},
            "$ref": {"type": "string"},
            "literal": {"type": "object", "default": {REF: "#/$defs/Missing"}, "enum": [{REF: "#/$defs/Gone"}]},
        },
    }
    before = copy.deepcopy(parameters)

    drop_dangling_refs(parameters)
    assert parameters == before

    drop_dangling_refs(parameters)
    assert parameters == before


@pytest.mark.parametrize("tool", KNOWN_DANGLING_TOOLS, ids=lambda tool: tool.name)
def test_known_tools_had_dangling_mapping_before_normalize(tool: BaseTool) -> None:
    """回归前提：langchain 原样输出确实带悬空 mapping，处理后没有。"""
    raw = convert_to_tool_schema(tool)

    assert _dangling(raw["function"]["parameters"])
    assert _dangling(normalize_and_validate_tools([raw])[0]["function"]["parameters"]) == []


@pytest.mark.parametrize("tool", _all_tools(), ids=lambda tool: tool.name)
def test_all_base_tools_have_no_dangling_refs(tool: BaseTool) -> None:
    raw = convert_to_tool_schema(tool)
    normalized = normalize_and_validate_tools([raw])[0]
    parameters = normalized["function"]["parameters"]

    assert _dangling(parameters) == []
    assert normalize_tool_input_schema(normalized) == normalized


@pytest.mark.parametrize("tool", UNION_TOOLS, ids=lambda tool: tool.name)
def test_union_tools_keep_lifted_fields_and_property_name(tool: BaseTool) -> None:
    parameters = normalize_and_validate_tools([convert_to_tool_schema(tool)])[0]["function"]["parameters"]

    assert parameters[DISCRIMINATOR]["propertyName"] == ACTION_FIELD
    assert parameters["required"][0] == ACTION_FIELD
    assert set(parameters["properties"][ACTION_FIELD]["enum"]) == {
        branch["properties"][ACTION_FIELD]["const"] for branch in parameters["oneOf"]
    }
