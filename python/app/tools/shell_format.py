"""terminal 工具返回给模型的文本格式：只依赖宿主返回的结果字典，不碰会话状态。"""

from __future__ import annotations

from app.ipc.generated_constants import (
    SHELL_END_HINT_BARE_EXIT,
    SHELL_END_HINT_CD_FAILED,
    SHELL_END_LINE_HINT,
    SHELL_END_LINE_LAST_NATIVE_CODE,
    SHELL_END_LINE_SUSPECTED_FAILURE,
)
from app.tools.shell_format_constants import (
    BARE_EXIT_NOTE,
    CD_FAILED_NOTE,
    NATIVE_MASKED_NOTE,
    PATH_NOT_FOUND_HINT,
    PATH_NOT_FOUND_RE,
)
from app.tools.shell_outcome import append_shell_end, outcome_of

ONESHOT_TRUNCATED_NOTE = "[output was truncated]"
ONESHOT_SPILLED_NOTE = (
    "[output truncated: stdout 共 {stdout_bytes} 字节、stderr 共 {stderr_bytes} 字节，上面只保留了开头和末尾，中间已省略。"
    "完整输出已保存到 {log_path}。需要被截掉的内容时，"
    '用 text_file(action="search", path=<该文件>, query=<关键词>, context=<行数>) 按关键词定位，'
    '或用 text_file(action="read", path=<该文件>, offset=..., limit=...) 分段读取；'
    "该文件只读，不要用 terminal 去 cat / type / Get-Content，命令通道无权访问这个目录，也不要为看完整输出重跑命令]"
)
LOG_READ_HINT = (
    "需要更早的输出时，用 text_file 的 search / read 检索日志文件 {log_path}（只读；不要用 terminal 读取该目录）"
)


def format_oneshot(result: dict) -> str:
    parts = []
    stdout = result.get("stdout", "").strip()
    stderr = result.get("stderr", "").strip()
    if stdout:
        parts.append(f"[stdout]\n{stdout}")
    if stderr:
        parts.append(f"[stderr]\n{stderr}")
    parts.append(f"[exit_code: {result.get('exit_code', -1)}]")
    if native_note := _native_code_note(result):
        parts.append(native_note)
    if _cd_failed(result):
        parts.append(CD_FAILED_NOTE)
    log_path = result.get("log_path")
    if log_path:
        parts.append(
            ONESHOT_SPILLED_NOTE.format(
                stdout_bytes=result.get("stdout_total_bytes", 0),
                stderr_bytes=result.get("stderr_total_bytes", 0),
                log_path=log_path,
            )
        )
    elif result.get("truncated"):
        parts.append(ONESHOT_TRUNCATED_NOTE)
    if _path_not_found(result, stderr):
        parts.append(PATH_NOT_FOUND_HINT)
    return append_shell_end("\n".join(parts) if parts else "[no output, exit_code: 0]", result)


def _native_code_note(result: dict) -> str:
    """宿主给了 last_native_code（原生命令失败却退出码 0）时的说明行；老宿主 / 没有时为空串。"""
    outcome = outcome_of(result) or {}
    code = outcome.get(SHELL_END_LINE_LAST_NATIVE_CODE)
    if code is None:
        return ""
    template = BARE_EXIT_NOTE if outcome.get(SHELL_END_LINE_HINT) == SHELL_END_HINT_BARE_EXIT else NATIVE_MASKED_NOTE
    return template.format(code=int(code))


def _cd_failed(result: dict) -> bool:
    """宿主说这一行被 Agent 的 cd 失败停下了（后续命令未执行）。"""
    return (outcome_of(result) or {}).get(SHELL_END_LINE_HINT) == SHELL_END_HINT_CD_FAILED


def _path_not_found(result: dict, stderr: str) -> bool:
    """非零退出、或退出码为 0 但宿主判为疑似失败，且 stderr 是「文件或目录不存在」类错误。

    PowerShell 的非终止错误（如 ``Set-Location 不存在; 后续语句``）退出码是 0，只能靠疑似失败标记。
    """
    outcome = outcome_of(result) or {}
    failed = result.get("exit_code", -1) != 0 or bool(outcome.get(SHELL_END_LINE_SUSPECTED_FAILURE))
    return failed and bool(stderr) and PATH_NOT_FOUND_RE.search(stderr) is not None


def format_log_hint(log_path: str) -> str:
    """persistent 会话的日志检索提示；没有路径时返回空串。"""
    return LOG_READ_HINT.format(log_path=log_path) if log_path else ""


def format_read_truncated(log_path: str) -> str:
    """read 结果被截断时的提示行；有日志路径时附带检索提示。"""
    hint = format_log_hint(log_path)
    return f"[earlier output truncated; {hint}]" if hint else "[earlier output truncated]"


def format_session_status(result: dict) -> str:
    status = result.get("status", "running")
    exit_code = result.get("exit_code")
    suffix = f" exit_code={exit_code}" if exit_code is not None else ""
    return f"status={status}{suffix}"


def _command_pending_note(result: dict, wait_secs: int) -> str:
    if result.get("completed"):
        return "[shell process exited]"
    if not result.get("command_done_supported"):
        return (
            "[this shell cannot report when a command finishes (user-opened CMD / custom shell / SSH); "
            'use pattern with a keyword the command prints at the end, or until="output"]'
        )
    return f'[command still running after {wait_secs}s; call wait with until="command_done" again]'


def format_wait(
    result: dict,
    wait_secs: int,
    until_done: bool,
    cursor: int | None,
    pattern: str = "",
    waited_secs: int | None = None,
) -> str:
    parts = [format_session_status(result)]
    if waited_secs is not None:
        # 前端等待卡从这一行读实际耗时（工具调用本身不带时间戳）。
        parts.append(f"[waited: {waited_secs}s]")
    if result.get("command_done"):
        code = result.get("command_exit_code")
        # CMD 会话的兜底：回到了提示符但码读不到，不写成 None / 0。
        finished = f"exit_code: {code}" if code is not None else "exit code unavailable, check the output"
        parts.append(f"[command finished, {finished}]")
        if _cd_failed(result):
            parts.append(CD_FAILED_NOTE)
        if pattern and not result.get("matched"):
            parts.append("[pattern not seen; the shell is idle at the prompt, stop waiting]")
    elif until_done and not result.get("matched"):
        parts.append(_command_pending_note(result, wait_secs))
    if result.get("matched"):
        parts.append("[pattern matched]")
    if cursor is not None:
        parts.append(f"[cursor: {cursor}]")
    delta = (result.get("output_delta") or "").strip()
    if delta:
        parts.append(f"[output]\n{delta}")
    return append_shell_end("\n".join(parts), result)
