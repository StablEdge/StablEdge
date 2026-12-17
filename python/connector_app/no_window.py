"""连接器起子进程时隐藏控制台窗口的唯一出口。

连接器由宿主无控制台拉起，再起自己（``--lark-worker`` / 自检探针）这类控制台程序时若不带
``CREATE_NO_WINDOW``，Windows 会给子进程配一个可见的 conhost 黑窗。连接器单独打包、不能 import
sidecar 的 ``app.process.no_window``，所以在这里保留同口径的一份；``check:host-spawn-no-window``
认这个 helper。本模块只用标准库：``build.py`` 打包前就会经 ``self_check`` 间接导入它。
"""

import sys

#: Win32 ``CREATE_NO_WINDOW``（``subprocess.CREATE_NO_WINDOW`` 只在 Windows 上存在，这里写死同值）。
CREATE_NO_WINDOW: int = 0x08000000
WINDOWS_PLATFORM = "win32"
CREATIONFLAGS_KWARG = "creationflags"


def no_window_kwargs(platform: str | None = None) -> dict[str, int]:
    """返回传给 ``subprocess.Popen`` 系列的隐藏窗口参数。

    参数:
        platform: 目标平台标识，缺省取 ``sys.platform``；单测用它覆盖两条分支。

    返回:
        Windows 下为 ``{"creationflags": CREATE_NO_WINDOW}``，其他平台为空 dict
        （``creationflags`` 在 POSIX 上必须为 0）。
    """
    if (platform or sys.platform) != WINDOWS_PLATFORM:
        return {}
    return {CREATIONFLAGS_KWARG: CREATE_NO_WINDOW}
