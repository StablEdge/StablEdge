"""Execute user-provided code snippets (Python only for now).

Q315 方案 A：``/api/v1/code/run`` 不再在 sidecar 里起子进程，一律转发宿主 ``/secure/code/run``（带判封顶用的
``thread_id`` / ``gate_thread_id``），由宿主先过外部任务执行封顶、再执行。宿主不可达或回包不认识时按拒绝处理
（fail-closed），不回落到本地执行。``_run_in_subprocess`` 保留给现有测试与 ``code_worker`` 对照。
"""

import asyncio
import json
import os
import secrets
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from app.api._envelope import ApiEnvelope, ApiError, ApiSuccess, err, ok
from app.api.code_worker import CODE_WORKER_FLAG
from app.config import config
from app.issues_gate.gate_thread import gate_thread_id, with_gate_thread
from app.process.no_window import no_window_kwargs
from app.security_proxy.compat import loopback_client

router = APIRouter()


class CodeRunRequest(BaseModel):
    language: str = "python"
    code: str
    input: Any = None


class CodeRunResult(BaseModel):
    """`/api/v1/code/run` 成功响应的 `data` 字段类型。

    `output` 故意保留 `Any`——workflow code node 的输出本质上是"用户脚本
    自定义结构"，任何收紧（`str | dict | list | None`）都会对调用方造成
    伪类型安全。通过 OpenAPI / `openapi-typescript` 会导出为 TS
    `unknown`，消费侧必须显式断言或校验；这与现状前端手抄 `Record<string,
    unknown>` 是等价语义，但类型来源改由 sidecar 单边提供，符合 Phase 3
    "类型真相源收口"的目标。
    """

    output: Any = None


SNIPPET_TIMEOUT_SECONDS = 30.0
#: 宿主执行路由（``src-tauri/src/security/server/routes/code_run.rs``）。
HOST_CODE_RUN_ROUTE = "/secure/code/run"
#: 转发上限：宿主片段超时之外再留的余量。
HOST_CODE_RUN_SLACK_SECONDS = 10.0
#: 宿主不可达 / 回包不认识时的拒绝码（与宿主 ``issues::codes::ISSUE_EXEC_CAP_DENIED`` 同值）。
HOST_UNREACHABLE_CODE = "ISSUE_EXEC_CAP_DENIED"
HOST_UNREACHABLE_MESSAGE = "宿主代码执行不可达，未执行"
#: 不传给子进程的环境变量前缀：`AGENT_*` 里有 sidecar 关机令牌、插件 broker 令牌。
_SCRUBBED_ENV_PREFIXES = ("AGENT_",)
_PYTHON_ROOT = Path(__file__).resolve().parents[2]
_STDERR_TAIL_CHARS = 2000
#: POSIX 上 SIGTERM 之后等进程组自行退出的秒数，超时再 SIGKILL。
_POSIX_TERM_GRACE_SECONDS = 2.0


class SnippetTimeoutError(Exception):
    pass


class SnippetWorkerError(Exception):
    """子进程没有交回结果行：启动失败、崩溃或被外部杀掉。"""


def _worker_command() -> list[str]:
    if getattr(sys, "frozen", False):
        return [sys.executable, CODE_WORKER_FLAG]
    return [sys.executable, "-m", "app.api.code_worker"]


def _worker_env() -> dict[str, str]:
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith(_SCRUBBED_ENV_PREFIXES)}
    if not getattr(sys, "frozen", False):
        env["PYTHONPATH"] = os.pathsep.join(part for part in (str(_PYTHON_ROOT), env.get("PYTHONPATH")) if part)
    return env


def _popen_session_kwargs() -> dict[str, Any]:
    """POSIX 上让工作进程自成一个会话 / 进程组，超时时才能按组整体清理。

    Windows 不加任何参数，启动方式与原来完全一致（靠 taskkill /T 清理进程树）。
    """
    if sys.platform == "win32":
        return {}
    return {"start_new_session": True}


def _kill_tree(proc: subprocess.Popen[bytes]) -> None:
    # 打包版的可执行文件可能先起一层引导进程，只杀直接子进程会留下真正跑片段的那一个。
    if sys.platform == "win32":
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
            capture_output=True,
            check=False,
            **no_window_kwargs(),
        )
    else:
        _kill_process_group(proc)


def _kill_process_group(proc: subprocess.Popen[bytes], grace_seconds: float = _POSIX_TERM_GRACE_SECONDS) -> None:
    """POSIX：先 SIGTERM 整个进程组，宽限内不退就 SIGKILL。

    PyInstaller onefile 在 mac / Linux 上同样是「引导进程 + 子进程」两层，片段自己也可能再起
    子进程；只对父进程 `kill()` 会留下孤儿继续跑，而且它们握着 stdout 管道，后面的
    `communicate()` 会一直等到它们自己结束。进程由 `start_new_session=True` 启动，组号就是它的 PID。
    """
    pgid = proc.pid
    if not _signal_group(pgid, signal.SIGTERM):
        proc.kill()
        return
    try:
        proc.wait(timeout=grace_seconds)
    except subprocess.TimeoutExpired:
        pass
    # 组长退了不代表组里没人：忽略 SIGTERM 的孙进程一并 SIGKILL；组已空时会得到 ESRCH。
    _signal_group(pgid, signal.SIGKILL)


def _signal_group(pgid: int, sig: int) -> bool:
    """向进程组发信号；组已不存在返回 True（无事可做），没有权限等其它错误返回 False。"""
    try:
        os.killpg(pgid, sig)
    except ProcessLookupError:
        return True
    except OSError:
        return False
    return True


def _run_in_subprocess(
    code: str,
    input_value: Any,
    timeout_seconds: float = SNIPPET_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """在独立进程里执行片段。

    进程隔离带来三件进程内做不到的事：超时可以连同卡在 C 扩展 / 阻塞 IO 里的调用一起
    杀掉；片段读不到 sidecar 内存里宿主下发的凭据与令牌；片段改坏的模块状态不会留在
    sidecar 里。它仍以当前用户身份运行，文件与网络访问不受限制。
    """
    nonce = secrets.token_hex(16)
    payload = json.dumps({"nonce": nonce, "code": code, "input": input_value}).encode()
    proc = subprocess.Popen(
        _worker_command(),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=_worker_env(),
        **no_window_kwargs(),
        **_popen_session_kwargs(),
    )
    try:
        stdout, stderr = proc.communicate(payload, timeout=timeout_seconds)
    except subprocess.TimeoutExpired:
        _kill_tree(proc)
        proc.communicate()
        raise SnippetTimeoutError from None
    for line in reversed(stdout.decode("utf-8", errors="replace").splitlines()):
        if line.startswith(nonce):
            return json.loads(line[len(nonce) :])
    detail = stderr.decode("utf-8", errors="replace")[-_STDERR_TAIL_CHARS:].strip()
    raise SnippetWorkerError(f"代码执行进程异常退出（退出码 {proc.returncode}）\n{detail}".strip())


def host_payload(req: CodeRunRequest) -> dict[str, Any]:
    """转发给宿主的请求体：片段 + 判封顶用的 thread。"""
    payload: dict[str, Any] = {"language": req.language, "code": req.code, "input": req.input}
    thread = gate_thread_id()
    if thread:
        payload["thread_id"] = thread
    return with_gate_thread(payload)


def parse_host_reply(data: Any) -> ApiSuccess[CodeRunResult] | ApiError:
    """宿主回包 ``{ok, output}`` / ``{ok: false, code, message}``；不认识的一律按拒绝。"""
    if not isinstance(data, dict) or not isinstance(data.get("ok"), bool):
        return err(f"{HOST_UNREACHABLE_CODE}: {HOST_UNREACHABLE_MESSAGE}")
    if not data["ok"]:
        message = str(data.get("message") or data.get("code") or HOST_UNREACHABLE_MESSAGE)
        return err(message)
    return ok(CodeRunResult(output=data.get("output")))


async def run_on_host(req: CodeRunRequest) -> ApiSuccess[CodeRunResult] | ApiError:
    try:
        async with loopback_client() as client:
            resp = await client.post(
                f"{config.rust_security_url.rstrip('/')}{HOST_CODE_RUN_ROUTE}",
                json=host_payload(req),
                timeout=SNIPPET_TIMEOUT_SECONDS + HOST_CODE_RUN_SLACK_SECONDS,
            )
        if resp.is_error:
            return err(f"{HOST_UNREACHABLE_CODE}: {HOST_UNREACHABLE_MESSAGE}（HTTP {resp.status_code}）")
        return parse_host_reply(resp.json())
    except Exception:  # noqa: BLE001 — 任何转发失败都按拒绝，不回落本地执行
        return err(f"{HOST_UNREACHABLE_CODE}: {HOST_UNREACHABLE_MESSAGE}")


@router.post("/run", response_model=ApiEnvelope(CodeRunResult))
async def run_code(req: CodeRunRequest) -> ApiSuccess[CodeRunResult] | ApiError:
    if req.language != "python":
        return err(f"不支持的语言: {req.language}")

    if not req.code.strip():
        return err("代码为空")

    return await run_on_host(req)


async def run_locally(req: CodeRunRequest) -> ApiSuccess[CodeRunResult] | ApiError:
    """旧的 sidecar 内执行路径，只给测试用；路由不再调用（Q315）。

    由 ``test_code_routes_host.py`` 锁住：生产模块不得引用它与 ``_run_in_subprocess``，路由入口也调不到。
    """
    try:
        result = await asyncio.to_thread(_run_in_subprocess, req.code, req.input)
    except SnippetTimeoutError:
        return err(f"代码执行超时（超过 {SNIPPET_TIMEOUT_SECONDS:g} 秒）")
    except (SnippetWorkerError, OSError) as exc:
        return err(str(exc))
    if not result["ok"]:
        return err(result["error"])

    output = result["output"]
    if output is None:
        stdout_text = result["stdout"].strip()
        if stdout_text:
            try:
                output = json.loads(stdout_text)
            except (json.JSONDecodeError, ValueError):
                output = stdout_text

    return ok(CodeRunResult(output=output))
