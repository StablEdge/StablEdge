"""terminal 回执格式：oneshot 超限只给开头和末尾 + 日志路径 + 检索方法；persistent read 截断给出真实日志路径。"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from app.tools import shell_tool
from app.tools.shell_format import ONESHOT_TRUNCATED_NOTE, format_log_hint, format_oneshot
from app.tools.shell_format_constants import PATH_NOT_FOUND_HINT

LOG_PATH = r"D:\ws\.stabledge\.cache\terminal_log\oneshot-call_1.txt"


def test_small_output_has_no_truncation_note() -> None:
    text = format_oneshot({"stdout": "ok", "stderr": "", "exit_code": 0, "truncated": False})
    assert text == "[stdout]\nok\n[exit_code: 0]"


def test_spilled_output_points_to_log_and_text_file_tools() -> None:
    text = format_oneshot(
        {
            "stdout": "FINAL ERROR",
            "stderr": "",
            "exit_code": 1,
            "truncated": True,
            "log_path": LOG_PATH,
            "stdout_total_bytes": 120_000,
            "stderr_total_bytes": 0,
        }
    )
    assert text.startswith("[stdout]\nFINAL ERROR\n[exit_code: 1]\n")
    assert LOG_PATH in text
    assert "120000" in text
    assert "只保留了开头和末尾" in text
    assert 'text_file(action="search"' in text
    assert 'text_file(action="read"' in text
    assert "不要用 terminal" in text
    assert ONESHOT_TRUNCATED_NOTE not in text


def test_truncated_without_log_keeps_legacy_note() -> None:
    """SSH 远端不落盘：只有截断标记。"""
    text = format_oneshot({"stdout": "x", "stderr": "", "exit_code": 0, "truncated": True})
    assert text.endswith(ONESHOT_TRUNCATED_NOTE)


@pytest.mark.parametrize(
    "stderr",
    [
        "Set-Location : Cannot find path 'D:\\nope' because it does not exist.",
        "bash: cd: /tmp/nope: no such file or directory",
        "FileNotFoundError: [Errno 2] No such file or directory: 'x.csv'",
        "系统找不到指定的路径。",
        "系统找不到指定的文件。",
        "Set-Location : 找不到路径“D:\\nope”，因为该路径不存在。",
    ],
)
def test_path_not_found_appends_model_hint(stderr: str) -> None:
    text = format_oneshot({"stdout": "", "stderr": stderr, "exit_code": 1, "truncated": False})
    assert text.endswith(f"[exit_code: 1]\n{PATH_NOT_FOUND_HINT}")
    assert "Test-Path" in PATH_NOT_FOUND_HINT


def test_other_failure_has_no_path_hint() -> None:
    text = format_oneshot(
        {"stdout": "", "stderr": "error TS2304: Cannot find name 'x'.", "exit_code": 2, "truncated": False}
    )
    assert PATH_NOT_FOUND_HINT not in text


def test_success_exit_has_no_path_hint() -> None:
    text = format_oneshot(
        {"stdout": "ok", "stderr": "No such file or directory: cache", "exit_code": 0, "truncated": False}
    )
    assert PATH_NOT_FOUND_HINT not in text


_SUSPECTED_OUTCOME = {"reason": "exited", "code": 0, "code_source": "process", "suspected_failure": True}


@pytest.mark.parametrize(
    "stderr",
    [
        "Set-Location : Cannot find path 'D:\\nope' because it does not exist.",
        "Set-Location : 找不到路径“D:\\nope”，因为该路径不存在。",
    ],
)
def test_suspected_failure_with_zero_exit_appends_path_hint(stderr: str) -> None:
    """PowerShell 非终止错误后退出码为 0，宿主判疑似失败时也要给路径提示。"""
    text = format_oneshot(
        {"stdout": "DONE", "stderr": stderr, "exit_code": 0, "truncated": False, "outcome": _SUSPECTED_OUTCOME}
    )
    assert f"[exit_code: 0]\n{PATH_NOT_FOUND_HINT}\n[shell_end " in text
    assert "suspected_failure=1" in text


def test_suspected_failure_without_path_error_has_no_path_hint() -> None:
    text = format_oneshot(
        {"stdout": "", "stderr": "Traceback: boom", "exit_code": 0, "truncated": False, "outcome": _SUSPECTED_OUTCOME}
    )
    assert PATH_NOT_FOUND_HINT not in text


def test_zero_exit_with_unsuspected_outcome_has_no_path_hint() -> None:
    outcome = {**_SUSPECTED_OUTCOME, "suspected_failure": False}
    text = format_oneshot(
        {"stdout": "", "stderr": "Cannot find path 'x'", "exit_code": 0, "truncated": False, "outcome": outcome}
    )
    assert PATH_NOT_FOUND_HINT not in text


def test_log_hint_empty_without_path() -> None:
    assert format_log_hint("") == ""
    assert LOG_PATH in format_log_hint(LOG_PATH)


def test_persistent_read_truncation_uses_remembered_log_path() -> None:
    shell_id = "term-test-1"
    created = shell_tool._format_persistent({"shell_id": shell_id, "status": "running", "log_path": LOG_PATH})
    assert f"[log_path] {LOG_PATH}" in created

    proxy = AsyncMock()
    proxy.terminal_read.return_value = {"status": "running", "output": "tail", "truncated": True}
    with patch.object(shell_tool, "_proxy", return_value=proxy):
        text = asyncio.run(shell_tool._shell_read(shell_id))
    assert LOG_PATH in text
    assert "text_file" in text
    shell_tool._SHELL_LOG_PATHS.pop(shell_id, None)
    shell_tool._SHELL_WAIT_CURSORS.pop(shell_id, None)
