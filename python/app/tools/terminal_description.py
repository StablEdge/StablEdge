"""terminal 工具的 description：具体怎么调用（从 system prompt 的 <terminal_rules> 挪过来）。

system 里只留「什么时候用、不能做什么」；here-string 写法、默认超时、截断日志、常驻终端用法、
按端口查 PID、Windows 上 PowerShell / CMD 的选择都写在这里，随工具定义下发。
按名杀进程的命令清单不再列举：网关本来就拦，<host_protection> 也已写明按 PID / 端口处理。

macOS / Linux（mac 分支，保护清单 §36）下发独立的 bash / zsh 版本：不带 PowerShell / CMD 的 Shell
选择与端口清理写法，改用 here-doc 与 lsof。按 ``sys.platform`` 在导入时定稿。
"""

import sys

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

_SHELL_POSIX = """\
Shell (macOS / Linux): commands run in bash / zsh; use POSIX syntax. For multi-line or quote-heavy Python \
use a here-doc with a quoted delimiter (python - <<'PY' ... PY) or write a file and pass script_path."""

_PROCESS_CLEANUP_POSIX = """\
Process cleanup: killing by name ends this conversation and the gateway blocks it. Confirm the PID is one \
you started, then kill by PID or port:
- Find the PID by port: lsof -nP -iTCP:<port> -sTCP:LISTEN (PID only: lsof -ti :<port>); check it with \
ps -p <pid> -o pid,command, then kill <pid>; use kill -9 <pid> only if it does not exit.
- For a process you started in the background, record $! and kill that PID."""

TERMINAL_TOOL_DESCRIPTION_WINDOWS = "\n\n".join(
    [TERMINAL_TOOL_SUMMARY, _SHELL_CHOICE, _EXECUTE, _PERSISTENT, _PROCESS_CLEANUP]
)
TERMINAL_TOOL_DESCRIPTION_POSIX = "\n\n".join(
    [TERMINAL_TOOL_SUMMARY, _SHELL_POSIX, _EXECUTE, _PERSISTENT, _PROCESS_CLEANUP_POSIX]
)
TERMINAL_TOOL_DESCRIPTION = (
    TERMINAL_TOOL_DESCRIPTION_WINDOWS if sys.platform == "win32" else TERMINAL_TOOL_DESCRIPTION_POSIX
)

__all__ = [
    "TERMINAL_TOOL_DESCRIPTION",
    "TERMINAL_TOOL_DESCRIPTION_POSIX",
    "TERMINAL_TOOL_DESCRIPTION_WINDOWS",
    "TERMINAL_TOOL_SUMMARY",
]
