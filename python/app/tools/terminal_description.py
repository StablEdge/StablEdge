"""terminal 工具的 description：具体怎么调用（从 system prompt 的 <terminal_rules> 挪过来）。

system 里只留「什么时候用、不能做什么」；here-string 写法、默认超时、截断日志、常驻终端用法、
按端口查 PID、Windows 上 PowerShell / CMD 的选择都写在这里，随工具定义下发。
按名杀进程的命令清单不再列举：网关本来就拦，<host_protection> 也已写明按 PID / 端口处理。

宿主是 Linux 时 :func:`build_terminal_description` 换掉 PowerShell / CMD 那两处（文字在
`app.linux_wording`），其它平台用 ``TERMINAL_TOOL_DESCRIPTION`` 原文。
"""

from app import linux_wording
from app.host_platform import is_linux
from app.tools.shell_schema import (
    SHELL_CMD,
    SHELL_EXECUTE_DEFAULT_TIMEOUT_SECONDS,
    SHELL_EXECUTE_MAX_TIMEOUT_SECONDS,
    SHELL_POWERSHELL,
)
from app.tools.terminal_log_constants import TERMINAL_LOG_RELATIVE_DIR

TERMINAL_TOOL_SUMMARY = (
    "Unified terminal tool. Execute one-shot commands or create persistent sessions; "
    "wait/read their output, write interactive input, and kill sessions when needed."
)

_SHELL_CHOICE = f"""\
Shell choice (Windows):
- Each command may pick shell="{SHELL_POWERSHELL}" or shell="{SHELL_CMD}"; without shell the user's \
default shell is used. Use the syntax of the shell that runs the command.
- Prefer CMD when PowerShell quoting or escaping gets in the way, for .bat / .cmd files or %VAR% variables.
- Under PowerShell, python -c with nested quotes is blocked. Use a single-quoted here-string \
(@'...'@ | python -), run it through shell="{SHELL_CMD}", or write a file and pass script_path."""

_EXECUTE = f"""\
execute:
- oneshot waits up to timeout seconds (default {SHELL_EXECUTE_DEFAULT_TIMEOUT_SECONDS}, \
max {SHELL_EXECUTE_MAX_TIMEOUT_SECONDS}); raise it for CUDA, installs, downloads and builds.
- Long output returns only its head and tail plus the log path (oneshot-<call id>.txt under \
{TERMINAL_LOG_RELATIVE_DIR}); read it with text_file instead of re-running the command.
- script_path runs a .py / .js / .mjs / .cjs / .sh file for long or quote-heavy scripts."""

_PERSISTENT = """\
Persistent sessions (mode="persistent") return a shell_id; use them for servers and long jobs.
- wait: terminal(action="wait", shell_id=..., pattern=..., until="command_done") returns on output, a pattern \
hit, exit or timeout; pattern is plain text, not a regex.
- background: add background=true for unknown durations; the result is delivered later. Never poll with \
foreground waits.
- read: status and recent output.
- write: sends a line of input.
- kill: terminal(action="kill", shell_id=...) ends the session; its log stays in terminal_log."""

_PROCESS_CLEANUP = """\
Process cleanup: killing by name ends this conversation and the gateway blocks it. Confirm the PID is one \
you started, then kill by PID or port:
- PowerShell: Get-NetTCPConnection -LocalPort <port> | Select-Object -ExpandProperty OwningProcess, \
then Stop-Process -Id <pid>.
- CMD: netstat -ano | findstr :<port>, then taskkill /PID <pid> /T /F.
- SSH / bash: ss -ltnp | grep <port> or lsof -i :<port>, then kill <pid>."""

TERMINAL_TOOL_DESCRIPTION = "\n\n".join([TERMINAL_TOOL_SUMMARY, _SHELL_CHOICE, _EXECUTE, _PERSISTENT, _PROCESS_CLEANUP])


def build_terminal_description(platform: str | None = None) -> str:
    """terminal 工具在 ``platform``（同 ``sys.platform``，不传按本机）上的 description。"""
    if not is_linux(platform):
        return TERMINAL_TOOL_DESCRIPTION
    cleanup = linux_wording.replace_lines(_PROCESS_CLEANUP, linux_wording.PROCESS_CLEANUP_LINES)
    return "\n\n".join([TERMINAL_TOOL_SUMMARY, linux_wording.TERMINAL_SHELL_SECTION, _EXECUTE, _PERSISTENT, cleanup])


__all__ = ["TERMINAL_TOOL_DESCRIPTION", "TERMINAL_TOOL_SUMMARY", "build_terminal_description"]
