"""terminal 回执里给模型看的补充提示（不走 i18n）。"""

from __future__ import annotations

import re

# 命令非零退出（或退出码 0 但宿主判为疑似失败）、stderr 里是「文件或目录不存在」类错误时追加的提示。
# 覆盖 Python、POSIX shell、PowerShell（英文 / 中文）与 Windows 中文系统消息，大小写不敏感。
PATH_NOT_FOUND_PATTERNS: tuple[str, ...] = (
    r"FileNotFoundError",
    r"No such file or directory",
    r"Cannot find path",
    r"找不到路径",
    r"系统找不到指定的路径",
    r"系统找不到指定的文件",
)
PATH_NOT_FOUND_RE = re.compile("|".join(PATH_NOT_FOUND_PATTERNS), re.IGNORECASE)
PATH_NOT_FOUND_HINT = (
    "[hint] 路径不存在：先用 Test-Path / os.path.isdir 确认目标路径，必要时先创建目录；不要原样重跑同一条命令。"
)

# PowerShell oneshot 里原生命令失败、但退出码仍为 0 时（宿主 outcome 带 last_native_code）紧跟
# ``[exit_code: 0]`` 的说明。bare_exit：脚本判了失败却用不带码的 ``exit`` 结束；native_masked：后面的语句成功了。
NATIVE_MASKED_NOTE = "[last native exit_code: {code}; later statements succeeded, so exit_code is 0]"
# 宿主 outcome 带 hint=cd_failed（Agent 的 cd 失败停下了这一行，退出码 1 是真实的）时紧跟退出码的说明。
CD_FAILED_NOTE = (
    "[cd failed, so the rest of this command line was not run; the shell session is still usable. "
    "Check the path and run the remaining commands again]"
)
BARE_EXIT_NOTE = (
    "[last native exit_code: {code}; the script ended with a bare `exit`, so exit_code is 0 "
    "but the command most likely failed; use `exit $LASTEXITCODE` to keep the real code]"
)
