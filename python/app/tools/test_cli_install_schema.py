"""cli_install 按可用来源生成：缺省来源时 schema 就是原来那份，来源不一样时只变 ``source`` 取值和 ``package`` 例子，
一个来源都没有时不提供工具。"""

from __future__ import annotations

import copy

import pytest
from pydantic import ValidationError

from app.cli.install_constants import (
    CLI_INSTALL_DEFAULT_SOURCES,
    CLI_INSTALL_TOOL_NAME,
    SOURCE_NPM,
    SOURCE_PIP,
    SOURCE_SYSTEM,
)
from app.cli.install_sources import available_sources, deferred_summary, package_description, tool_description
from app.tools.cli_install import ALL_CLI_INSTALL_TOOLS, CliInstallToolInput, build_tools, input_model
from app.tools.deferred_tool_constants import DEFERRED_TOOL_SUMMARIES

_TWO = (SOURCE_NPM, SOURCE_PIP)
_WITH_SYSTEM = (SOURCE_NPM, SOURCE_PIP, SOURCE_SYSTEM)
_FIELDS = ["action_name", "action", "name", "source", "package", "npm_mode", "preview_token"]


def _source_enum(schema: dict) -> list[str]:
    return schema["properties"]["source"]["anyOf"][0]["enum"]


def test_default_sources_use_the_original_schema() -> None:
    assert input_model(CLI_INSTALL_DEFAULT_SOURCES) is CliInstallToolInput
    schema = CliInstallToolInput.model_json_schema()
    assert list(schema["properties"]) == _FIELDS
    assert _source_enum(schema) == list(CLI_INSTALL_DEFAULT_SOURCES)
    assert schema["properties"]["package"]["description"] == package_description(CLI_INSTALL_DEFAULT_SOURCES)
    tools = build_tools(CLI_INSTALL_DEFAULT_SOURCES, "Windows")
    assert [tool.name for tool in tools] == [CLI_INSTALL_TOOL_NAME]
    assert tools[0].args_schema is CliInstallToolInput
    assert tools[0].description == tool_description(CLI_INSTALL_DEFAULT_SOURCES, "Windows")


def test_fewer_sources_only_change_source_values_and_package_examples() -> None:
    expected = copy.deepcopy(CliInstallToolInput.model_json_schema())
    expected["properties"]["source"]["anyOf"][0]["enum"] = list(_TWO)
    expected["properties"]["package"]["description"] = package_description(_TWO)
    model = input_model(_TWO)
    assert model.model_json_schema() == expected
    assert model(action_name="x", action="preview", source=SOURCE_PIP).source == SOURCE_PIP
    with pytest.raises(ValidationError):
        model(action_name="x", action="preview", source="winget")
    tool = build_tools(_TWO, "Linux")[0]
    assert tool.args_schema.model_json_schema() == expected
    assert tool.description == tool_description(_TWO, "Linux")


def test_system_source_is_offered_only_when_the_host_lists_it() -> None:
    assert SOURCE_SYSTEM not in _source_enum(CliInstallToolInput.model_json_schema())
    model = input_model(_WITH_SYSTEM)
    schema = model.model_json_schema()
    assert list(schema["properties"]) == _FIELDS
    assert _source_enum(schema) == list(_WITH_SYSTEM)
    assert schema["properties"]["package"]["description"] == package_description(_WITH_SYSTEM)
    assert model(action_name="x", action="preview", source=SOURCE_SYSTEM).source == SOURCE_SYSTEM
    with pytest.raises(ValidationError):
        input_model(_TWO)(action_name="x", action="preview", source=SOURCE_SYSTEM)
    with pytest.raises(ValidationError):
        CliInstallToolInput(action_name="x", action="preview", source=SOURCE_SYSTEM)


def test_no_source_means_no_tool() -> None:
    assert build_tools((), "Linux") == []


def test_registered_tool_and_summary_follow_the_environment() -> None:
    sources = available_sources()
    assert len(ALL_CLI_INSTALL_TOOLS) == (1 if sources else 0)
    assert DEFERRED_TOOL_SUMMARIES[CLI_INSTALL_TOOL_NAME] == deferred_summary(sources)
