from unittest.mock import AsyncMock, patch

import pytest

from app.primitives.function_calling import convert_to_tool_schema
from app.tools.shell_schema import MODE_ONESHOT, SHELL_EXECUTE_DEFAULT_TIMEOUT_SECONDS
from app.tools.shell_tool import ALL_SHELL_TOOLS, terminal


def test_terminal_is_one_top_level_discriminated_tool() -> None:
    assert [tool.name for tool in ALL_SHELL_TOOLS] == ["terminal"]
    parameters = convert_to_tool_schema(terminal)["function"]["parameters"]
    assert parameters["discriminator"]["propertyName"] == "action"
    assert {branch["properties"]["action"]["const"] for branch in parameters["oneOf"]} == {
        "execute",
        "wait",
        "read",
        "write",
        "kill",
    }
    assert "root" not in parameters.get("properties", {})


@pytest.mark.asyncio
async def test_terminal_dispatches_execute_without_exposing_runtime_config() -> None:
    with patch(
        "app.tools.shell_tool._shell_execute",
        AsyncMock(return_value="ok"),
    ) as execute:
        result = await terminal.ainvoke({"action": "execute", "command": "git status", "action_name": "查看状态"})
    assert result == "ok"
    # 分发按关键字透传校验后的全部字段（含 Q-84 的 secret_group），不再按位置传参。
    execute.assert_awaited_once_with(
        command="git status",
        script_path="",
        action_name="查看状态",
        timeout=SHELL_EXECUTE_DEFAULT_TIMEOUT_SECONDS,
        mode=MODE_ONESHOT,
        shell="",
        working_directory="",
        secret_env=[],
        secret_group=[],
    )


@pytest.mark.asyncio
async def test_terminal_dispatches_execute_with_secret_group() -> None:
    with patch(
        "app.tools.shell_tool._shell_execute",
        AsyncMock(return_value="ok"),
    ) as execute:
        await terminal.ainvoke(
            {"action": "execute", "command": "deploy", "action_name": "部署", "secret_group": ["prod"]}
        )
    assert execute.await_args.kwargs["secret_group"] == ["prod"]
    assert execute.await_args.kwargs["secret_env"] == []


def test_kill_schema_does_not_require_action_name() -> None:
    parameters = convert_to_tool_schema(terminal)["function"]["parameters"]
    kill = next(branch for branch in parameters["oneOf"] if branch["properties"]["action"]["const"] == "kill")
    assert "action_name" not in kill.get("required", [])


@pytest.mark.asyncio
async def test_terminal_dispatches_kill_without_action_name() -> None:
    with patch("app.tools.shell_tool._shell_kill", AsyncMock(return_value="[killed x]")) as kill:
        result = await terminal.ainvoke({"action": "kill", "shell_id": "x"})
    assert result == "[killed x]"
    kill.assert_awaited_once_with("x", "")
