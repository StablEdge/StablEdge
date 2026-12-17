"""启动契约回归（S1 / 对齐稿 v0.1 §4.2）：真实拉起 `app/main.py`，走一遍宿主看到的管道握手。

- stdout 第一帧是 `hello`，而且在重型 import 之前发出（宿主等 hello 的上限是 30 s，原来等端口行也是）；
  有人把 hello 挪回重 import 之后，或者在接管 stdio 之前 print，这条就会失败或读到坏帧。
- 重 import 和 lifespan 做完后发 `ready`。
- 宿主关 stdin 即退出信号，进程自己收尾退出（退出码 0），不会成为孤儿。
"""

from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path

import pytest

from app.ipc.pipe.frames import read_frame
from app.ipc.pipe.spec import PROTOCOL_VERSION, F, K

pytestmark = pytest.mark.asyncio

# .../python（app 包的父目录），既作为 cwd 也加入 PYTHONPATH。
_PYTHON_DIR = Path(__file__).resolve().parent.parent
_MAIN_PY = _PYTHON_DIR / "app" / "main.py"
HELLO_TIMEOUT_S = 30
# 冷机上重 import 可能很慢，这里只防卡死，不测性能。
READY_TIMEOUT_S = 120
EXIT_TIMEOUT_S = 30


async def _spawn() -> asyncio.subprocess.Process:
    env = dict(os.environ)
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = str(_PYTHON_DIR) + (os.pathsep + existing if existing else "")
    return await asyncio.create_subprocess_exec(
        sys.executable,
        str(_MAIN_PY),
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        cwd=str(_PYTHON_DIR),
        env=env,
    )


async def test_hello_then_ready_then_exit_on_stdin_eof() -> None:
    proc = await _spawn()
    assert proc.stdin is not None and proc.stdout is not None
    try:
        hello = await asyncio.wait_for(read_frame(proc.stdout), HELLO_TIMEOUT_S)
        assert isinstance(hello, dict) and hello[F.KIND] == K.HELLO, hello
        assert hello[F.PROTOCOL_VERSION] == PROTOCOL_VERSION
        assert isinstance(hello[F.PID], int)
        ready = await asyncio.wait_for(read_frame(proc.stdout), READY_TIMEOUT_S)
        assert isinstance(ready, dict) and ready[F.KIND] == K.READY, ready
        proc.stdin.close()
        assert await asyncio.wait_for(proc.wait(), EXIT_TIMEOUT_S) == 0
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
