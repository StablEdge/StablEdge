"""子进程隐藏控制台窗口的唯一出口。

sidecar 自己没有控制台（宿主以 CREATE_NO_WINDOW 拉起），它再起 ``python.exe`` / ``taskkill`` 这类
控制台程序时若不带 ``CREATE_NO_WINDOW``，Windows 会给子进程新配一个可见的 conhost 黑窗。所有
``subprocess.*`` / ``asyncio.create_subprocess_*`` 调用都展开 ``**no_window_kwargs()``，
``check:host-spawn-no-window`` 只认这个 helper（或显式的 ``creationflags=...NO_WINDOW``）。

不要与 ``DETACHED_PROCESS`` / ``CREATE_NEW_CONSOLE`` 同用：前者会让 ``CREATE_NO_WINDOW`` 失效，
后者直接弹新控制台。非 Windows 平台没有这个概念，返回空 dict（``creationflags`` 在 POSIX 上必须为 0）。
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
        Windows 下为 ``{"creationflags": CREATE_NO_WINDOW}``，其他平台为空 dict。
    """
    if (platform or sys.platform) != WINDOWS_PLATFORM:
        return {}
    return {CREATIONFLAGS_KWARG: CREATE_NO_WINDOW}
