"""参数错误放在工具层（L12）：工具不反向依赖 agent 层，agent 层旧路径取到的是同一批对象。"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest
from pydantic import BaseModel, ValidationError

from app.agent import tool_errors as agent_tool_errors
from app.tools import text_file_args, tool_errors

_PUBLIC = (
    "ARGUMENT_ERROR_PREFIX",
    "TOOL_ARGUMENTS_INVALID",
    "TOOLS_REQUIRING_ARGS",
    "ToolArgumentError",
    "describe_tool_error",
    "is_argument_error",
    "validation_details",
)


def _imported_modules(module: object) -> set[str]:
    tree = ast.parse(Path(str(module.__file__)).read_text(encoding="utf-8"))
    return {node.module or "" for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)}


@pytest.mark.parametrize("module", [tool_errors, text_file_args], ids=["tool_errors", "text_file_args"])
def test_tool_layer_does_not_import_the_agent_layer(module: object) -> None:
    assert not any(name.startswith("app.agent") for name in _imported_modules(module))


@pytest.mark.parametrize("name", _PUBLIC)
def test_agent_path_reexports_the_same_objects(name: str) -> None:
    assert getattr(agent_tool_errors, name) is getattr(tool_errors, name)


class _Strict(BaseModel, extra="forbid"):
    path: str


def test_pydantic_error_kinds_map_to_readable_sentences() -> None:
    with pytest.raises(ValidationError) as missing:
        _Strict.model_validate({})
    with pytest.raises(ValidationError) as extra:
        _Strict.model_validate({"path": "a", "mode": "x"})
    assert tool_errors.validation_details(missing.value) == "缺少参数 path。"
    assert tool_errors.validation_details(extra.value) == "不支持参数 mode。"
