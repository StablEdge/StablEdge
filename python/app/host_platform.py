"""宿主平台判断：提示词和工具说明按平台取文字时问这里。

只区分「是不是 Linux」：其它平台一律用原有文字。取文字的地方都调 :func:`is_linux`，
测试替换 :func:`current_platform` 就能让整条提示词管线按另一个平台出文字。
"""

from __future__ import annotations

import sys

#: ``sys.platform`` 在 Linux 上的取值前缀（历史上有过 ``linux2``）。
LINUX_PLATFORM_PREFIX = "linux"


def current_platform() -> str:
    """本进程所在平台，取值同 ``sys.platform``。"""
    return sys.platform


def is_linux(platform: str | None = None) -> bool:
    """``platform``（同 ``sys.platform``）是不是 Linux；不传时按本进程所在平台。"""
    return (current_platform() if platform is None else platform).startswith(LINUX_PLATFORM_PREFIX)
