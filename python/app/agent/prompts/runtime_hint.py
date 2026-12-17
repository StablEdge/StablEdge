"""Runtime environment hint — OS and shell type.

本地工作区时报告宿主 OS;激活 SSH 远程工作区时报告远端系统
(由 Rust 网关经 `/secure/config/scope` 下发 `workspace_kind` / `remote_os`),
避免模型误以为命令 / 文件操作发生在宿主本机。

Windows 上 terminal.execute 每条命令都可用 ``shell`` 参数选 PowerShell 或 CMD（Rust
``resolve_shell``），这一行写出默认 shell 并说明两者都能用；macOS / Linux 只有 bash/zsh。
"""

from __future__ import annotations

import platform

#: scope 响应中 SSH 远程工作区的 kind 值(与 Rust `WORKSPACE_KIND_SSH` 对齐)。
WORKSPACE_KIND_SSH = "ssh"

#: 远端 OS 未探测到时网关下发的占位值(与 Rust `REMOTE_OS_UNKNOWN` 对齐)。
REMOTE_OS_UNKNOWN = "unknown"
SHELL_CMD = "cmd"
SHELL_POWERSHELL = "power_shell"
_SHELL_LABELS = {SHELL_CMD: "CMD", SHELL_POWERSHELL: "PowerShell"}
_OS_WINDOWS = "windows"
_OS_DARWIN = "darwin"
_OS_LINUX = "linux"
_OS_UNKNOWN = "Unknown"

_WINDOWS_SHELL_HINT = (
    "Default shell: {label}. terminal.execute accepts PowerShell or CMD per command via shell "
    '("power_shell" / "cmd"); use the syntax of the shell you run.'
)
_WINDOWS_SHELL_UNKNOWN_HINT = (
    "Default shell could not be read; pass shell (PowerShell or CMD) explicitly in terminal.execute and use its syntax."
)
_POSIX_SHELL_HINT = "Shell: bash/zsh; use POSIX shell syntax in terminal.execute."
_OTHER_SHELL_HINT = "Use the command syntax that matches this platform."
_LOCAL_TEMPLATE = "[Runtime: {version}. {shell_hint}]"
_REMOTE_TEMPLATE = (
    "[Runtime: SSH remote workspace on {os_label}. terminal and file tools act on the remote server with "
    "bash/sh syntax.{root_part} The local host ({host}) only runs this app, not your commands.]"
)
_REMOTE_OS_FALLBACK = "a Unix-like system (type not detected; treat it as Linux)"
_REMOTE_ROOT_PART = " Remote project root: {root} (POSIX paths)."


def _local_runtime_hint(default_shell: str | None = None) -> str:
    system = platform.system() or _OS_UNKNOWN
    release = platform.release() or ""
    version = f"{system} {release}".strip()

    lowered = system.lower()
    if lowered == _OS_WINDOWS:
        label = _SHELL_LABELS.get(default_shell or "")
        shell_hint = _WINDOWS_SHELL_HINT.format(label=label) if label else _WINDOWS_SHELL_UNKNOWN_HINT
    elif lowered in {_OS_LINUX, _OS_DARWIN}:
        shell_hint = _POSIX_SHELL_HINT
    else:
        shell_hint = _OTHER_SHELL_HINT

    # 运行时提示属于每次 Agent iteration 重建的 system prefix。这里禁止注入
    # 当前时间等逐轮变化的数据，否则会从 system 起点击穿后续 tools/history 的
    # provider prompt cache。需要时间信息的任务应由动态消息或专用工具提供。
    return _LOCAL_TEMPLATE.format(version=version, shell_hint=shell_hint)


def get_runtime_hint() -> str:
    """同步回退提示；无法访问 Host 配置时不猜测 Windows 默认 shell。"""
    return _local_runtime_hint()


def _remote_runtime_hint(remote_os: str, remote_root: str) -> str:
    host = f"{platform.system()} {platform.release()}".strip() or _OS_UNKNOWN
    os_label = remote_os if remote_os and remote_os != REMOTE_OS_UNKNOWN else _REMOTE_OS_FALLBACK
    root_part = _REMOTE_ROOT_PART.format(root=remote_root) if remote_root else ""
    return _REMOTE_TEMPLATE.format(os_label=os_label, root_part=root_part, host=host)


def remote_runtime_hint(info: dict) -> str:
    """SSH 远程工作区的运行环境提示；本地工作区返回空串。"""
    if info.get("workspace_kind") != WORKSPACE_KIND_SSH:
        return ""
    return _remote_runtime_hint(info.get("remote_os") or "", info.get("remote_root") or "")


async def _scope_info() -> dict:
    try:
        from app.agent.prompts.scope_hint import get_cached_scope

        return await get_cached_scope()
    except Exception:
        return {}


async def get_runtime_hint_async() -> str:
    """按当前激活工作区返回运行环境提示(远程感知版)。

    scope 获取失败(单测 / 网关未就绪)时回退到宿主本地提示。
    """
    info = await _scope_info()
    return remote_runtime_hint(info) or _local_runtime_hint(info.get("default_shell"))


async def get_local_runtime_hint_async() -> str:
    """只描述本机的运行环境提示；SSH 工作区的远端环境随用户消息 head 的 scope 发送。"""
    info = await _scope_info()
    if info.get("workspace_kind") == WORKSPACE_KIND_SSH:
        return ""
    return _local_runtime_hint(info.get("default_shell"))
