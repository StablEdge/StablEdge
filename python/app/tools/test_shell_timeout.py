"""terminal 宿主错误回执：504 超时（带部分输出）、其它 5xx、kill / wait 会话不存在，及跨进程字段一致性。"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.tools import shell_timeout as st
from app.tools.shell_tool import _SHELL_WAIT_CURSORS, _shell_execute, _shell_kill, _shell_wait

_URL = "http://127.0.0.1/secure/shell/execute"
_RUST_FILE = Path(__file__).resolve().parents[3] / "src-tauri" / "src" / "security" / "shell_timeout.rs"
_RUST_STR_CONST = re.compile(r'pub const (\w+): &str = "([^"]*)";')
_SHELL_ID = "term-1"
_NOT_FOUND_BODY = {"success": False, "error": {"type": "Validation", "message": "x"}}


def _status_error(status: int, body: dict[str, Any], message: str = "") -> httpx.HTTPStatusError:
    request = httpx.Request("POST", _URL)
    response = httpx.Response(status, json=body, request=request)
    return httpx.HTTPStatusError(message or f"{status} for url '{_URL}': {body}", request=request, response=response)


def _timeout_body(stdout: str = "", stderr: str = "", truncated: bool = False) -> dict[str, Any]:
    return {
        "success": False,
        "error": {
            st.FIELD_TYPE: st.SHELL_TIMEOUT_TYPE,
            "message": "Sandbox timeout after 5s",
            st.FIELD_CODE: st.SHELL_TIMEOUT_CODE,
            st.FIELD_TIMEOUT_SECS: 5,
            st.FIELD_PARTIAL_STDOUT: stdout,
            st.FIELD_PARTIAL_STDERR: stderr,
            st.FIELD_PARTIAL_TRUNCATED: truncated,
        },
    }


async def _execute_raising(error: Exception) -> str:
    with patch("app.tools.shell_tool._proxy") as factory:
        factory.return_value.shell_execute = AsyncMock(side_effect=error)
        return await _shell_execute("npm run build", "构建", timeout=5)


@pytest.mark.asyncio
async def test_504_sandbox_timeout_returns_english_timeout_receipt() -> None:
    result = await _execute_raising(_status_error(504, _timeout_body()))
    assert result.startswith("[error] [timeout]")
    assert "after 5s" in result
    assert "Exit code is unknown" in result
    assert 'mode="persistent"' in result
    assert "[partial output" not in result


@pytest.mark.asyncio
async def test_504_timeout_carries_partial_output() -> None:
    body = _timeout_body(stdout="step 1/3 done\n", stderr="warn: slow", truncated=True)
    result = await _execute_raising(_status_error(504, body))
    assert "[partial output before timeout, earlier output truncated]" in result
    assert "[stdout]\nstep 1/3 done" in result
    assert "[stderr]\nwarn: slow" in result


@pytest.mark.asyncio
async def test_legacy_504_without_code_still_uses_timeout_receipt() -> None:
    body = {"success": False, "error": {"type": "SandboxTimeout", "message": "Sandbox timeout after 9s"}}
    result = await _execute_raising(_status_error(504, body))
    assert result.startswith("[error] [timeout]")
    assert "after 5s" in result


@pytest.mark.asyncio
async def test_other_5xx_keeps_unknown_effect_receipt() -> None:
    body = {"success": False, "error": {"type": "SandboxExecution", "message": "spawn: boom"}}
    result = await _execute_raising(_status_error(500, body, "500 spawn: boom"))
    assert result.startswith("[error] [副作用：未知")
    assert "[timeout]" not in result
    assert "500 spawn: boom" in result


@pytest.mark.asyncio
async def test_kill_not_found_is_already_gone_and_clears_cursor() -> None:
    _SHELL_WAIT_CURSORS[_SHELL_ID] = 42
    error = _status_error(400, _NOT_FOUND_BODY, f"400: {st.TERMINAL_SESSION_NOT_FOUND}: {_SHELL_ID}")
    with patch("app.tools.shell_tool._proxy") as factory:
        factory.return_value.terminal_kill = AsyncMock(side_effect=error)
        result = await _shell_kill(_SHELL_ID, "结束")
    assert result.startswith(f"[already gone] {_SHELL_ID}")
    assert "[error]" not in result
    assert _SHELL_ID not in _SHELL_WAIT_CURSORS


@pytest.mark.asyncio
async def test_kill_other_error_keeps_error_receipt() -> None:
    with patch("app.tools.shell_tool._proxy") as factory:
        factory.return_value.terminal_kill = AsyncMock(side_effect=RuntimeError("denied"))
        result = await _shell_kill(_SHELL_ID, "结束")
    assert result == "[error] denied"


@pytest.mark.asyncio
async def test_wait_not_found_tells_model_to_execute_again() -> None:
    error = _status_error(400, _NOT_FOUND_BODY, f"400: {st.TERMINAL_SESSION_NOT_FOUND}: {_SHELL_ID}")
    with patch("app.tools.shell_tool._proxy") as factory:
        factory.return_value.terminal_wait = AsyncMock(side_effect=error)
        result = await _shell_wait(_SHELL_ID, timeout=1)
    assert result.startswith(f"[error] [session gone] {_SHELL_ID}")
    assert 'action="execute"' in result


def test_contract_constants_match_rust() -> None:
    rust = dict(_RUST_STR_CONST.findall(_RUST_FILE.read_text(encoding="utf-8")))
    assert rust["SHELL_TIMEOUT_CODE"] == st.SHELL_TIMEOUT_CODE
    assert rust["SHELL_TIMEOUT_TYPE"] == st.SHELL_TIMEOUT_TYPE
    assert rust["FIELD_TYPE"] == st.FIELD_TYPE
    assert rust["FIELD_CODE"] == st.FIELD_CODE
    assert rust["FIELD_TIMEOUT_SECS"] == st.FIELD_TIMEOUT_SECS
    assert rust["FIELD_PARTIAL_STDOUT"] == st.FIELD_PARTIAL_STDOUT
    assert rust["FIELD_PARTIAL_STDERR"] == st.FIELD_PARTIAL_STDERR
    assert rust["FIELD_PARTIAL_TRUNCATED"] == st.FIELD_PARTIAL_TRUNCATED


def test_not_found_marker_matches_terminal_manager() -> None:
    manager = _RUST_FILE.parents[1] / "terminal" / "manager.rs"
    assert f'"{st.TERMINAL_SESSION_NOT_FOUND}: {{shell_id}}"' in manager.read_text(encoding="utf-8")
