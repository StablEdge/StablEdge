"""`/code/run`：片段在独立子进程里执行，超时连进程一起杀掉。

Q315 起路由转发宿主（``test_code_routes_host.py``）；这里的用例测保留的本地执行路径 ``run_locally``。
"""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path

import pytest

from app.api import code_routes
from app.api.code_routes import CodeRunRequest, SnippetTimeoutError, _run_in_subprocess
from app.api.code_routes import run_locally as run_code
from app.api.code_worker import execute


@pytest.mark.asyncio
async def test_output_variable_wins_over_print() -> None:
    result = await run_code(CodeRunRequest(code="print('noise')\noutput = input['x'] * 2", input={"x": 21}))
    assert result.data.output == 42


@pytest.mark.asyncio
async def test_printed_json_becomes_output() -> None:
    result = await run_code(CodeRunRequest(code="print('{\"ok\": true}')"))
    assert result.data.output == {"ok": True}


@pytest.mark.asyncio
async def test_exception_returns_traceback() -> None:
    result = await run_code(CodeRunRequest(code="raise ValueError('bad input')"))
    assert result.success is False
    assert "ValueError: bad input" in result.error


def test_blocking_call_is_killed_at_timeout() -> None:
    started = time.monotonic()
    with pytest.raises(SnippetTimeoutError):
        _run_in_subprocess("import time\ntime.sleep(60)\n", None, timeout_seconds=1.0)
    assert time.monotonic() - started < 15


def test_runaway_loop_that_swallows_exceptions_is_killed() -> None:
    code = "while True:\n    try:\n        x = 1\n    except BaseException:\n        pass\n"
    with pytest.raises(SnippetTimeoutError):
        _run_in_subprocess(code, None, timeout_seconds=1.0)


def test_snippet_cannot_see_sidecar_secrets_or_modules(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENT_SIDECAR_SHUTDOWN_TOKEN", "secret-token")
    code = "import os, sys\noutput = [os.environ.get('AGENT_SIDECAR_SHUTDOWN_TOKEN'), 'app.config' in sys.modules]\n"
    result = _run_in_subprocess(code, None)
    assert result == {"ok": True, "output": [None, False], "stdout": ""}


def test_raw_writes_to_stdout_do_not_corrupt_the_result() -> None:
    code = "import os, sys\nos.write(1, b'garbage\\n')\nsys.stdout.write('more')\noutput = 7\n"
    result = _run_in_subprocess(code, None)
    assert result["ok"] is True
    assert result["output"] == 7
    assert result["stdout"] == "more"


def test_non_json_output_is_coerced() -> None:
    result = execute("import datetime\noutput = {'d': datetime.date(2026, 1, 2), 's': {1}}", None)
    assert result == {"ok": True, "output": {"d": "2026-01-02", "s": [1]}, "stdout": ""}


def test_unserializable_output_is_reported_as_error() -> None:
    result = execute("output = []\noutput.append(output)", None)
    assert result["ok"] is False
    assert "Circular reference" in result["error"]


def test_windows_popen_keeps_original_arguments(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(code_routes.sys, "platform", "win32")
    assert code_routes._popen_session_kwargs() == {}


@pytest.mark.parametrize("platform", ["darwin", "linux"])
def test_posix_popen_starts_new_session(monkeypatch: pytest.MonkeyPatch, platform: str) -> None:
    monkeypatch.setattr(code_routes.sys, "platform", platform)
    assert code_routes._popen_session_kwargs() == {"start_new_session": True}


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX 进程组清理")
def test_timeout_kills_grandchildren_on_posix(tmp_path: Path) -> None:
    """片段起的子进程必须随超时一起被杀，不能变成孤儿。"""
    pid_file = tmp_path / "child.pid"
    code = (
        "import subprocess, sys, time\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        f"open({str(pid_file)!r}, 'w').write(str(child.pid))\n"
        "time.sleep(60)\n"
    )
    started = time.monotonic()
    with pytest.raises(SnippetTimeoutError):
        _run_in_subprocess(code, None, timeout_seconds=3.0)
    # 只杀父进程时，孙进程握着 stdout 管道，communicate() 会一直等到它 60 秒后自己退出。
    assert time.monotonic() - started < 20
    child_pid = int(pid_file.read_text())
    deadline = time.monotonic() + 5
    while _pid_alive(child_pid) and time.monotonic() < deadline:
        time.sleep(0.1)
    assert not _pid_alive(child_pid)
