"""代码节点的子进程执行端：从 stdin 读一个请求，执行片段，把结果写回 stdout。

只依赖标准库：打包版里它跑在 sidecar 同一个可执行文件的新进程中（`main.py` 的
``--code-worker`` 分支），在任何重 import 之前就接管，启动开销只有解释器本身。
"""

import builtins
import contextlib
import datetime
import functools
import json
import sys
import traceback
from typing import Any

#: 打包版入口 `main.py` 识别的子命令：在日志配置与任何重 import 之前转交 `main()`。
CODE_WORKER_FLAG = "--code-worker"
SNIPPET_FILENAME = "<code-node>"
#: 片段 print 的捕获上限；超出部分丢弃，防止死循环刷屏在被杀之前吃光内存。
MAX_CAPTURED_CHARS = 1024 * 1024


class _BoundedBuffer:
    def __init__(self, limit: int) -> None:
        self._parts: list[str] = []
        self._remaining = limit

    def write(self, text: str) -> int:
        if self._remaining > 0:
            kept = text[: self._remaining]
            self._parts.append(kept)
            self._remaining -= len(kept)
        return len(text)

    def flush(self) -> None:
        pass

    def getvalue(self) -> str:
        return "".join(self._parts)


def _json_fallback(value: Any) -> Any:
    if isinstance(value, set | frozenset):
        return list(value)
    if isinstance(value, datetime.date | datetime.time):
        return value.isoformat()
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)


def execute(code: str, input_value: Any) -> dict[str, Any]:
    """执行片段并返回可 JSON 序列化的结果；片段异常以 traceback 文本返回。"""
    captured = _BoundedBuffer(MAX_CAPTURED_CHARS)
    snippet_builtins = dict(vars(builtins))
    snippet_builtins["print"] = functools.partial(print, file=captured)
    local_vars: dict[str, Any] = {"input": input_value}
    try:
        compiled = compile(code, SNIPPET_FILENAME, "exec")
        with contextlib.redirect_stdout(captured):
            exec(compiled, {"__builtins__": snippet_builtins}, local_vars)
        output = json.loads(json.dumps(local_vars.get("output"), default=_json_fallback))
    except BaseException:
        return {"ok": False, "error": traceback.format_exc()}
    return {"ok": True, "output": output, "stdout": captured.getvalue()}


def main() -> int:
    """协议：stdin 一个 JSON 请求 ``{nonce, code, input}``；结果是 stdout 上以 nonce 开头的那一行。

    片段可能绕过捕获直接写文件描述符 1，所以结果行带上父进程给的随机前缀，父进程只认这一行。
    收发都走 UTF-8 字节：打包版会忽略 ``PYTHONIOENCODING``，文本流的编码取决于系统代码页。
    """
    request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    result = execute(request["code"], request.get("input"))
    line = json.dumps(result, ensure_ascii=False)
    sys.stdout.buffer.write(f"\n{request['nonce']}{line}\n".encode())
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
