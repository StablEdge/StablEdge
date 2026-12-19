"""secret_env 工具里「本机命令怎么引用密钥」的说法，按宿主平台的 shell 给。

Windows 上本机命令跑在 PowerShell 或 CMD 里，Linux 上跑在 bash 里，引用环境变量的写法不同。
SSH 远端的写法（sh / Windows PowerShell）与宿主平台无关，留在 `secret_env_tool` 原处。
"""

from __future__ import annotations

from collections.abc import Sequence

from app import linux_wording
from app.host_platform import is_linux
from app.primitives.tools import BaseTool


def local_reference(names: Sequence[str]) -> str:
    """录入成功后告诉模型本机命令里怎么引用这些密钥；接在「terminal(...)，」后面，以分号收尾。"""
    if is_linux():
        return linux_wording.secret_env_local_reference(names)
    refs = "、".join(f"$env:{name}" for name in names)
    return f"命令里用 {refs}（PowerShell）或 %NAME%（CMD）引用；"


def with_local_shell_wording(tool: BaseTool) -> BaseTool:
    """宿主是 Linux 时把工具说明里本机引用密钥的写法换成 bash 的；其它平台原样返回。"""
    if is_linux():
        tool.description = linux_wording.secret_env_description(tool.description)
    return tool
