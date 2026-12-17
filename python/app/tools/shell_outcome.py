"""把宿主回执里的 ``outcome``（命令怎么结束的）翻译成工具结果末尾的一行 ``[shell_end …]``。

判定在宿主（``src-tauri/src/terminal/outcome.rs``），这里只翻译不猜；键名与取值来自 codegen
生成的 ``SHELL_END_*`` 常量（真源 ``src-tauri/src/ipc/constants/shell_outcome.rs``）。

- 宿主没给 ``outcome``（老宿主）时不追加任何行，回执与以前逐字节一致。
- 原有的 ``[exit_code: N]`` / ``[command finished, exit_code: N]`` 行不动，模型与老前端照旧读它们。
- 宿主没能返回结果（超时 504、起不来 500）时，宿主在错误体顶层带 ``outcome``（
  ``routes/shell/exec_error.rs``），这里照样翻译；不按错误类型名 / 消息前缀去猜。
"""

from __future__ import annotations

from typing import Any

import httpx

from app.ipc.generated_constants import (
    SHELL_END_CODE_SOURCE_UNAVAILABLE,
    SHELL_END_LINE_CODE,
    SHELL_END_LINE_CODE_SOURCE,
    SHELL_END_LINE_HINT,
    SHELL_END_LINE_LAST_NATIVE_CODE,
    SHELL_END_LINE_NONE,
    SHELL_END_LINE_OUTCOME_FIELD,
    SHELL_END_LINE_PATTERN,
    SHELL_END_LINE_REASON,
    SHELL_END_LINE_SUSPECTED_FAILURE,
    SHELL_END_LINE_TAG,
    SHELL_END_LINE_TRUE,
    SHELL_END_LINE_WAIT_SECS,
)
from app.runtime.sac import with_sac_notice

Outcome = dict[str, Any]

# pattern 是行内最后一个键、取到行尾的 `]` 为止；换行会把一行拆成两行，替换成空格。
_LINE_BREAKS = str.maketrans({"\r": " ", "\n": " "})


def outcome_of(result: dict[str, Any] | None) -> Outcome | None:
    """宿主回执里的 outcome；老宿主没有这个字段时为 None。"""
    if not isinstance(result, dict):
        return None
    outcome = result.get(SHELL_END_LINE_OUTCOME_FIELD)
    return outcome if isinstance(outcome, dict) and outcome.get(SHELL_END_LINE_REASON) else None


def shell_end_line(outcome: Outcome | None) -> str:
    """``[shell_end reason=… code=… …]``；没有 outcome 时返回空串。键序固定，pattern 永远在最后。"""
    if not outcome:
        return ""
    code = outcome.get(SHELL_END_LINE_CODE)
    parts = [
        f"{SHELL_END_LINE_REASON}={outcome[SHELL_END_LINE_REASON]}",
        f"{SHELL_END_LINE_CODE}={SHELL_END_LINE_NONE if code is None else int(code)}",
        f"{SHELL_END_LINE_CODE_SOURCE}={outcome.get(SHELL_END_LINE_CODE_SOURCE) or SHELL_END_CODE_SOURCE_UNAVAILABLE}",
    ]
    wait_secs = outcome.get(SHELL_END_LINE_WAIT_SECS)
    if wait_secs is not None:
        parts.append(f"{SHELL_END_LINE_WAIT_SECS}={int(wait_secs)}")
    if outcome.get(SHELL_END_LINE_SUSPECTED_FAILURE):
        parts.append(f"{SHELL_END_LINE_SUSPECTED_FAILURE}={SHELL_END_LINE_TRUE}")
    hint = outcome.get(SHELL_END_LINE_HINT)
    if hint:
        parts.append(f"{SHELL_END_LINE_HINT}={hint}")
    native_code = outcome.get(SHELL_END_LINE_LAST_NATIVE_CODE)
    if native_code is not None:
        parts.append(f"{SHELL_END_LINE_LAST_NATIVE_CODE}={int(native_code)}")
    pattern = outcome.get(SHELL_END_LINE_PATTERN)
    if pattern:
        parts.append(f"{SHELL_END_LINE_PATTERN}={str(pattern).translate(_LINE_BREAKS)}")
    return f"[{SHELL_END_LINE_TAG} {' '.join(parts)}]"


def append_shell_end(text: str, result: dict[str, Any] | None) -> str:
    """在回执末尾追加 ``[shell_end …]``；宿主没给 outcome 时原样返回。

    输出里有智能应用控制拦截加载的特征时，先补一行 ``SAC_MODULE_BLOCKED`` 说明（``app.runtime.sac``）：
    否则模型只看到 ``DLL load failed``，会反复重装或引导用户关掉 SAC。
    """
    text = with_sac_notice(text)
    line = shell_end_line(outcome_of(result))
    return f"{text}\n{line}" if line else text


def outcome_from_error(error: BaseException) -> Outcome | None:
    """宿主错误体顶层的 outcome（超时、进程没起来）；其余错误、老宿主没有这个字段时为 None。"""
    if not isinstance(error, httpx.HTTPStatusError):
        return None
    try:
        body = error.response.json()
    except ValueError:
        return None
    return outcome_of(body) if isinstance(body, dict) else None


def append_error_shell_end(text: str, error: BaseException) -> str:
    """失败回执末尾补 ``[shell_end reason=timeout|spawn_failed …]``；宿主没给 outcome 时原样返回。"""
    line = shell_end_line(outcome_from_error(error))
    return f"{text}\n{line}" if line else text


def local_outcome(reason: str) -> Outcome:
    """sidecar 自己知道的结束原因（后台等待被用户取消 / 被应用退出打断），退出码未知。"""
    return {
        SHELL_END_LINE_REASON: reason,
        SHELL_END_LINE_CODE: None,
        SHELL_END_LINE_CODE_SOURCE: SHELL_END_CODE_SOURCE_UNAVAILABLE,
    }


def append_outcome(text: str, outcome: Outcome | None) -> str:
    """在正文末尾追加给定 outcome 的 ``[shell_end …]``；没有时原样返回。"""
    line = shell_end_line(outcome)
    return f"{text}\n{line}" if line else text


_LINE_OPEN = f"[{SHELL_END_LINE_TAG} "
_PATTERN_PREFIX = f" {SHELL_END_LINE_PATTERN}="
_INT_KEYS = (SHELL_END_LINE_WAIT_SECS, SHELL_END_LINE_LAST_NATIVE_CODE)


def _to_int(value: str | None) -> int | None:
    if value is None:
        return None
    try:
        return int(value)
    except ValueError:
        return None


def parse_shell_end_line(line: str) -> Outcome | None:
    """``shell_end_line`` 的逆运算：一行 ``[shell_end …]`` → 与宿主 outcome 同形的 dict；不是这种行（或缺 reason）为 None。

    缺省的可选键不出现（与宿主的 ``skip_serializing_if`` 一致），故 ``parse(shell_end_line(o)) == o``。
    """
    text = line.strip()
    if not text.startswith(_LINE_OPEN) or not text.endswith("]"):
        return None
    body = f" {text[len(_LINE_OPEN) : -1]}"
    pattern = ""
    at = body.find(_PATTERN_PREFIX)
    if at >= 0:
        pattern = body[at + len(_PATTERN_PREFIX) :]
        body = body[:at]
    fields = dict(pair.split("=", 1) for pair in body.split() if "=" in pair and not pair.startswith("="))
    reason = fields.get(SHELL_END_LINE_REASON)
    if not reason:
        return None
    outcome: Outcome = {
        SHELL_END_LINE_REASON: reason,
        SHELL_END_LINE_CODE: _to_int(fields.get(SHELL_END_LINE_CODE)),
        SHELL_END_LINE_CODE_SOURCE: fields.get(SHELL_END_LINE_CODE_SOURCE) or SHELL_END_CODE_SOURCE_UNAVAILABLE,
    }
    for key in _INT_KEYS:
        value = _to_int(fields.get(key))
        if value is not None:
            outcome[key] = value
    if fields.get(SHELL_END_LINE_SUSPECTED_FAILURE) == SHELL_END_LINE_TRUE:
        outcome[SHELL_END_LINE_SUSPECTED_FAILURE] = True
    if fields.get(SHELL_END_LINE_HINT):
        outcome[SHELL_END_LINE_HINT] = fields[SHELL_END_LINE_HINT]
    if pattern:
        outcome[SHELL_END_LINE_PATTERN] = pattern
    return outcome


def find_shell_end(text: str) -> Outcome | None:
    """整段工具结果里最后一行 ``[shell_end …]``（sidecar 自己追加在末尾的那行）解析出的 outcome。"""
    for line in reversed(text.splitlines()):
        outcome = parse_shell_end_line(line)
        if outcome is not None:
            return outcome
    return None
