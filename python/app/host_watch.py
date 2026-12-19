"""宿主存活监视：宿主异常消失时 sidecar 自行退出，不留孤儿进程。

宿主正常退出会走 graceful shutdown / ``kill_on_drop``；但崩溃、强制退出、
跳过析构的 ``process::exit`` 都不会。PyInstaller onefile 下宿主杀的是
bootloader，SIGKILL 无法转发，真正运行的 Python 子进程被过继给 init，
继续占着端口与用户数据库。

满足任一条件即视为宿主已不在：父进程变化（bootloader / 宿主被杀后过继），
或 ``STABLEDGE_HOST_PID`` 指向的宿主进程已不存在（bootloader 仍在但宿主没了）。
Windows 由宿主的 kill-on-close Job Object 纳管整棵进程树，这里不启用。
"""

from __future__ import annotations

import logging
import os
import signal
import sys
import threading
import time
from collections.abc import Callable

HOST_PID_ENV = "STABLEDGE_HOST_PID"
POLL_SECONDS = 2.0
# SIGTERM 让 uvicorn 走 lifespan 清理；超时仍未退出则硬退。
GRACE_SECONDS = 5.0

logger = logging.getLogger(__name__)


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def host_gone_reason(initial_ppid: int, host_pid: int | None) -> str | None:
    if os.getppid() != initial_ppid:
        return "parent process changed"
    if host_pid is not None and not _pid_alive(host_pid):
        return "host process exited"
    return None


def _parse_host_pid(raw: str | None) -> int | None:
    if raw and raw.isdigit() and int(raw) > 1:
        return int(raw)
    return None


def _terminate_self() -> None:
    os.kill(os.getpid(), signal.SIGTERM)
    time.sleep(GRACE_SECONDS)
    os._exit(0)


def start_host_watch(terminate: Callable[[], None] = _terminate_self) -> threading.Thread | None:
    if sys.platform == "win32":
        return None
    host_pid = _parse_host_pid(os.environ.get(HOST_PID_ENV))
    initial_ppid = os.getppid()
    if initial_ppid == 1 and host_pid is None:
        return None

    def loop() -> None:
        while True:
            time.sleep(POLL_SECONDS)
            reason = host_gone_reason(initial_ppid, host_pid)
            if reason:
                logger.warning(
                    "host gone (%s); sidecar shutting down",
                    reason,
                    extra={"code": "SIDECAR_HOST_GONE", "tier": "warning"},
                )
                terminate()
                return

    thread = threading.Thread(target=loop, name="host-watch", daemon=True)
    thread.start()
    return thread
