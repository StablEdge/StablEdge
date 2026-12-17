"""``[shell_end …]`` 行：宿主 outcome 的翻译、老宿主零变化、失败回执的补判（S §7.7 第 10～12 条）。

依赖 codegen 生成的 ``SHELL_END_*`` 常量（``npm run codegen:ipc``）。
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.tools import shell_tool
from app.tools.shell_format import format_oneshot, format_wait
from app.tools.shell_outcome import append_error_shell_end, outcome_from_error, shell_end_line

EXITED_3 = {"reason": "exited", "code": 3, "code_source": "process"}


TIMEOUT_60 = {"reason": "timeout", "code": None, "code_source": "unavailable", "wait_secs": 60}
SPAWN_FAILED = {"reason": "spawn_failed", "code": None, "code_source": "unavailable"}


def _http_error(status: int, error: dict, outcome: dict | None = None) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://127.0.0.1/secure/shell/execute")
    body: dict = {"success": False, "error": error}
    if outcome is not None:
        body["outcome"] = outcome
    response = httpx.Response(status, json=body, request=request)
    return httpx.HTTPStatusError(f"{status}", request=request, response=response)


@pytest.mark.parametrize(
    ("outcome", "line"),
    [
        (EXITED_3, "[shell_end reason=exited code=3 code_source=process]"),
        (
            {"reason": "timeout", "code": None, "code_source": "unavailable", "wait_secs": 60},
            "[shell_end reason=timeout code=none code_source=unavailable wait_secs=60]",
        ),
        (
            {"reason": "pattern_matched", "code": None, "code_source": "unavailable", "pattern": "BUILD OK\nx"},
            "[shell_end reason=pattern_matched code=none code_source=unavailable pattern=BUILD OK x]",
        ),
        (
            {"reason": "exited", "code": 0, "code_source": "collapsed", "suspected_failure": True, "hint": "no_match"},
            "[shell_end reason=exited code=0 code_source=collapsed suspected_failure=1 hint=no_match]",
        ),
        (
            {"reason": "exited", "code": 0, "code_source": "process", "hint": "native_masked", "last_native_code": 3},
            "[shell_end reason=exited code=0 code_source=process hint=native_masked last_native_code=3]",
        ),
    ],
)
def test_shell_end_line_keys_are_stable(outcome: dict, line: str) -> None:
    assert shell_end_line(outcome) == line


def test_oneshot_appends_exactly_one_shell_end_line() -> None:
    text = format_oneshot({"stdout": "ok", "stderr": "", "exit_code": 3, "outcome": EXITED_3})
    assert text == "[stdout]\nok\n[exit_code: 3]\n[shell_end reason=exited code=3 code_source=process]"
    assert text.count("[shell_end") == 1


def _ps_zero(hint: str, *, suspected: bool) -> dict:
    outcome = {"reason": "exited", "code": 0, "code_source": "process", "hint": hint, "last_native_code": 3}
    if suspected:
        outcome["suspected_failure"] = True
    return {"stdout": "ok", "stderr": "", "exit_code": 0, "outcome": outcome}


def test_oneshot_notes_masked_native_failure_after_exit_code() -> None:
    text = format_oneshot(_ps_zero("native_masked", suspected=False))
    assert text == (
        "[stdout]\nok\n[exit_code: 0]\n"
        "[last native exit_code: 3; later statements succeeded, so exit_code is 0]\n"
        "[shell_end reason=exited code=0 code_source=process hint=native_masked last_native_code=3]"
    )


def test_oneshot_bare_exit_note_is_its_own_wording() -> None:
    text = format_oneshot(_ps_zero("bare_exit", suspected=True))
    note = text.splitlines()[3]
    assert note.startswith("[last native exit_code: 3; the script ended with a bare `exit`")
    assert "exit $LASTEXITCODE" in note
    assert text.endswith("suspected_failure=1 hint=bare_exit last_native_code=3]")
    assert text.count("[last native exit_code") == 1


def test_cd_failed_note_follows_the_exit_code_in_oneshot_and_wait() -> None:
    outcome = {"reason": "exited", "code": 1, "code_source": "process", "hint": "cd_failed"}
    stderr = "Set-Location : Cannot find path 'D:\\nope' because it does not exist."
    text = format_oneshot({"stdout": "", "stderr": stderr, "exit_code": 1, "outcome": outcome})
    lines = text.splitlines()
    assert lines[lines.index("[exit_code: 1]") + 1].startswith(
        "[cd failed, so the rest of this command line was not run"
    )
    assert text.endswith("[shell_end reason=exited code=1 code_source=process hint=cd_failed]")
    assert text.count("[cd failed") == 1

    done = {"reason": "command_done", "code": 1, "code_source": "shell_integration", "hint": "cd_failed"}
    result = {"status": "running", "command_done": True, "command_exit_code": 1, "outcome": done}
    wait = format_wait(result, 30, True, 7).splitlines()
    assert wait[1] == "[command finished, exit_code: 1]"
    assert wait[2].startswith("[cd failed")
    plain = {**result, "outcome": {**done, "hint": None}}
    assert "[cd failed" not in format_wait(plain, 30, True, 7)


def test_oneshot_without_native_code_adds_no_note() -> None:
    result = {"stdout": "ok", "stderr": "", "exit_code": 0, "outcome": {**EXITED_3, "code": 0}}
    assert "[last native exit_code" not in format_oneshot(result)


def test_legacy_host_without_outcome_is_byte_identical() -> None:
    """老宿主没有 outcome：回执与引入 ShellOutcome 之前逐字节一致（模型可见字节锁死）。"""
    assert format_oneshot({"stdout": "ok", "stderr": "", "exit_code": 0}) == "[stdout]\nok\n[exit_code: 0]"
    assert format_oneshot({"stdout": "", "stderr": "", "exit_code": 0}) == "[exit_code: 0]"
    wait = format_wait({"status": "running", "command_done": True, "command_exit_code": 1}, 30, True, 7)
    assert wait == "status=running\n[command finished, exit_code: 1]\n[cursor: 7]"


def test_wait_keeps_command_finished_line_and_adds_shell_end() -> None:
    result = {
        "status": "running",
        "command_done": True,
        "command_exit_code": 1,
        "outcome": {"reason": "command_done", "code": 1, "code_source": "shell_integration"},
    }
    text = format_wait(result, 30, True, 7, waited_secs=4)
    assert "[command finished, exit_code: 1]" in text
    assert text.endswith("[shell_end reason=command_done code=1 code_source=shell_integration]")


def test_wait_command_back_at_prompt_without_code_is_not_reported_as_zero() -> None:
    """Agent CMD 会话的兜底：回到了提示符、码读不到，不写成 None 也不写成 0。"""
    outcome = {"reason": "command_done", "code": None, "code_source": "unavailable"}
    result = {"status": "running", "command_done": True, "command_exit_code": None, "outcome": outcome}
    text = format_wait(result, 30, True, 7)
    assert "[command finished, exit code unavailable, check the output]" in text
    assert "exit_code: None" not in text and "exit_code: 0" not in text
    assert text.endswith("[shell_end reason=command_done code=none code_source=unavailable]")


def test_timeout_error_uses_host_outcome() -> None:
    error = _http_error(504, {"type": "SandboxTimeout", "message": "Sandbox timeout after 60s"}, TIMEOUT_60)
    assert outcome_from_error(error) == TIMEOUT_60
    text = append_error_shell_end("[error] x", error)
    assert text == "[error] x\n[shell_end reason=timeout code=none code_source=unavailable wait_secs=60]"


def test_spawn_failure_uses_host_outcome() -> None:
    error = _http_error(500, {"type": "SandboxExecution", "message": "spawn: not found"}, SPAWN_FAILED)
    assert append_error_shell_end("[error] x", error).endswith("reason=spawn_failed code=none code_source=unavailable]")


@pytest.mark.parametrize(
    "error",
    [
        _http_error(400, {"type": "Validation", "message": "blocked"}),
        # 老宿主：错误体没有 outcome，不再按类型名猜。
        _http_error(504, {"type": "SandboxTimeout", "message": "Sandbox timeout after 60s"}),
        httpx.ConnectError("refused"),
    ],
)
def test_errors_without_host_outcome_add_nothing(error: BaseException) -> None:
    assert append_error_shell_end("[error] x", error) == "[error] x"


def test_execute_timeout_path_through_tool() -> None:
    proxy = AsyncMock()
    outcome = {**TIMEOUT_60, "wait_secs": 5}
    proxy.shell_execute.side_effect = _http_error(504, {"type": "SandboxTimeout", "message": "timeout"}, outcome)
    with patch.object(shell_tool, "_proxy", return_value=proxy):
        text = asyncio.run(shell_tool._shell_execute("ping", "等", timeout=5))
    assert text.startswith("[error]")
    assert text.endswith("[shell_end reason=timeout code=none code_source=unavailable wait_secs=5]")


def test_execute_shell_timeout_keeps_partial_output_and_adds_shell_end() -> None:
    """宿主 ShellTimeout：error 里带部分输出、顶层带 outcome，回执先有超时说明与部分输出，末尾一行 shell_end。"""
    error = _http_error(
        504,
        {
            "type": "SandboxTimeout",
            "message": "Sandbox timeout after 5s",
            "code": "SHELL_TIMEOUT",
            "timeout_secs": 5,
            "partial_stdout": "step 1/3 done\n",
            "partial_stderr": "warn: slow",
            "partial_truncated": False,
        },
        {**TIMEOUT_60, "wait_secs": 5},
    )
    proxy = AsyncMock()
    proxy.shell_execute.side_effect = error
    with patch.object(shell_tool, "_proxy", return_value=proxy):
        text = asyncio.run(shell_tool._shell_execute("npm run build", "构建", timeout=5))
    assert text.startswith("[error] [timeout]")
    assert "[partial output before timeout]" in text
    assert "[stdout]\nstep 1/3 done" in text
    assert "[stderr]\nwarn: slow" in text
    assert text.endswith("\n[shell_end reason=timeout code=none code_source=unavailable wait_secs=5]")
    assert text.count("[shell_end") == 1


def test_kill_and_read_carry_host_outcome() -> None:
    proxy = AsyncMock()
    proxy.terminal_kill.return_value = {
        "success": True,
        "outcome": {"reason": "killed", "code": 1, "code_source": "shell_integration"},
    }
    proxy.terminal_read.return_value = {
        "status": "running",
        "output": "PS> ",
        "outcome": {"reason": "command_done", "code": 0, "code_source": "shell_integration"},
    }
    with patch.object(shell_tool, "_proxy", return_value=proxy):
        killed = asyncio.run(shell_tool._shell_kill("sh-x", "停"))
        read = asyncio.run(shell_tool._shell_read("sh-y"))
    assert killed == "[killed sh-x]\n[shell_end reason=killed code=1 code_source=shell_integration]"
    assert read.endswith("[shell_end reason=command_done code=0 code_source=shell_integration]")
    shell_tool._SHELL_WAIT_CURSORS.pop("sh-y", None)


def test_legacy_kill_reply_is_unchanged() -> None:
    proxy = AsyncMock()
    proxy.terminal_kill.return_value = {"success": True}
    with patch.object(shell_tool, "_proxy", return_value=proxy):
        assert asyncio.run(shell_tool._shell_kill("sh-z", "停")) == "[killed sh-z]"
