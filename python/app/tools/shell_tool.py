"""Shell execution tool — runs CMD/PowerShell via Rust Security Gateway.

All shell commands are routed through the Rust Security Gateway, which enforces
access scope (Restricted/Full) and blocks dangerous commands in Restricted mode.

两种模式：
- ``mode="oneshot"``（默认）：一次性执行，等待完成 / 超时后回收进程，返回
  stdout/stderr/exit_code。适合短命令。
- ``mode="persistent"``：创建带 ``shell_id`` 的常驻 terminal session，立即返回，
  不等待结束。适合下载 / 安装 / dev server / 训练 / 构建等长任务，配合
  ``shell_wait`` / ``shell_read`` / ``shell_write`` / ``shell_kill`` 观察与控制。
"""

import sys
import time
import uuid
from typing import Any

from pydantic import BaseModel

from app.config import config
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool
from app.runtime.context import current_stream_id, current_thread_id, current_tool_call_id, fs_scope_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools import terminal_background
from app.tools.delegate_background_launch import stream_key
from app.tools.secret_env_tool import run_with_token_grant
from app.tools.shell_format import format_oneshot, format_read_truncated, format_session_status, format_wait
from app.tools.shell_outcome import append_error_shell_end, append_shell_end
from app.tools.shell_schema import (
    MODE_ONESHOT,
    MODE_PERSISTENT,
    SHELL_EXECUTE_DEFAULT_TIMEOUT_SECONDS,
    SHELL_EXECUTE_MAX_TIMEOUT_SECONDS,
    SHELL_WAIT_DEFAULT_TIMEOUT_SECONDS,
    VALID_SHELLS,
    WAIT_UNTIL_COMMAND_DONE,
    WAIT_UNTIL_OUTPUT,
    TerminalInput,
)
from app.tools.shell_script import SCRIPT_COMMAND_LABEL, script_command
from app.tools.shell_timeout import execute_error, kill_error, wait_error
from app.tools.terminal_description import TERMINAL_TOOL_DESCRIPTION

# shell_wait 的默认 from_cursor：每个 shell_id 记住最近一次返回 cursor，
# 让重复调用真正等待下一段输出，而不是每次从 0 开始立即返回旧内容。
_SHELL_WAIT_CURSORS: dict[str, int] = {}
# 创建时宿主给出的日志路径；read 的结果里没有这个字段，截断提示靠它给出真实路径。
_SHELL_LOG_PATHS: dict[str, str] = {}


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _format_persistent(result: dict) -> str:
    shell_id = result.get("shell_id", "")
    status = result.get("status", "running")
    recent = (result.get("recent_output") or "").strip()
    log_path = str(result.get("log_path") or "")
    if shell_id:
        _SHELL_WAIT_CURSORS[shell_id] = int(result.get("cursor") or 0)
        if log_path:
            _SHELL_LOG_PATHS[shell_id] = log_path
    parts = [
        f"[persistent terminal created] shell_id={shell_id} status={status}",
        "用 terminal 的 wait/read action 观察输出，write 发送输入，kill 结束。",
    ]
    if log_path:
        parts.append(f"[log_path] {log_path}")
    if recent:
        parts.append(f"[recent_output]\n{recent}")
    return append_shell_end("\n".join(parts), result)


async def _shell_execute(
    command: str,
    action_name: str,
    timeout: int = SHELL_EXECUTE_DEFAULT_TIMEOUT_SECONDS,
    mode: str = MODE_ONESHOT,
    shell: str = "",
    working_directory: str = "",
    secret_env: list[str] | None = None,
    script_path: str = "",
    secret_group: list[str] | None = None,
) -> str:
    """执行系统命令行命令（运行代码 / 装包 / 脚本 / git 的统一入口）。

    Windows 使用用户在「设置 > 系统」中选择的当前默认 shell；Linux/macOS 使用 bash。
    本应用已**内置 Python、Node、Git**，并为本工具预置好 PATH，因此可以直接：
    - 运行 Python：简单单行可用 `python -c "..."`；PowerShell 下包含多行或嵌套引号的短脚本，
      用单引号 here-string 管道：`@'` 换行、Python 代码、换行 `'@ | python -`。
      PowerShell 不支持 POSIX 的 `\"` 引号转义。长脚本先用 text_file 写成文件，再用 script_path 执行。
    - 安装第三方库：`python -m pip install <包名>`（如 `python -m pip install python-pptx`）
    - 运行 Node / 前端工具链：`node script.js`、`npm install`、`npx <工具>`
    - 版本控制：`git status`、`git diff` 等

    无需查找系统 Python / Node 或检查 PATH——直接调用即可命中内置运行时。
    遇到 ModuleNotFoundError 时，先 `python -m pip install <包名>` 再重试。

    在多项目联调工作区中，通过 ``working_directory="成员名:/"`` 指定命令所属
    项目；宿主会按成员类型自动在本机或对应 SSH 主机执行。SSH 成员使用远端
    bash/sh 语法及远端自身环境，``shell`` 参数不生效。

    Args:
        command: 要执行的命令。
        action_name: 本次命令用途展示名，15 个中文或 10 个英文单词以内（如 "运行单元测试"）。
        timeout: oneshot 模式最长执行时间，单位秒（默认 60，最大 3600）。下载 CUDA、
            安装大型依赖、构建项目等长任务应主动设置更大的 timeout，避免命令提前超时。
        mode: "oneshot"（默认，一次性执行后返回结果）或 "persistent"（创建常驻
            terminal session，立即返回 shell_id，再用 terminal.wait/read 观察）。
            下载 / 安装 / dev server / 训练 / 构建等长任务优先用 "persistent"。
        shell: 仅 Windows 生效，每条命令可自选 "power_shell" 或 "cmd"；留空用「设置 > 系统」的默认 shell。
            PowerShell 引号 / 转义麻烦、批处理式命令、.bat 文件、%VAR% 变量时适合选 cmd。
            PowerShell 下嵌套引号的 python -c 会被拦截，可改用 cmd 或 here-string（见 TERMINAL_TOOL_DESCRIPTION）。
        working_directory: 可选工作目录。联调组中应传 ``成员名:/`` 或
            ``成员名:/相对目录``，以明确选择本地/SSH 项目；联调组中应显式填写，
            避免成员间路径歧义。
        secret_env: 要注入的密钥环境变量名（本地与 SSH 远端 oneshot）。命令里按 shell 语法引用（PowerShell
            ``$env:NAME``、CMD ``%NAME%``、远端 sh ``$NAME``），不要把密钥写进命令；远端每台主机首次需用户确认。
        secret_group: 整组注入的密钥组名（Q-84），由宿主展开成成员变量，与 secret_env 合并去重。
        script_path: 代替 command 执行一个脚本文件，按扩展名选解释器，回执首行写出实际命令。

    oneshot 返回 stdout、stderr 和 exit code；persistent 返回 shell_id 和初始输出。
    """
    proxy = _proxy()
    label = ""
    if script_path:
        command, error = await script_command(proxy, script_path, fs_scope_thread_id())
        if error:
            return error
        label = SCRIPT_COMMAND_LABEL.format(command=command) + "\n"
    normalized_mode = MODE_PERSISTENT if mode == MODE_PERSISTENT else MODE_ONESHOT
    normalized_shell = shell if shell in VALID_SHELLS else None
    secrets = {"secret_env": secret_env, "secret_group": secret_group}
    extra: dict[str, Any] = {key: value for key, value in secrets.items() if value}
    try:
        # 代码托管令牌首次注入要用户授权：宿主拒绝时弹卡，确认后重试一次（方案 §13.3）。
        result = await run_with_token_grant(
            lambda: proxy.shell_execute(
                command,
                min(timeout, SHELL_EXECUTE_MAX_TIMEOUT_SECONDS),
                thread_id=fs_scope_thread_id(),
                mode=normalized_mode,
                shell=normalized_shell,
                working_directory=working_directory or None,
                # 宿主按工具调用 id 登记执行期实时输出，对话里的终端卡片据此边跑边显示。
                live_id=current_tool_call_id.get() or None,
                **extra,
            ),
            secret_env,
            secret_group,
        )
        if isinstance(result, str):
            return label + result
        if result.get("mode") == MODE_PERSISTENT or result.get("shell_id"):
            return label + _format_persistent(result)
        return label + format_oneshot(result)
    except Exception as e:
        return append_error_shell_end(execute_error(e, timeout), e)


#: 说明里的 Windows 写法 → macOS / Linux（bash / zsh）写法。Windows 上原文不动。
_POSIX_DOC_REPLACEMENTS = (
    (
        "；PowerShell 下包含多行或嵌套引号的短脚本，\n"
        "      用单引号 here-string 管道：`@'` 换行、Python 代码、换行 `'@ | python -`。\n"
        # docstring 里的 `\"` 不是原始字符串，运行期就是一个双引号。
        '      PowerShell 不支持 POSIX 的 `"` 引号转义。',
        "；bash / zsh 下包含多行或嵌套引号的短脚本，\n"
        "      用带引号定界符的 here-doc：`python - <<'PY'` 换行、Python 代码、换行 `PY`。",
    ),
    (
        "（PowerShell\n            ``$env:NAME``、CMD ``%NAME%``、远端 sh ``$NAME``）",
        '（bash / zsh\n            ``"$NAME"``、远端 sh ``$NAME``）',
    ),
)


def _posix_doc(doc: str) -> str:
    for windows, posix in _POSIX_DOC_REPLACEMENTS:
        doc = doc.replace(windows, posix)
    return doc


#: Windows 原文（测试用来核对替换锚点仍然存在）。
_SHELL_EXECUTE_DOC_WINDOWS = _shell_execute.__doc__ or ""

if sys.platform != "win32":
    _shell_execute.__doc__ = _posix_doc(_SHELL_EXECUTE_DOC_WINDOWS)


def _remember_cursor(shell_id: str, result: dict) -> int | None:
    cursor = result.get("cursor")
    if cursor is None:
        return None
    value = int(cursor)
    _SHELL_WAIT_CURSORS[shell_id] = value
    return value


async def _shell_wait_background(
    shell_id: str,
    timeout: int | None,
    pattern: str,
    from_cursor: int,
    until: str,
    action_name: str,
    meta: dict[str, Any],
) -> str:
    worker_id = current_tool_call_id.get() or f"terminal-{uuid.uuid4().hex}"
    parent_thread_id = current_thread_id.get() or ""
    return await terminal_background.start(
        _proxy(),
        shell_id=shell_id,
        pattern=pattern,
        until=until,
        timeout=timeout or terminal_background.TERMINAL_BACKGROUND_MAX_TIMEOUT_SECONDS,
        from_cursor=from_cursor if from_cursor >= 0 else _SHELL_WAIT_CURSORS.get(shell_id, 0),
        title=action_name or f"等待终端 {shell_id}",
        worker_id=worker_id,
        parent_thread_id=parent_thread_id,
        stream_id=stream_key(current_stream_id.get(), parent_thread_id),
        meta=meta,
        fs_thread_id=fs_scope_thread_id() or None,
        remember_cursor=_remember_cursor,
        format_sync=lambda result: format_wait(
            result, terminal_background.PROBE_SECONDS, until == WAIT_UNTIL_COMMAND_DONE, result.get("cursor"), pattern
        ),
    )


async def _shell_wait(
    shell_id: str,
    timeout: int | None = SHELL_WAIT_DEFAULT_TIMEOUT_SECONDS,
    pattern: str = "",
    from_cursor: int = -1,
    until: str = WAIT_UNTIL_OUTPUT,
) -> str:
    """等待一个常驻 terminal session（由 shell_execute(mode="persistent") 创建）。

    默认在以下任一条件满足或超时时返回：进程结束、产生新输出、命中 pattern。
    ``until="command_done"`` 时只在当前命令跑完（或超时）时返回。
    适合「等下载/安装/构建完成」「等 dev server 打印就绪日志」等场景，可多次调用
    持续观察同一进程，无需把长任务塞进一次 oneshot 超时里。

    Args:
        shell_id: shell_execute(mode="persistent") 返回的 session id。
        timeout: 本次最长等待秒数（默认 30，最大 3600）。
        pattern: 可选。出现该子串即提前返回（如就绪日志关键字），不支持正则；命令已回到
            提示符时不再等它。在去除 ANSI 控制序列后的文本上匹配，并排除 agent 写入
            命令本身的回显；仍建议选只会出现在真实输出里的关键字。
        from_cursor: 可选。传入上次返回的 cursor 可从该位置继续等待；默认 -1
            表示使用工具记住的该 shell 最近 cursor。
        until: "output"（默认）或 "command_done"（等当前命令跑完）。

    Returns 状态、exit code、本次新增输出片段与 cursor。
    """
    proxy = _proxy()
    start_cursor = from_cursor if from_cursor >= 0 else _SHELL_WAIT_CURSORS.get(shell_id, 0)
    wait_secs = min(timeout or SHELL_WAIT_DEFAULT_TIMEOUT_SECONDS, SHELL_EXECUTE_MAX_TIMEOUT_SECONDS)
    until_done = until == WAIT_UNTIL_COMMAND_DONE
    started = time.monotonic()
    try:
        result = await proxy.terminal_wait(
            shell_id,
            wait_secs,
            pattern=pattern or None,
            from_cursor=start_cursor,
            until=WAIT_UNTIL_COMMAND_DONE if until_done else None,
            thread_id=fs_scope_thread_id() or None,
        )
        cursor = _remember_cursor(shell_id, result)
        waited = round(time.monotonic() - started)
        return format_wait(result, wait_secs, until_done, cursor, pattern, waited)
    except Exception as e:
        return wait_error(shell_id, e)


async def _shell_read(shell_id: str) -> str:
    """读取一个常驻 terminal session 的当前状态与最近输出尾部。

    Args:
        shell_id: 目标 session id。

    Returns 状态、exit code 与最近输出。
    """
    proxy = _proxy()
    try:
        result = await proxy.terminal_read(shell_id, thread_id=fs_scope_thread_id() or None)
        cursor = _remember_cursor(shell_id, result)
        parts = [format_session_status(result)]
        if cursor is not None:
            parts.append(f"[cursor: {cursor}]")
        output = (result.get("output") or "").strip()
        if output:
            parts.append(f"[output]\n{output}")
        if result.get("truncated"):
            parts.append(format_read_truncated(_SHELL_LOG_PATHS.get(shell_id, "")))
        return append_shell_end("\n".join(parts), result)
    except Exception as e:
        return f"[error] {e}"


async def _shell_write(shell_id: str, input: str, action_name: str) -> str:
    """向一个常驻 terminal session 写入一行输入（自动补换行）。

    可用于回答交互式提示（如 y/n）或在保持的 shell 里继续执行命令。
    对用户创建的 terminal 写入需要用户授权；agent 默认只能写自己创建的 session，
    专注模式下用户把终端交给了本对话时也能写。
    宿主会按目标 shell 统一回车键（Windows PowerShell/cmd 用 CR），不会发送 Ctrl+C。

    Args:
        shell_id: 目标 session id。
        input: 要写入的内容（无需手动加换行，\\n 与 \\r 均可）。
        action_name: 本次写入用途展示名。

    Returns 写入结果。
    """
    proxy = _proxy()
    try:
        data = input if input.endswith(("\n", "\r")) else f"{input}\n"
        await proxy.terminal_write(shell_id, data, thread_id=fs_scope_thread_id() or None)
        return f"[written to {shell_id}]"
    except Exception as e:
        return f"[error] {e}"


async def _shell_kill(shell_id: str, action_name: str) -> str:
    """结束一个常驻 terminal session 的进程。

    日志文件保留在工作区 `.stabledge/.cache/terminal_log/<shell_id>.txt`，可用 text_file 的
    search / read 只读检索（terminal 命令无权访问该目录）。
    对用户创建的 terminal 关闭需要用户授权；agent 默认只能关闭自己创建的 session。

    Args:
        shell_id: 目标 session id。
        action_name: 本次操作用途展示名。

    Returns 关闭结果。
    """
    proxy = _proxy()
    try:
        result = await proxy.terminal_kill(shell_id, thread_id=fs_scope_thread_id() or None)
        _SHELL_WAIT_CURSORS.pop(shell_id, None)
        return append_shell_end(f"[killed {shell_id}]", result)
    except Exception as e:
        return kill_error(shell_id, e, _SHELL_WAIT_CURSORS)


class TerminalTool(BaseTool):
    """Execute commands and control persistent terminal sessions."""

    name: str = "terminal"
    description: str = TERMINAL_TOOL_DESCRIPTION
    args_schema: type[BaseModel] = TerminalInput

    @property
    def tool_call_schema(self) -> type[BaseModel]:
        return TerminalInput

    def _parse_input(self, tool_input: str | dict, tool_call_id: str | None) -> str | dict[str, Any]:
        if isinstance(tool_input, str):
            raise ValueError("terminal requires an object input with an action")
        return TerminalInput.model_validate(tool_input).root.model_dump()

    def _run(self, **kwargs: Any) -> str:
        raise NotImplementedError("terminal is async-only")

    async def _arun(
        self,
        action: str,
        config: RunnableConfig = None,  # type: ignore[assignment]
        **kwargs: Any,
    ) -> str:
        if action == "wait" and kwargs.get("background"):
            return await _shell_wait_background(
                kwargs["shell_id"],
                kwargs["timeout"],
                kwargs["pattern"],
                kwargs["from_cursor"],
                kwargs["until"],
                kwargs["action_name"],
                (config or {}).get("metadata") or {},
            )
        if action == "execute":
            # 入参已经 TerminalExecuteInput 校验，字段与 _shell_execute 的形参一一对应。
            return await _shell_execute(**kwargs)
        if action == "wait":
            return await _shell_wait(
                kwargs["shell_id"],
                kwargs["timeout"],
                kwargs["pattern"],
                kwargs["from_cursor"],
                kwargs["until"],
            )
        if action == "read":
            return await _shell_read(kwargs["shell_id"])
        if action == "write":
            return await _shell_write(kwargs["shell_id"], kwargs["input"], kwargs["action_name"])
        if action == "kill":
            return await _shell_kill(kwargs["shell_id"], kwargs["action_name"])
        raise ValueError(f"Unsupported terminal action: {action}")


terminal = TerminalTool()

ALL_SHELL_TOOLS = [terminal]
