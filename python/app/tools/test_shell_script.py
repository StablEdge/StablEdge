"""terminal.execute 的 script_path。"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest

from app.agent.services.file_approval import requires_agent_safety_confirmation
from app.agent.services.project_instruction_targets import _tool_targets
from app.tools.shell_tool import terminal

_RESOLVED = "D:/work/scripts/job.py"


def _proxy(decision: str = "allow") -> AsyncMock:
    proxy = AsyncMock()
    proxy.path_classify = AsyncMock(return_value={"decision": decision, "resolved_path": _RESOLVED})
    proxy.shell_execute = AsyncMock(return_value={"stdout": "ok", "stderr": "", "exit_code": 0})
    return proxy


@pytest.mark.asyncio
async def test_script_path_runs_the_resolved_file_with_its_interpreter() -> None:
    proxy = _proxy()
    with patch("app.tools.shell_tool._proxy", return_value=proxy), patch("app.tools.shell_script.os.name", "nt"):
        result = await terminal.ainvoke({"action": "execute", "script_path": "scripts/job.py", "action_name": "跑脚本"})
    command = proxy.shell_execute.await_args.args[0]
    assert command == f'python "{_RESOLVED}"'
    assert result.startswith(f'[script] python "{_RESOLVED}"\n')


@pytest.mark.asyncio
async def test_unsupported_extension_is_rejected_before_running() -> None:
    proxy = _proxy()
    with patch("app.tools.shell_tool._proxy", return_value=proxy):
        result = await terminal.ainvoke({"action": "execute", "script_path": "run.ps1", "action_name": "跑脚本"})
    assert result.startswith("[error] [副作用：无，命令未执行]")
    proxy.path_classify.assert_not_called()
    proxy.shell_execute.assert_not_called()


@pytest.mark.asyncio
async def test_denied_script_path_never_runs() -> None:
    proxy = _proxy("deny")
    with patch("app.tools.shell_tool._proxy", return_value=proxy):
        result = await terminal.ainvoke({"action": "execute", "script_path": "x.py", "action_name": "跑脚本"})
    assert "Access denied" in result and "命令未执行" in result
    proxy.shell_execute.assert_not_called()


@pytest.mark.parametrize(
    "args",
    [
        {},
        {"command": "dir", "script_path": "x.py"},
        {"command": "   "},
    ],
)
@pytest.mark.asyncio
async def test_execute_needs_exactly_one_source(args: dict) -> None:
    proxy = _proxy()
    with patch("app.tools.shell_tool._proxy", return_value=proxy), pytest.raises(ValueError):
        await terminal.ainvoke({"action": "execute", "action_name": "跑", **args})
    proxy.shell_execute.assert_not_called()


def test_script_path_always_needs_safety_confirmation() -> None:
    args = {"action": "execute", "script_path": "x.py", "action_name": "跑脚本"}
    assert requires_agent_safety_confirmation("terminal", args, enabled=True)


def test_script_path_is_an_instruction_scope_target() -> None:
    call = {"name": "terminal", "args": {"action": "execute", "script_path": "sub/x.py"}}
    assert [target.path for target in _tool_targets(call)] == [".", "sub/x.py"]
    batch = {"name": "text_file", "args": {"action": "read", "files": [{"path": "a/b.py"}, {"path": "c.md"}]}}
    assert [target.path for target in _tool_targets(batch)] == ["a/b.py", "c.md"]
