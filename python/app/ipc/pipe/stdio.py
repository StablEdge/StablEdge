"""把 stdin/stdout 接管成管道（对齐稿 v0.1 §1.1）。

必须是 Python 入口的第一件事（早于任何可能 `print` 或起子进程的 import）：

1. `rpc_in = dup(0)`、`rpc_out = dup(1)`：新 fd 默认不可继承，子进程拿不到。
2. `dup2(2, 1)` 把 fd 1 指到 stderr、`sys.stdout` 重绑到 stderr：以后谁 `print` 都进日志。
3. fd 0 指到空设备：子进程不会继承到管道的读端。Windows 上 CRT 的 `dup2` 对 0～2 号会同步
   `SetStdHandle`，所以不显式传 stdio 的子进程也拿不到管道句柄。
4. Windows 上对两个 fd 设二进制模式，防止 CRT 做换行转换。

Windows 的匿名管道不支持重叠 IO，Proactor 不能直接挂；这里用一个读线程把字节喂给
`asyncio.StreamReader`，写走单线程执行器（写任务本来就串行，顺序不会乱）。
"""

from __future__ import annotations

import asyncio
import os
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Final

from .spec import CHUNK_BYTES

STDIN_FD: Final = 0
STDOUT_FD: Final = 1
STDERR_FD: Final = 2


def take_over_stdio() -> tuple[int, int]:
    """返回 (rpc_in, rpc_out) 两个私有 fd。"""
    rpc_in = os.dup(STDIN_FD)
    rpc_out = os.dup(STDOUT_FD)
    sys.stdout.flush()
    os.dup2(STDERR_FD, STDOUT_FD)
    sys.stdout = sys.stderr
    null_fd = os.open(os.devnull, os.O_RDONLY)
    try:
        os.dup2(null_fd, STDIN_FD)
    finally:
        os.close(null_fd)
    if sys.platform == "win32":
        import msvcrt

        msvcrt.setmode(rpc_in, os.O_BINARY)
        msvcrt.setmode(rpc_out, os.O_BINARY)
    return rpc_in, rpc_out


class FdSink:
    """写端：每帧在专用线程里 `os.write` 写完。"""

    def __init__(self, fd: int) -> None:
        self._fd = fd
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="sidecar-pipe-write")

    def _write_all(self, data: bytes) -> None:
        view = memoryview(data)
        while view:
            written = os.write(self._fd, view)
            view = view[written:]

    async def write(self, data: bytes) -> None:
        await asyncio.get_running_loop().run_in_executor(self._executor, self._write_all, data)

    def close(self) -> None:
        self._executor.shutdown(wait=False)
        os.close(self._fd)


def open_reader(fd: int) -> asyncio.StreamReader:
    """读端：守护线程阻塞读 fd，读到的字节交回事件循环；EOF 时 `feed_eof`。"""
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()

    def pump() -> None:
        try:
            while data := os.read(fd, CHUNK_BYTES):
                loop.call_soon_threadsafe(reader.feed_data, data)
        except OSError:
            pass
        finally:
            # 事件循环已关时没人再读，忽略。
            try:
                loop.call_soon_threadsafe(reader.feed_eof)
            except RuntimeError:
                pass

    threading.Thread(target=pump, name="sidecar-pipe-read", daemon=True).start()
    return reader
