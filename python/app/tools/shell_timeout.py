"""terminal 工具的宿主错误回执：oneshot 超时（带部分输出）与常驻会话已不存在（#5、#6、#19）。

超时错误体字段是跨进程契约，与 ``src-tauri/src/security/shell_timeout.rs`` 逐字一致
（``test_shell_timeout.py`` 校验）。
"""

from __future__ import annotations

from typing import Any

import httpx

from app.tools.tool_effects import classify_effect, command_effect_error

SHELL_TIMEOUT_CODE = "SHELL_TIMEOUT"
SHELL_TIMEOUT_TYPE = "SandboxTimeout"
FIELD_ERROR = "error"
FIELD_TYPE = "type"
FIELD_CODE = "code"
FIELD_TIMEOUT_SECS = "timeout_secs"
FIELD_PARTIAL_STDOUT = "partial_stdout"
FIELD_PARTIAL_STDERR = "partial_stderr"
FIELD_PARTIAL_TRUNCATED = "partial_truncated"

_GATEWAY_TIMEOUT_STATUS = 504
# 宿主 `terminal::manager::not_found` 的文案前缀；会话已结束或从未存在时 kill / wait 都返回它。
TERMINAL_SESSION_NOT_FOUND = "terminal session not found"

_TIMEOUT_TEXT = (
    "[error] [timeout] The command was terminated by the host after {secs}s. "
    "Exit code is unknown and the command may have partially run. "
    "Check its outputs and leftover processes before deciding whether to rerun. "
    'For long tasks use mode="persistent" and then action="wait".'
)
_UNKNOWN_SECS = "?"
_PARTIAL_HEADER = "[partial output before timeout{note}]"
_PARTIAL_TRUNCATED_NOTE = ", earlier output truncated"
_ALREADY_GONE_TEXT = "[already gone] {shell_id}: the terminal session had already ended; nothing to kill."
_WAIT_GONE_TEXT = (
    "[error] [session gone] {shell_id}: the terminal session has already ended or never existed. "
    'Its output can no longer be waited on; start it again with action="execute".'
)


def _error_body(error: BaseException) -> dict[str, Any] | None:
    if not isinstance(error, httpx.HTTPStatusError):
        return None
    try:
        body = error.response.json()
    except ValueError:
        return None
    detail = body.get(FIELD_ERROR) if isinstance(body, dict) else None
    return detail if isinstance(detail, dict) else None


def _timeout_detail(error: BaseException) -> dict[str, Any] | None:
    if not isinstance(error, httpx.HTTPStatusError) or error.response.status_code != _GATEWAY_TIMEOUT_STATUS:
        return None
    detail = _error_body(error)
    if detail is None:
        return None
    if detail.get(FIELD_CODE) == SHELL_TIMEOUT_CODE or detail.get(FIELD_TYPE) == SHELL_TIMEOUT_TYPE:
        return detail
    return None


def format_timeout(detail: dict[str, Any], requested_secs: int) -> str:
    """超时回执：英文说明 + 回收前的部分输出（宿主已打码、截断）。"""
    secs = detail.get(FIELD_TIMEOUT_SECS) or requested_secs or _UNKNOWN_SECS
    parts = [_TIMEOUT_TEXT.format(secs=secs)]
    stdout = str(detail.get(FIELD_PARTIAL_STDOUT) or "").rstrip()
    stderr = str(detail.get(FIELD_PARTIAL_STDERR) or "").rstrip()
    if stdout or stderr:
        note = _PARTIAL_TRUNCATED_NOTE if detail.get(FIELD_PARTIAL_TRUNCATED) else ""
        parts.append(_PARTIAL_HEADER.format(note=note))
        if stdout:
            parts.append(f"[stdout]\n{stdout}")
        if stderr:
            parts.append(f"[stderr]\n{stderr}")
    return "\n".join(parts)


def execute_error(error: BaseException, requested_secs: int) -> str:
    """shell_execute 失败回执：宿主超时回收走专属文案，其余沿用副作用分类文案。"""
    detail = _timeout_detail(error)
    if detail is not None:
        return format_timeout(detail, requested_secs)
    return command_effect_error(classify_effect(error), str(error))


def is_session_gone(error: BaseException) -> bool:
    """宿主回「会话不存在」：kill 视为已达成，wait 提示重新 execute。"""
    return TERMINAL_SESSION_NOT_FOUND in str(error)


def kill_error(shell_id: str, error: BaseException, cursors: dict[str, int]) -> str:
    """kill 失败回执：会话已不存在时 kill 的目的已达成，算成功并清掉 cursor，免得模型反复重试。"""
    if not is_session_gone(error):
        return f"[error] {error}"
    cursors.pop(shell_id, None)
    return _ALREADY_GONE_TEXT.format(shell_id=shell_id)


def wait_error(shell_id: str, error: BaseException) -> str:
    """wait 失败回执：会话已不存在时明确告诉模型输出等不到了，要重新 execute。"""
    if is_session_gone(error):
        return _WAIT_GONE_TEXT.format(shell_id=shell_id)
    return f"[error] {error}"
