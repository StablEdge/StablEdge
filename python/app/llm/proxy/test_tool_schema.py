from __future__ import annotations

import copy

import pytest

from app.llm.proxy.tool_schema import (
    InvalidToolSchemaError,
    normalize_and_validate_tools,
    normalize_tool_input_schema,
)
from app.primitives.function_calling import convert_to_tool_schema
from app.tools.browser_tool import browser
from app.tools.calculator import ALL_CALCULATOR_TOOLS
from app.tools.conversation_tools import conversation
from app.tools.file_ops import text_file
from app.tools.memory_tools import memory
from app.tools.office_tool import office
from app.tools.shell_tool import terminal


def test_browser_root_schema_gets_anthropic_object_type() -> None:
    raw = convert_to_tool_schema(browser)
    before_one_of = copy.deepcopy(raw["function"]["parameters"]["oneOf"])
    # langchain 删了 $defs，mapping 里的 #/$defs/... 全部悬空，出站时整个去掉，只留 propertyName。
    before_discriminator = {
        key: value for key, value in raw["function"]["parameters"]["discriminator"].items() if key != "mapping"
    }

    normalized = normalize_and_validate_tools([raw])[0]
    parameters = normalized["function"]["parameters"]
    assert parameters["type"] == "object"
    # 根 oneOf 不再只补空 properties：各分支字段提到顶层，action 顶层必填（用户 11-13 定，0.4.5）。
    assert "action" in parameters["properties"]
    assert parameters["required"] == ["action"]
    assert parameters["oneOf"] == before_one_of
    assert parameters["discriminator"] == before_discriminator


def test_plain_tool_schema_has_no_semantic_change() -> None:
    raw = convert_to_tool_schema(ALL_CALCULATOR_TOOLS[0])
    assert normalize_and_validate_tools([raw])[0] == raw


def test_missing_parameters_gets_minimal_valid_object_schema() -> None:
    normalized = normalize_and_validate_tools([{"type": "function", "function": {"name": "empty"}}])[0]
    assert normalized["function"]["parameters"] == {
        "type": "object",
        "properties": {},
    }


def test_invalid_required_field_is_rejected_locally() -> None:
    invalid = {
        "type": "function",
        "function": {
            "name": "broken",
            "parameters": {
                "type": "object",
                "properties": {},
                "oneOf": [
                    {
                        "type": "object",
                        "properties": {"action": {"const": "read"}},
                        "required": ["action", "path"],
                    }
                ],
            },
        },
    }
    with pytest.raises(
        InvalidToolSchemaError,
        match=r"index=0 name=broken missing=function\.parameters\.oneOf\[0\]\.properties\.path",
    ):
        normalize_and_validate_tools([invalid])


@pytest.mark.parametrize(
    "tool",
    [browser, conversation, memory, office, terminal, text_file],
    ids=lambda tool: tool.name,
)
def test_all_merged_tools_have_valid_root_object_schema(tool) -> None:
    normalized = normalize_tool_input_schema(convert_to_tool_schema(tool))
    assert normalized["function"]["parameters"]["type"] == "object"
    normalize_and_validate_tools([normalized])
