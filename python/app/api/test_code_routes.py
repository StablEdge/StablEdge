"""`/code/run`：片段在独立子进程里执行，超时连进程一起杀掉。

Q315 起路由转发宿主（``test_code_routes_host.py``）；这里的用例测保留的本地执行路径 ``run_locally``。
"""

from __future__ import annotations

import time

import pytest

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
